import type { NextRequest } from 'next/server'
// Dataverse tables metadata endpoint
// GET /api/power-platform/dataverse/tables?instanceUrl=...&$top=...&refresh=true
// Returns list of tables (EntityDefinitions) with selected metadata. By default now returns ALL tables (managed + system + custom),
// unless a $filter query parameter is supplied by caller. Previous implementation restricted to custom unmanaged tables; that
// filter has been removed per updated requirement to show "all tables".
// NOTE: Permissions: application user must have read on Entity definitions (System Administrator or similar elevated security role in the environment).

// Use Dataverse-specific credentials if available, fallback to general Azure credentials
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { createScopedMemoryCache, scopeCacheKey } from '@/lib/cache'
import { getDataverseTokenForUser, getDataverseDelegatedToken } from '@/lib/dataverseToken'
import { getServerTokens } from '@/lib/getServerToken'
import { isSameCollectionUrl, isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'

// Debug environment variables (only in development, and only on first API call)
let hasLoggedEnvCheck = false;
function logEnvCheckOnce() {
  if (!hasLoggedEnvCheck && process.env.NODE_ENV === 'development') {
    hasLoggedEnvCheck = true;
    const clientId = process.env.DATAVERSE_CLIENT_ID || process.env.AZURE_CLIENT_ID
    const tenantId = process.env.DATAVERSE_TENANT_ID || process.env.AZURE_TENANT_ID
    logger.debug('[Tables API] Environment check:', {
      hasClientId: !!clientId,
      hasClientSecret: !!(process.env.DATAVERSE_CLIENT_SECRET || process.env.AZURE_CLIENT_SECRET),
      hasTenantId: !!tenantId,
      clientIdPrefix: clientId ? clientId.substring(0, 8) + '...' : 'undefined',
      tenantIdPrefix: tenantId ? tenantId.substring(0, 8) + '...' : 'undefined',
      usingDataverseCredentials: !!process.env.DATAVERSE_CLIENT_ID,
      credentialsSource: process.env.DATAVERSE_CLIENT_ID ? 'DATAVERSE_*' : 'AZURE_*'
    });
  }
}

// Per-process cache, scoped to the caller and tenant, to avoid hammering the metadata endpoint
const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes
const cache = createScopedMemoryCache<unknown>(DEFAULT_TTL_MS, 50);

interface LocalizedLabel {
  Label?: string
}

interface LocalizedValue {
  LocalizedLabels?: LocalizedLabel[]
  UserLocalizedLabel?: LocalizedLabel
}

interface DataverseTableMetadata {
  LogicalName?: string
  EntitySetName?: string
  LogicalCollectionName?: string
  SchemaName?: string
  DisplayName?: LocalizedValue
  Description?: LocalizedValue
  OwnershipType?: string
  PrimaryIdAttribute?: string
  PrimaryNameAttribute?: string
  ObjectTypeCode?: number
  IsActivity?: boolean
  IsValidForAdvancedFind?: boolean
  TableType?: string
}

interface DataverseMetadataResponse {
  value?: DataverseTableMetadata[]
  '@odata.nextLink'?: string
  nextLink?: string
  raw?: string
}

interface FormattedTable {
  logicalName?: string
  entitySetName: string | null
  schemaName?: string
  displayName?: string
  description: string | null
  ownershipType: string | null
  primaryIdAttribute: string | null
  primaryNameAttribute: string | null
  objectTypeCode: number | null
  isActivity: boolean
  isValidForAdvancedFind: boolean
  tableType: string
}

interface FallbackStep {
  step: string
  url: string
  reason: string
}

interface QueryError {
  status: number
  details: DataverseMetadataResponse
}

function sanitizeFallbackSteps(steps: FallbackStep[]) {
  return steps.map(({ step, reason }) => ({ step, reason }))
}

type QueryResult =
  | { ok: true; count: number }
  | { ok: false; status: number; json: DataverseMetadataResponse; text: string }

function getCache<T>(key: string): T | null {
  return (cache.get(key) as T | undefined) ?? null;
}

function setCache(key: string, data: unknown, _ttlMs?: number) {
  cache.set(key, data);
}

export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Log environment check once in development
    logEnvCheckOnce();
    
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
    if (!instanceUrl) return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 });
    if (!isValidDataverseUrl(instanceUrl)) return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });

    const forceRefresh = searchParams.get('refresh') === 'true';
    const nextLink = searchParams.get('nextLink'); // For pagination
    const top = searchParams.get('$top') || '100'; // Default to 100 records per page
    const select = searchParams.get('$select') || 'LogicalName,EntitySetName';
    const filter = searchParams.get('$filter');
    const debug = searchParams.get('debug') === 'true';

    if (debug) {
    }

    // If nextLink is provided, fetch that directly (don't use cache)
    if (nextLink) {
      // The link round-trips through the browser, so it is untrusted input. Only
      // the EntityDefinitions collection of the supplied environment may be
      // followed, and the check runs before any token is acquired or sent.
      const collectionUrl = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/EntityDefinitions`;
      if (!isSameCollectionUrl(collectionUrl, nextLink)) {
        return Response.json({ error: 'nextLink does not belong to the supplied instanceUrl' }, { status: 400 });
      }
      const token = await getDataverseTokenForUser(instanceUrl);
      if (!token) throw new Error('Failed to acquire Dataverse token');
      const headers = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        Prefer: 'odata.include-annotations=\"OData.Community.Display.V1.FormattedValue\"'
      };
      
      const res = await fetch(nextLink, { headers, redirect: 'error' });
      const text = await res.text();
      let json: DataverseMetadataResponse;
      try {
        json = JSON.parse(text) as DataverseMetadataResponse;
      } catch {
        json = { raw: text };
      }
      
      if (!res.ok) {
        return Response.json({
          error: 'Dataverse API error',
          status: res.status,
          details: json
        }, { status: res.status });
      }
      
      const items = Array.isArray(json?.value) ? json.value : [];
      const formatted = items.map((e: DataverseTableMetadata): FormattedTable => ({
        logicalName: e.LogicalName,
        entitySetName: e.EntitySetName || e.LogicalCollectionName || null,
        schemaName: e.SchemaName || e.LogicalName,
        displayName: e.DisplayName?.LocalizedLabels?.[0]?.Label || e.DisplayName?.UserLocalizedLabel?.Label || e.LogicalName,
        description: e.Description?.LocalizedLabels?.[0]?.Label || e.Description?.UserLocalizedLabel?.Label || null,
        ownershipType: e.OwnershipType || null,
        primaryIdAttribute: e.PrimaryIdAttribute || null,
        primaryNameAttribute: e.PrimaryNameAttribute || null,
        objectTypeCode: e.ObjectTypeCode || null,
        isActivity: e.IsActivity || false,
        isValidForAdvancedFind: e.IsValidForAdvancedFind !== false,
        tableType: e.TableType || 'Standard',
      }));
      
      return Response.json({
        value: formatted,
        count: formatted.length,
        '@odata.nextLink': json['@odata.nextLink'],
        nextLink: json['@odata.nextLink']
      });
    }

    const cacheKey = scopeCacheKey('pp:dataverse:tables', session, {
      instanceUrl,
      select,
      filter: filter || 'ALL',
    });
    if (!forceRefresh) {
      const cached = getCache(cacheKey);
      if (cached) return Response.json(cached, { status: 200, headers: { 'Cache-Control': 'private, max-age=300' } });
    }

    // Acquire token: try app-only first, fall back to delegated OBO on 403
    let token = await getDataverseTokenForUser(instanceUrl);
    if (!token) throw new Error('Failed to acquire Dataverse token');
    const base = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/EntityDefinitions`;

    const makeHeaders = (t: string) => ({
      Authorization: `Bearer ${t}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      Prefer: `odata.include-annotations="OData.Community.Display.V1.FormattedValue",odata.maxpagesize=${top}`
    });

    let headers = makeHeaders(token);

    const all: FormattedTable[] = [];
    const fallbackSteps: FallbackStep[] = [];
    let originalError: QueryError | null = null;
    let odataNextLink: string | null = null; // Store the @odata.nextLink from response

    // Helper function to try different query combinations
    async function tryQuery(queryParams: [string, string][], stepName: string, reason: string): Promise<QueryResult> {
      const qp = new URLSearchParams(queryParams);
      const url = queryParams.length === 0 ? base : `${base}?${qp.toString()}`;
      
      fallbackSteps.push({ step: stepName, url, reason });
      
      const res = await fetch(url, { headers, redirect: 'error' });
      const text = await res.text();
      let json: DataverseMetadataResponse; 
      try { 
        json = JSON.parse(text) as DataverseMetadataResponse; 
      } catch { 
        json = { raw: text }; 
      }
      
      if (!res.ok) {
        return { ok: false, status: res.status, json, text };
      }
      
      // Capture the nextLink for pagination
      // Check both @odata.nextLink and nextLink properties
      if (json['@odata.nextLink']) {
        odataNextLink = json['@odata.nextLink'];
        logger.debug('[Tables API] Found @odata.nextLink:', odataNextLink.substring(0, 100) + '...');
      } else if (json.nextLink) {
        odataNextLink = json.nextLink;
        logger.debug('[Tables API] Found nextLink:', odataNextLink.substring(0, 100) + '...');
      } else {
        logger.debug('[Tables API] No pagination link in response. Total items:', json.value?.length || 0);
      }
      
      // Parse successful response
      const items = Array.isArray(json?.value) ? json.value : [];
      for (const e of items) {
        all.push({
          logicalName: e.LogicalName,
          entitySetName: e.EntitySetName || e.LogicalCollectionName || null,
          schemaName: e.SchemaName || e.LogicalName,
          displayName: e.DisplayName?.LocalizedLabels?.[0]?.Label || e.DisplayName?.UserLocalizedLabel?.Label || e.LogicalName,
          description: e.Description?.LocalizedLabels?.[0]?.Label || e.Description?.UserLocalizedLabel?.Label || null,
          ownershipType: e.OwnershipType || null,
          primaryIdAttribute: e.PrimaryIdAttribute || null,
          primaryNameAttribute: e.PrimaryNameAttribute || null,
          objectTypeCode: e.ObjectTypeCode || null,
          isActivity: e.IsActivity || false,
          isValidForAdvancedFind: e.IsValidForAdvancedFind !== false,
          tableType: e.TableType || 'Standard',
        });
      }
      
      return { ok: true, count: items.length };
    }

    // Try different approaches in order of preference
    // Always include $top to enable pagination
    const queryAttempts: Array<{ params: [string, string][]; stepName: string; reason: string }> = [
      // 1. Try with LogicalName, EntitySetName and $top (most complete)
      {
        params: [['$select', 'LogicalName,EntitySetName'], ['$top', top]],
        stepName: 'selectWithLimit',
        reason: 'Trying LogicalName and EntitySetName with $top limit for pagination'
      },
      // 2. Try with just $top
      {
        params: [['$top', top]],
        stepName: 'topOnly',
        reason: 'Trying with only $top parameter'
      },
      // 3. Try the bare endpoint (fallback)
      {
        params: [],
        stepName: 'bareEndpoint',
        reason: 'Testing bare endpoint with no query parameters'
      },
      // 4. Try with filter for custom entities only
      {
        params: [['$select', 'LogicalName'], ['$filter', 'IsCustomEntity eq true'], ['$top', top]],
        stepName: 'customEntitiesOnly',
        reason: 'Trying custom entities only with pagination'
      }
    ];

    let success = false;
    let usedDelegatedFallback = false;
    for (const attempt of queryAttempts) {
      const result = await tryQuery(attempt.params, attempt.stepName, attempt.reason);
      
      if (result.ok) {
        success = true;
        break;
      } else {
        originalError = { status: result.status, details: result.json };
        
        // On 403, try upgrading to a delegated OBO token once before giving up
        if (result.status === 403 && !usedDelegatedFallback) {
          console.warn('[Tables API] App-only token got 403 from Dataverse — attempting delegated OBO fallback');
          usedDelegatedFallback = true;
          try {
            const { accessToken: userAccessToken } = await getServerTokens();
            if (userAccessToken) {
              const delegatedToken = await getDataverseDelegatedToken({
                userAccessToken,
                dataverseUrl: instanceUrl.replace(/\/+$/, '').replace(/\.api\.crm/i, '.crm'),
              });
              if (delegatedToken) {
                token = delegatedToken;
                headers = makeHeaders(token);
                logger.debug('[Tables API] Switched to delegated OBO token, retrying...');
                // Retry the same attempt with the new token
                const retryResult = await tryQuery(attempt.params, attempt.stepName + '_delegated', 'Retry with delegated OBO token');
                if (retryResult.ok) { success = true; break; }
                originalError = { status: retryResult.status, details: retryResult.json };
              }
            }
          } catch (oboErr) {
            console.warn('[Tables API] Delegated OBO token failed:', (oboErr as Error).message);
          }
          // Still a 403 after delegated attempt — give up
          break;
        }

        // Continue trying other approaches for 400 errors
        if (result.status !== 400) {
          break;
        }
      }
    }

    if (!success) {
      // All attempts failed
      const isPermissionError = originalError?.status === 403;
      const sanitizedFallbackSteps = sanitizeFallbackSteps(fallbackSteps)
      console.error('[Tables API] Metadata query failed:', {
        status: originalError?.status,
        fallbackSteps,
        originalError,
      })
      return Response.json({
        error: 'Dataverse API error (EntityDefinitions)',
        message: isPermissionError 
          ? 'Permission denied: The application does not have access to read table metadata in this environment.'
          : 'All fallback metadata queries failed. Check application user security role and API permissions.',
        hint: isPermissionError
          ? 'Assign System Administrator or System Customizer role to the application user in Power Platform Admin Center.'
          : 'Verify the application user has metadata read privileges and check for unsupported query parameters.',
        troubleshooting: {
          step1: 'Visit Power Platform Admin Center (admin.powerplatform.microsoft.com)',
          step2: 'Navigate to Environments → [Your Environment] → Settings',
          step3: 'Go to Users + permissions → Application users',
          step4: `Find application: ${(process.env.DATAVERSE_CLIENT_ID || process.env.AZURE_CLIENT_ID)?.substring(0, 8)}...`,
          step5: 'Assign System Administrator or System Customizer security role',
          documentation: 'https://learn.microsoft.com/power-platform/admin/manage-application-users'
        },
        debugInfo: debug
          ? { fallbackSteps: sanitizedFallbackSteps, errorStatus: originalError?.status, allCount: all.length }
          : undefined
      }, { status: originalError?.status || 500 });
    }

    const body = {
      value: all,
      count: all.length,
      truncated: false,
      '@odata.nextLink': odataNextLink,
      nextLink: odataNextLink, // Include both for compatibility
      debugInfo: debug
        ? {
            fallbackSteps: sanitizeFallbackSteps(fallbackSteps),
            errorStatus: originalError?.status,
            hasNextLink: !!odataNextLink,
          }
        : undefined
    };
    
    // Log pagination info in development
    if (process.env.NODE_ENV === 'development' || debug) {
      logger.debug('[Tables API] Response summary:', {
        count: all.length,
        hasNextLink: !!odataNextLink,
        nextLinkPreview: odataNextLink ? `${String(odataNextLink).substring(0, 100)}...` : null
      });
    }
    
    setCache(cacheKey, body, DEFAULT_TTL_MS);
    return Response.json(body, { status: 200, headers: { 'Cache-Control': 'private, max-age=300' } });
    
  } catch (e) {
    console.error('Tables route error:', e);
    console.error('Tables route error stack:', e instanceof Error ? e.stack : undefined);
    return toClientError(e, { fallback: "Request failed", status: 500 });
  }
}
