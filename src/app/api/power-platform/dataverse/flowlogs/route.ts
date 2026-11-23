import type { NextRequest } from 'next/server'
// Power Platform Dataverse Flow Logs (elastic table) query endpoint
// FlowLogs are CHILD records of FlowSession (parent-child relationship)
// Query approach based on: https://learn.microsoft.com/en-us/power-automate/desktop-flows/configure-desktop-flow-logs
//
// PRIMARY: Query through FlowSession parent relationship
// - Method 1: /flowsessions(guid)/flowsession_flowlog_parentobjectid (specific session)
//
// FALLBACK: Direct flowlog query (may have permission issues)
// - Returns logs without proper parent context

// Use Dataverse-specific credentials if available, fallback to general Azure credentials
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError, toClientErrorResponse } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { logger } from '@/lib/logger'
import { fetchODataJson, ODataHttpError, walkODataPages, type ODataPage } from '@/lib/dataversePagination'
import { DataverseFlowLogDeleteBodySchema } from '@/lib/schemas/power-platform-writes'

interface FlowLogData extends Record<string, unknown> {
  startTime?: string
  endTime?: string
  status?: string
  workflowName?: string
  errorMessage?: string
  errorCode?: string
}

interface FlowLogRow extends Record<string, unknown> {
  flowlogid?: string
  id?: string
  createdon?: string
  modifiedon?: string
  starttime?: string
  endtime?: string
  type?: string
  level?: number
  ttlinseconds?: number
  cloudflowid?: string
  cloudflowrunid?: string
  desktopflowid?: string
  flowsessionid?: string
  flowmachineid?: string
  flowmachinegroupid?: string
  workqueueid?: string
  workqueueitemid?: string
  data?: unknown
}

interface FlowSessionRow {
  flowsessionid: string
  name?: string
  createdon?: string
}

interface DataverseListResponse<T> {
  value?: T[]
  '@odata.nextLink'?: string
  '@odata.count'?: number
}

interface TransformedFlowLog extends Record<string, unknown> {
  flowlogid?: string
  createdon?: string | null
  starttime?: string | null
  endtime?: string | null
  flowsessionid?: string
}

interface DeleteResultDetail {
  flowlogId: string
  success: boolean
  statusCode: number
  error: string | null
}

interface DeleteMultipleErrorResponse {
  raw?: string
  error?: {
    message?: string
    '@Microsoft.PowerApps.CDS.ErrorDetails.OperationResults'?: Array<{
      RequestIndex?: number
      StatusCode: number
      Error?: string
    }>
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseFlowLogData(value: unknown): FlowLogData | null {
  if (isRecord(value)) return value as FlowLogData
  return null
}

// flowlog lookup columns. The Web API exposes them only as `_<name>_value`;
// selecting or filtering by the bare logical name fails with HTTP 400.
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/flowlog
const FLOWLOG_LOOKUPS = [
  'cloudflowid',
  'cloudflowrunid',
  'desktopflowid',
  'flowsessionid',
  'flowmachineid',
  'flowmachinegroupid',
  'workqueueid',
  'workqueueitemid',
] as const

type FlowLogLookup = (typeof FLOWLOG_LOOKUPS)[number]

// flowlog has no starttime/endtime columns; run timing lives in the `data` JSON.
const FLOWLOG_SELECT = [
  'flowlogid',
  'partitionid',
  'createdon',
  'modifiedon',
  'type',
  'level',
  'ttlinseconds',
  'data',
  ...FLOWLOG_LOOKUPS.map((name) => `_${name}_value`),
].join(',')

// flowlog_level choice values.
const FLOWLOG_LEVEL_WARNING = 100000003
const FLOWLOG_LEVEL_ERROR = 100000004

// Bounds how many flow sessions a single listing request inspects.
const LIST_SESSION_SCAN_LIMIT = 100
const SESSION_LOG_CONCURRENCY = 5

function lookupValue(log: FlowLogRow, name: FlowLogLookup): string | undefined {
  const value = log[`_${name}_value`] ?? log[name]
  return typeof value === 'string' && value ? value : undefined
}

function statusFromLevel(level: unknown): string {
  if (level === FLOWLOG_LEVEL_ERROR) return 'Failed'
  if (level === FLOWLOG_LEVEL_WARNING) return 'Warning'
  return 'Information'
}

export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
    const top = parseInt(searchParams.get('$top') || '50', 10);
    const flowsessionId = searchParams.get('flowsessionId'); // Optional: specific flow session ID
    const workflowId = searchParams.get('workflowId'); // Optional: filter by workflow
    const startDate = searchParams.get('startDate'); // Optional: ISO date-time (UTC) inclusive lower bound
    const endDate = searchParams.get('endDate'); // Optional: ISO date-time (UTC) inclusive upper bound
    const idsOnly = searchParams.get('idsOnly') === '1'; // Optional: return only IDs matching range
    const maxIds = Math.max(1, Math.min(parseInt(searchParams.get('maxIds') || '10000', 10) || 10000, 50000));
    const maxSessions = Math.max(1, Math.min(parseInt(searchParams.get('maxSessions') || '500', 10) || 500, 5000));
    const direct = searchParams.get('direct') === '1'; // Optional: query flowlogs directly (no FlowSession)
    const countOnly = searchParams.get('countOnly') === '1'; // Optional: return count only (direct mode)
    const tableSelect = searchParams.get('tableSelect') === '1'; // Optional: run exact flowlogs table projection query
    const wantIds = idsOnly || countOnly;

    // Dataverse elastic logs often include microsecond precision timestamps like:
    // 2026-01-23T19:18:39.883481Z
    // JavaScript Date parsing is not reliable for >3 fractional digits.
    const normalizeIsoUtcToMs = (val: unknown): string | null | undefined => {
      if (!val || typeof val !== 'string') return typeof val === 'string' ? val : undefined;
      const m = val.match(
        /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/
      );
      if (!m) return val;
      const base = m[1];
      const frac = m[2] || '';
      const ms = (frac + '000').slice(0, 3);
      return `${base}.${ms}Z`;
    };

    const parseUtcMs = (val: unknown) => {
      if (!val) return NaN;
      const normalized = normalizeIsoUtcToMs(val);
      if (!normalized) return NaN;
      const ms = Date.parse(normalized);
      if (Number.isFinite(ms)) return ms;
      // As a last resort, try parsing the original string.
      return typeof val === 'string' ? Date.parse(val) : NaN;
    };

    const isValidIsoUtc = (val: string | null) => {
      if (!val) return true;
      if (typeof val !== 'string') return false;
      // Allow full ISO UTC timestamps only to avoid query injection.
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(val)) return false;
      return Number.isFinite(Date.parse(val));
    };

    if (!isValidIsoUtc(startDate) || !isValidIsoUtc(endDate)) {
      return Response.json(
        {
          error: 'Invalid date range',
          hint: 'Use ISO-8601 UTC timestamps like 2026-02-04T00:00:00.000Z for startDate/endDate.',
        },
        { status: 400 }
      );
    }

    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 });
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });
    }
    if (flowsessionId && !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(flowsessionId)) {
      return Response.json({ error: 'Invalid flowsessionId. Expected a GUID.' }, { status: 400 });
    }

    const normalizedInstanceUrl = instanceUrl.replace(/\/$/, '');

    // Acquire token scoped to the Dataverse org URL
    const access_token = await getDataverseTokenForUser(instanceUrl)

    const baseUrl = `${normalizedInstanceUrl}/api/data/v9.2`;
    const headers = {
      Authorization: `Bearer ${access_token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    };

    const nextLinkScope = {
      allowedOrigin: normalizedInstanceUrl,
      pathPrefix: `${new URL(baseUrl).pathname}/`,
    };
    const fetchFlowPage = <T,>(url: string) => fetchODataJson<ODataPage<T>>(url, { headers });

    if (tableSelect) {
      const tableSelectColumns = 'flowlogid,partitionid,_flowsessionid_value,createdon,modifiedon,data';
      const queryPath = `/api/data/v9.2/flowlogs?$select=${tableSelectColumns}`;
      const tableSelectUrl = `${baseUrl}/flowlogs?$select=${tableSelectColumns}`;
      const tableRes = await fetch(tableSelectUrl, { headers });

      const getRecordDate = (log: FlowLogRow) => {
        let parsedData: unknown = log?.data;
        if (typeof parsedData === 'string') {
          try {
            parsedData = JSON.parse(parsedData);
          } catch {
            parsedData = null;
          }
        }

        const parsed = parseFlowLogData(parsedData)
        const candidates = [
          { value: log?.createdon, source: 'createdon' },
          { value: parsed?.startTime, source: 'data.startTime' },
          { value: parsed?.endTime, source: 'data.endTime' },
          { value: log?.modifiedon, source: 'modifiedon' },
        ];

        for (const candidate of candidates) {
          if (candidate.value && typeof candidate.value === 'string' && candidate.value.trim()) {
            return {
              recorddate: candidate.value,
              recorddate_source: candidate.source,
            };
          }
        }

        return {
          recorddate: null,
          recorddate_source: null,
        };
      };

      if (!tableRes.ok) {
        const errorText = await tableRes.text();
        let parsedError = null;
        try {
          parsedError = JSON.parse(errorText);
        } catch {
          parsedError = null;
        }

        // Some Dataverse environments block direct queries on elastic child unowned tables.
        // Fall back to querying child rows through FlowSession relationships and project the
        // same response shape expected by the UI button.
        const errorCode = parsedError?.error?.code;
        const errorMessage = parsedError?.error?.message;
        const isElasticChildBlocked =
          (tableRes.status === 400 || tableRes.status === 403) &&
          (
            (typeof errorText === 'string' && (
              errorText.toLowerCase().includes('elastic child unowned table') ||
              errorText.toLowerCase().includes('parent record value')
            )) ||
            errorCode === '0x80097259' ||
            (typeof errorMessage === 'string' && errorMessage.toLowerCase().includes('parent record value'))
          );

        const shouldFallback = isElasticChildBlocked || tableRes.status === 400 || tableRes.status === 403;

        if (shouldFallback) {
          const projected: Array<Record<string, unknown>> = [];
          const topLimit = Math.max(1, Math.min(top || 100, 500));
          let childSuccessCount = 0;
          let childErrorCount = 0;

          try {
            const sessionWalk = await walkODataPages<{ flowsessionid?: string }>({
              initialUrl: `${baseUrl}/flowsessions?$top=50&$orderby=createdon desc&$select=flowsessionid`,
              ...nextLinkScope,
              maxPages: 11,
              collect: false,
              onError: 'partial',
              label: 'flowlogs-table-select-sessions',
              fetchPage: fetchFlowPage,
              onPage: async (sessions) => {
                for (const sess of sessions) {
                  if (!sess?.flowsessionid) continue;

                  const childUrl = `${baseUrl}/flowsessions(${sess.flowsessionid})/flowsession_flowlog_parentobjectid?$top=50&$select=${tableSelectColumns}`;
                  const childRes = await fetch(childUrl, { headers });
                  if (!childRes.ok) {
                    childErrorCount += 1;
                    continue;
                  }
                  childSuccessCount += 1;

                  const childJson = await childRes.json();
                  const children = Array.isArray(childJson?.value) ? childJson.value : [];

                  for (const log of children) {
                    if (!log?.flowlogid) continue;
                    const resolvedDate = getRecordDate(log);
                    projected.push({
                      flowlogid: log.flowlogid,
                      partitionid: log.partitionid ?? null,
                      _flowsessionid_value: lookupValue(log, 'flowsessionid') || sess.flowsessionid || null,
                      createdon: log.createdon ?? null,
                      ...resolvedDate,
                    });
                    if (projected.length >= topLimit) break;
                  }

                  if (projected.length >= topLimit) break;
                }

                if (projected.length >= topLimit) return 'stop';
              },
            });
            if (sessionWalk.error !== undefined) {
              if (!(sessionWalk.error instanceof ODataHttpError)) throw sessionWalk.error;
              childErrorCount += 1;
            }

            if (childErrorCount > 0 && childSuccessCount === 0) {
              return Response.json(
                {
                  error: 'Flowlogs table select query failed',
                  hint: 'Dataverse rejected the direct flowlogs query and every FlowSession fallback query.',
                  statusCode: tableRes.status,
                  stats: { successCount: childSuccessCount, errorCount: childErrorCount },
                  query: `GET <environment url>${queryPath}`,
                },
                { status: 502 }
              );
            }

            return Response.json({
              value: projected,
              queryMethod: 'flowsession_projection_fallback',
              directBlocked: true,
              directBlockedStep: 'tableSelect',
              partial: childErrorCount > 0,
              stats: { successCount: childSuccessCount, errorCount: childErrorCount },
              warning:
                'Direct flowlogs query is blocked by Dataverse for this elastic child table. Returned projected rows via FlowSession traversal.',
              query: `GET <environment url>${queryPath}`,
            });
          } catch (fallbackErr) {
            return toClientErrorResponse(fallbackErr, {
              fallback: 'Flowlogs table select query failed',
              logPrefix: '[FlowLogs] Table select projection fallback error',
              extra: {
                statusCode: tableRes.status,
                query: `GET <environment url>${queryPath}`,
              },
              status: tableRes.status,
            });
          }
        }

        return Response.json(
          {
            error: 'Flowlogs table select query failed',
            statusCode: tableRes.status,
            details: errorText,
            query: `GET <environment url>${queryPath}`,
          },
          { status: tableRes.status }
        );
      }

      const tableData = await tableRes.json() as DataverseListResponse<FlowLogRow>;
      const value = Array.isArray(tableData?.value)
        ? tableData.value.map((row: FlowLogRow) => ({
            ...row,
            ...getRecordDate(row),
          }))
        : [];

      return Response.json({
        value,
        '@odata.nextLink': tableData?.['@odata.nextLink'] || null,
        queryMethod: 'direct_flowlogs_table_select',
        query: `GET <environment url>${queryPath}`,
      });
    }

    const rangeStartMs = startDate ? Date.parse(startDate) : null;
    const rangeEndMs = endDate ? Date.parse(endDate) : null;

    const doesOverlapRange = (start: unknown, end: unknown) => {
      const startMs = parseUtcMs(start);
      const endMsRaw = parseUtcMs(end);
      const endMs = Number.isFinite(endMsRaw) ? endMsRaw : startMs;

      if (!Number.isFinite(startMs)) return false;
      if (!Number.isFinite(endMs)) return false;

      // Overlap semantics:
      // A log overlaps the range if: logStart <= rangeEnd AND logEnd >= rangeStart
      if (rangeEndMs != null && startMs > rangeEndMs) return false;
      if (rangeStartMs != null && endMs < rangeStartMs) return false;
      return true;
    };

    const applyTimeFilter = (items: TransformedFlowLog[]) => {
      if (!startDate && !endDate) return items;

      return (items || []).filter((log: TransformedFlowLog) => {
        const effectiveStart = log.starttime || log.createdon || log.endtime;
        const effectiveEnd = log.endtime || log.starttime || log.createdon;
        return doesOverlapRange(effectiveStart, effectiveEnd);
      });
    };

    const transformFlowLog = (
      log: FlowLogRow,
      fallbackFlowSessionId?: string,
      fallbackWorkflowName?: string,
    ): TransformedFlowLog => {
      let parsedData: unknown = log.data;
      if (typeof log.data === 'string') {
        try {
          parsedData = JSON.parse(log.data);
        } catch {
          parsedData = log.data;
        }
      }

      const parsed = parseFlowLogData(parsedData)
      const createdon = normalizeIsoUtcToMs(log.createdon);
      const starttime = normalizeIsoUtcToMs(parsed?.startTime || createdon);
      const endtime = normalizeIsoUtcToMs(parsed?.endTime);

      return {
        flowlogid: log.flowlogid || log.id,
        createdon,
        type: log.type,
        level: log.level,
        ttlinseconds: log.ttlinseconds,
        cloudflowid: lookupValue(log, 'cloudflowid'),
        cloudflowrunid: lookupValue(log, 'cloudflowrunid'),
        desktopflowid: lookupValue(log, 'desktopflowid'),
        flowsessionid: lookupValue(log, 'flowsessionid') || fallbackFlowSessionId,
        flowmachineid: lookupValue(log, 'flowmachineid'),
        flowmachinegroupid: lookupValue(log, 'flowmachinegroupid'),
        workqueueid: lookupValue(log, 'workqueueid'),
        workqueueitemid: lookupValue(log, 'workqueueitemid'),
        data: parsedData,
        starttime,
        endtime,
        status: parsed?.status || statusFromLevel(log.level),
        workflowname: parsed?.workflowName || fallbackWorkflowName,
        errormessage: parsed?.errorMessage,
        errorcode: parsed?.errorCode,
      };
    };

    const isElasticChildUnownedBlocked = (statusCode: number, errorText: string) => {
      if ((statusCode !== 400 && statusCode !== 403) || typeof errorText !== 'string') {
        return false;
      }
      return errorText.toLowerCase().includes('elastic child unowned table');
    };

    let directBlockedByDataverse = false;
    let directBlockedStep: string | null = null;

    // A direct @odata.count only honors the createdon upper bound, so it cannot answer
    // an overlap-aware range count; those go through FlowSession traversal instead.
    const rangeAwareCountRequired = countOnly && Boolean(startDate);

    // DIRECT MODE: Query flowlogs elastic table without traversing FlowSession.
    // NOTE: Some orgs block direct queries for elastic child *unowned* tables unless a parent record value is provided.
    // In that case Dataverse returns:
    //   0x80097259 "This operation on elastic child unowned table is not allowed without parent record value."
    // We treat that as a signal to fall back to the FlowSession traversal method.
    if ((direct || countOnly) && !rangeAwareCountRequired) {
      try {
        let directBlocked = false;
        const filterParts: string[] = [];

        // Keep consistent with existing logic: only apply an upper bound to avoid missing overlaps.
        if (endDate) filterParts.push(`createdon le ${endDate}`);

        // workflowId (if supplied) is expected to be a GUID.
        if (workflowId && /^[0-9a-fA-F-]{36}$/.test(workflowId)) {
          filterParts.push(`_cloudflowid_value eq ${workflowId}`);
        }

        const filterClause = filterParts.length
          ? `&$filter=${encodeURIComponent(filterParts.join(' and '))}`
          : '';

        if (countOnly) {
          // Dataverse rejects $top=0 for this endpoint in some tenants; use $top=1 and read @odata.count.
          const countUrl = `${baseUrl}/flowlogs?$count=true&$top=1${filterClause}`;
          const countRes = await fetch(countUrl, { headers });

          if (!countRes.ok) {
            const errorText = await countRes.text();
            if (isElasticChildUnownedBlocked(countRes.status, errorText)) {
              console.warn('[FlowLogs] Direct count blocked by Dataverse; falling back to FlowSessions.');
              directBlocked = true;
              directBlockedByDataverse = true;
              directBlockedStep = 'countOnly';
              // Fall through to FlowSessions traversal below.
            } else {
              console.error('[FlowLogs] Direct count query failed:', countRes.status, errorText);
              // Best-effort: avoid surfacing count failures as SWR errors in the UI.
              return Response.json({
                count: null,
                truncated: false,
                countIsLowerBound: false,
                error: 'Direct flowlogs count failed',
                statusCode: countRes.status,
                details: errorText,
                queryMethod: 'direct_flowlogs',
              });
            }
          } else {
            const countData = await countRes.json().catch(() => ({})) as DataverseListResponse<FlowLogRow>;
            const count = typeof countData['@odata.count'] === 'number' ? countData['@odata.count'] : null;
            return Response.json({ count, queryMethod: 'direct_flowlogs', raw: countData });
          }
        }

        // If the count-only direct query was blocked, do not attempt other direct operations.
        if (!directBlocked && idsOnly) {
          // In idsOnly mode, we may need to page through results to capture the full range.
          // We still apply the precise overlap filter in JS.
          const idSet = new Set<string>();
          let truncated = false;

          const idsWalk = await walkODataPages<FlowLogRow>({
            initialUrl: `${baseUrl}/flowlogs?$top=100&$orderby=createdon desc&$select=${FLOWLOG_SELECT}${filterClause}`,
            ...nextLinkScope,
            maxPages: 201,
            collect: false,
            onError: 'partial',
            label: 'flowlogs-ids-only',
            fetchPage: fetchFlowPage,
            onPage: (logs) => {
              const transformed = logs
                .map((log: FlowLogRow) => transformFlowLog(log))
                .filter((x: TransformedFlowLog) => x && Boolean(x.flowlogid));

              for (const item of applyTimeFilter(transformed)) {
                if (!item.flowlogid) continue;
                if (idSet.size >= maxIds) {
                  truncated = true;
                  return 'stop';
                }
                idSet.add(item.flowlogid);
              }
            },
          });

          if (idsWalk.error !== undefined) {
            if (!(idsWalk.error instanceof ODataHttpError)) throw idsWalk.error;
            const { status: idsStatus, body: idsErrorText } = idsWalk.error;
            if (isElasticChildUnownedBlocked(idsStatus, idsErrorText)) {
              console.warn('[FlowLogs] Direct idsOnly blocked by Dataverse (elastic child unowned table)');
              directBlocked = true;
              directBlockedByDataverse = true;
              directBlockedStep = 'idsOnly';
            } else {
              console.error('[FlowLogs] Direct idsOnly query failed:', idsStatus, idsErrorText);
              return Response.json(
                {
                  error: 'Direct flowlogs query failed',
                  statusCode: idsStatus,
                  details: idsErrorText,
                },
                { status: idsStatus }
              );
            }
          } else if (idsWalk.stopReason === 'invalid_next_link' || idsWalk.stopReason === 'page_cap') {
            truncated = true;
          }

          if (!directBlocked) {
            const ids = Array.from(idSet);
            return Response.json({ ids, total: ids.length, truncated, queryMethod: 'direct_flowlogs' });
          }
        }

        if (!idsOnly && !directBlocked) {
          const directUrl = `${baseUrl}/flowlogs?$top=${Math.max(1, Math.min(top, 500))}&$orderby=createdon desc&$select=${FLOWLOG_SELECT}${filterClause}`;
          const directRes = await fetch(directUrl, { headers });
          if (!directRes.ok) {
            const errorText = await directRes.text();
            if (isElasticChildUnownedBlocked(directRes.status, errorText)) {
              // Dataverse blocks direct queries on elastic child unowned tables.
              // Fall through to FlowSessions traversal so the user still sees data.
              directBlocked = true;
              directBlockedByDataverse = true;
              directBlockedStep = 'list';
              console.warn('[FlowLogs] Direct query blocked by Dataverse (status', directRes.status, '); falling back to FlowSessions.', errorText.slice(0, 200));
            } else {
              console.error('[FlowLogs] Direct query failed:', directRes.status, errorText);
              return Response.json(
                {
                  error: 'Direct flowlogs query failed',
                  statusCode: directRes.status,
                  details: errorText,
                },
                { status: directRes.status }
              );
            }
          } else {
            const directData = await directRes.json() as DataverseListResponse<FlowLogRow>;
            const raw = directData.value || [];
            const transformed = raw.map((log: FlowLogRow) => transformFlowLog(log));
            const filtered = applyTimeFilter(transformed);
            return Response.json({
              value: filtered,
              '@odata.nextLink': directData['@odata.nextLink'],
              queryMethod: 'direct_flowlogs',
            });
          }
        }
      } catch (directErr) {
        return toClientErrorResponse(directErr, {
          fallback: 'Direct flowlogs query failed',
          logPrefix: '[FlowLogs] Direct query exception',
        });
      }
    }

    // If specific flowsession ID provided, query through parent-child relationship
    if (flowsessionId) {
      try {
        const filterParts: string[] = [];
        // Only apply an upper-bound on createdon to avoid excluding overlapping runs
        // that started before the selected startDate but ended within the range.
        if (endDate) filterParts.push(`createdon le ${endDate}`);
        const filterClause = filterParts.length ? `&$filter=${encodeURIComponent(filterParts.join(' and '))}` : '';

        const sessionUrl = `${baseUrl}/flowsessions(${flowsessionId})/flowsession_flowlog_parentobjectid?$top=${top}${filterClause}`;
        const sessionRes = await fetch(sessionUrl, { headers });
        
        if (!sessionRes.ok) {
          const errorText = await sessionRes.text();
          console.error('FlowSession relationship query error:', sessionRes.status, errorText);
          
          // Fall through to FlowSessions per-session querying
        } else {
          const sessionData = await sessionRes.json() as DataverseListResponse<FlowLogRow>;
          const raw = sessionData.value || [];

          const transformed = raw.map((log: FlowLogRow) => transformFlowLog(log, flowsessionId));

          const filtered = applyTimeFilter(transformed);

          if (wantIds) {
            const ids = filtered.map((x: TransformedFlowLog) => x.flowlogid).filter((id): id is string => Boolean(id));
            if (countOnly && !idsOnly) {
              return Response.json({
                count: ids.length,
                truncated: false,
                queryMethod: 'flowsession_relationship',
                flowsessionId,
              });
            }

            return Response.json({ ids, total: ids.length, queryMethod: 'flowsession_relationship', flowsessionId });
          }

          return Response.json({
            value: filtered,
            '@odata.nextLink': sessionData['@odata.nextLink'],
            queryMethod: 'flowsession_relationship',
            flowsessionId,
          });
        }
      } catch (e) {
        console.warn('FlowSession relationship query failed, trying FlowSessions per-session query:', e);
      }
    }

    const queryViaFlowSessions = async () => {
      try {
        logger.debug('[FlowLogs] Querying FlowSessions individually...');

        // Step 1: Query flow sessions (paged) to cover the full date range selection.
        // Note: Cannot use $expand on elastic child tables without parent record value.
        const sessionFilterParts: string[] = [];
        if (endDate) sessionFilterParts.push(`createdon le ${endDate}`);
        const sessionFilterClause = sessionFilterParts.length
          ? `&$filter=${encodeURIComponent(sessionFilterParts.join(' and '))}`
          : '';

        const sessionTop = wantIds ? 100 : 50;
        const sessionsInitialUrl = `${baseUrl}/flowsessions?$top=${sessionTop}&$orderby=createdon desc&$select=flowsessionid,name,createdon${sessionFilterClause}`;

        // Listing stops once enough logs are collected; ID/count modes run to exhaustion or limits.
        const listLimit = Math.max(1, Math.min(top, 500));
        const sessionLimit = wantIds ? maxSessions : Math.min(maxSessions, LIST_SESSION_SCAN_LIMIT);

        const allLogs: TransformedFlowLog[] = [];
        const idSet = new Set<string>();
        let successCount = 0;
        let errorCount = 0;
        let sessionsProcessed = 0;
        let sessionsWithLogs = 0;
        let truncated = false;
        let sessionScanLimitReached = false;
        let stopScanning = false;
        // Set when rows or sessions may exist that this request did not read.
        let moreAvailable = false;

        // Listing only needs `listLimit` rows, so child pages and per-session reads are
        // capped there. Sessions are read newest-first and each is capped independently,
        // which keeps the collected set independent of concurrent completion order.
        const childPageSize = wantIds ? 500 : Math.min(500, listLimit);

        type SessionLogsResult = { ok: boolean; found: number; stop?: boolean; cut?: boolean };

        const fetchSessionLogs = async (flowsessionId: string, sessionName?: string): Promise<SessionLogsResult> => {
          let found = 0;
          let idCapReached = false;
          const sessionLogs: TransformedFlowLog[] = [];

          const logsWalk = await walkODataPages<FlowLogRow>({
            initialUrl: `${baseUrl}/flowsessions(${flowsessionId})/flowsession_flowlog_parentobjectid?$top=${childPageSize}&$select=${FLOWLOG_SELECT}`,
            ...nextLinkScope,
            maxPages: 51,
            collect: false,
            onError: 'partial',
            label: 'flowlogs-session-logs',
            fetchPage: fetchFlowPage,
            onPage: (logs) => {
              found += logs.length;

              for (const log of logs) {
                const transformed = transformFlowLog(log, flowsessionId, sessionName);
                if (!transformed.flowlogid) continue;
                if (!doesOverlapRange(transformed.starttime, transformed.endtime || transformed.starttime)) continue;

                if (wantIds) {
                  // Concurrent sessions share idSet; check the cap before adding.
                  if (idSet.size >= maxIds) {
                    truncated = true;
                    idCapReached = true;
                    return 'stop';
                  }
                  idSet.add(transformed.flowlogid);
                } else {
                  sessionLogs.push(transformed);
                }
              }

              if (!wantIds && sessionLogs.length >= listLimit) return 'stop';
            },
          });

          if (logsWalk.error !== undefined) {
            if (!(logsWalk.error instanceof ODataHttpError)) throw logsWalk.error;
            return { ok: false, found };
          }
          if (idCapReached) return { ok: true, found, stop: true };

          allLogs.push(...sessionLogs);
          return logsWalk.stopReason === 'exhausted' ? { ok: true, found } : { ok: true, found, cut: true };
        };

        const sessionsWalk = await walkODataPages<FlowSessionRow>({
          initialUrl: sessionsInitialUrl,
          ...nextLinkScope,
          // Every non-empty page consumes sessions, so sessionLimit bounds the page count.
          maxPages: sessionLimit + 1,
          collect: false,
          onError: 'partial',
          label: 'flowlogs-sessions',
          fetchPage: fetchFlowPage,
          onPage: async (pageRows, { hasMore, nextUrl }) => {
            const sessions = pageRows.filter((sess) => Boolean(sess?.flowsessionid));
            if (hasMore && !nextUrl) moreAvailable = true;

            let processedInPage = 0;
            while (processedInPage < sessions.length && !stopScanning) {
              const remaining = sessionLimit - sessionsProcessed;
              if (remaining <= 0) {
                sessionScanLimitReached = true;
                stopScanning = true;
                break;
              }

              const batch = sessions.slice(processedInPage, processedInPage + Math.min(SESSION_LOG_CONCURRENCY, remaining));
              processedInPage += batch.length;
              sessionsProcessed += batch.length;

              const results = await Promise.all(
                batch.map((sess) =>
                  fetchSessionLogs(sess.flowsessionid, sess.name).catch((): SessionLogsResult => ({ ok: false, found: 0 }))
                )
              );

              for (const r of results) {
                if (r.ok) successCount++;
                else errorCount++;
                if (r.found > 0) sessionsWithLogs++;
                if (r.stop) stopScanning = true;
                if (r.cut) moreAvailable = true;
              }

              if (!wantIds && allLogs.length >= listLimit) stopScanning = true;
            }

            // Stopping before the end of this page, or with another page pending, leaves sessions unread.
            if (processedInPage < sessions.length) moreAvailable = true;

            if (!stopScanning && nextUrl && sessionsProcessed >= sessionLimit) {
              sessionScanLimitReached = true;
              stopScanning = true;
            }
            if (stopScanning && nextUrl) moreAvailable = true;

            return stopScanning ? 'stop' : undefined;
          },
        });

        if (sessionsWalk.error !== undefined) {
          if (!(sessionsWalk.error instanceof ODataHttpError)) throw sessionsWalk.error;
          const sessionsStatus = sessionsWalk.error.status;
          logger.error('[FlowLogs] FlowSessions query failed', { status: sessionsStatus });

          if (countOnly && !idsOnly) {
            // Best-effort: counts should not hard-fail the page.
            return Response.json({
              count: null,
              truncated: false,
              countIsLowerBound: false,
              error: 'Unable to count flowlogs',
              hint: 'FlowSession query failed. Desktop Flow Logs V2 may not be enabled or available in this environment. Check Power Platform Admin Center → Environment Settings → Features → Desktop flow run action logs configuration.',
              statusCode: sessionsStatus,
              documentationUrl: 'https://learn.microsoft.com/en-us/power-automate/desktop-flows/configure-desktop-flow-logs',
              queryMethod: 'flowsessions_individual',
            });
          }

          return Response.json(
            {
              error: 'Desktop Flow Logs not available',
              hint: 'FlowSession query failed. Desktop Flow Logs V2 may not be enabled or available in this environment. Check Power Platform Admin Center → Environment Settings → Features → Desktop flow run action logs configuration.',
              statusCode: sessionsStatus,
              directBlocked: directBlockedByDataverse,
              directBlockedStep,
              documentationUrl: 'https://learn.microsoft.com/en-us/power-automate/desktop-flows/configure-desktop-flow-logs',
            },
            { status: 404 }
          );
        }

        if (sessionsWalk.stopReason === 'page_cap' || sessionsWalk.stopReason === 'invalid_next_link') {
          moreAvailable = true;
        }

        if (wantIds && (sessionScanLimitReached || moreAvailable)) truncated = true;

        const partial = errorCount > 0;
        const stats = {
          sessionsProcessed,
          successCount,
          errorCount,
          sessionsWithLogs,
          sessionScanLimit: sessionLimit,
          sessionScanLimitReached,
        };

        // Every child query failed: an empty list would look like "no logs" when nothing was read.
        if (successCount === 0 && errorCount > 0) {
          logger.warn('[FlowLogs] Every FlowSession child log query failed', { errorCount });
          if (countOnly && !idsOnly) {
            return Response.json({
              count: null,
              truncated: false,
              countIsLowerBound: false,
              error: 'Unable to count flowlogs',
              hint: 'Dataverse rejected the flow log query for every flow session that was checked.',
              queryMethod: 'flowsessions_individual',
              stats,
            });
          }
          return Response.json(
            {
              error: 'Flow logs could not be read',
              hint: 'Dataverse rejected the flow log query for every flow session that was checked. Confirm you have read access to Flow Session and Flow Log records in this environment.',
              queryMethod: 'flowsessions_individual',
              directBlocked: directBlockedByDataverse,
              directBlockedStep,
              stats,
            },
            { status: 502 }
          );
        }

        if (wantIds) {
          const ids = Array.from(idSet);
          const lowerBound = truncated || partial;
          if (countOnly && !idsOnly) {
            return Response.json({
              count: ids.length,
              truncated,
              countIsLowerBound: lowerBound,
              partial,
              hint: lowerBound
                ? 'Count is a lower bound. Some flow sessions were not read, or a limit was reached. Narrow the date range and try again.'
                : undefined,
              queryMethod: 'flowsessions_individual',
              stats,
            });
          }

          return Response.json({
            ids,
            total: ids.length,
            truncated,
            partial,
            queryMethod: 'flowsessions_individual',
            directBlocked: directBlockedByDataverse,
            directBlockedStep,
            stats,
          });
        }

        const filtered = applyTimeFilter(allLogs)
          .sort((a, b) => (parseUtcMs(b.starttime) || 0) - (parseUtcMs(a.starttime) || 0));
        const value = filtered.slice(0, listLimit);

        return Response.json({
          value,
          hasMore: filtered.length > listLimit || moreAvailable,
          partial,
          sessionScanLimitReached,
          queryMethod: 'flowsessions_individual',
          directBlocked: directBlockedByDataverse,
          directBlockedStep,
          stats,
          note: 'Queried FlowSessions for child logs',
        });
      } catch (fallbackErr) {
        if (countOnly && !idsOnly) {
          // Best-effort: counts should not hard-fail the page.
          return toClientErrorResponse(fallbackErr, {
            fallback: 'Unable to count flowlogs',
            logPrefix: '[FlowLogs] FlowSessions count fallback error',
            status: 200,
            extra: {
              count: null,
              truncated: false,
              countIsLowerBound: false,
              hint: 'FlowSessions query failed. Desktop Flow Logs V2 may not be enabled in this environment. Enable it in Power Platform Admin Center → Environment Settings → Features → Desktop flow run action logs configuration.',
              documentationUrl: 'https://learn.microsoft.com/en-us/power-automate/desktop-flows/configure-desktop-flow-logs',
              queryMethod: 'flowsessions_individual',
            },
          });
        }

        return toClientErrorResponse(fallbackErr, {
          fallback: 'Desktop Flow Logs not available',
          logPrefix: '[FlowLogs] FlowSessions availability fallback error',
          status: 404,
          extra: {
            hint: 'FlowSessions query failed. Desktop Flow Logs V2 may not be enabled in this environment. Enable it in Power Platform Admin Center → Environment Settings → Features → Desktop flow run action logs configuration.',
            documentationUrl: 'https://learn.microsoft.com/en-us/power-automate/desktop-flows/configure-desktop-flow-logs',
          },
        });
      }
    };

    return queryViaFlowSessions();
  } catch (e) {
    return toClientError(e, {
      fallback: 'Request failed',
      logPrefix: '[FlowLogs] GET route error',
      extra: {
        hint: 'Ensure Desktop Flow Logs V2 is enabled in Power Platform Admin Center. See: https://learn.microsoft.com/en-us/power-automate/desktop-flows/configure-desktop-flow-logs',
      },
    });
  }
}

// DELETE endpoint for bulk deletion of flowlogs using DeleteMultiple action
// DeleteMultiple is supported ONLY for elastic tables
// Docs: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/deletemultiple
export async function DELETE(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');

    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 });
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });
    }

    // Parse request body for flowlog IDs to delete
    const parsedBody = DataverseFlowLogDeleteBodySchema.safeParse(await req.json().catch(() => null))
    if (!parsedBody.success) {
      return Response.json({ 
        error: 'Missing or invalid flowlogIds array',
        hint: 'Provide an array of flowlog GUIDs to delete, e.g., { "flowlogIds": ["guid1", "guid2"] }'
      }, { status: 400 });
    }
    const { flowlogIds } = parsedBody.data

    const batchSize = 100; // Microsoft recommends max 100 records per DeleteMultiple request for elastic tables

    // This handler can partially succeed, and every failure path returns rather
    // than throwing, so each terminal exit records its own outcome explicitly.
    const auditBase = {
      request: req,
      session,
      operation: 'DataverseFlowLogDelete',
      service: 'PowerPlatform',
      targetType: 'dataverseFlowLog',
    };
    const auditDetails = (extra: Record<string, unknown> = {}) => ({
      upstreamApi: 'Dataverse /api/data/v9.2/DeleteMultiple',
      actorRole: getRoleFromSession(session),
      requestedCount: flowlogIds.length,
      ...extra,
    });
    const auditOutcome = async (deleted: number, failed: number, extra: Record<string, unknown> = {}) => {
      if (failed > 0) {
        await logSensitiveActionFailure({
          ...auditBase,
          error: { statusCode: deleted > 0 ? 207 : 500 },
          details: auditDetails({ affectedCount: deleted, failedCount: failed, ...extra }),
        });
        return;
      }
      await logSensitiveActionSuccess({
        ...auditBase,
        details: auditDetails({ affectedCount: deleted, failedCount: 0, ...extra }),
      });
    };

    // Acquire token scoped to the Dataverse org URL
    const access_token = await getDataverseTokenForUser(instanceUrl)

    const baseUrl = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2`;
    const deleteUrl = `${baseUrl}/DeleteMultiple`;

    const headers = {
      Authorization: `Bearer ${access_token}`,
      'Content-Type': 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      // Include error details for elastic tables (partial success handling)
      'Prefer': 'odata.include-annotations=Microsoft.PowerApps.CDS.ErrorDetails.*'
    };

    const deleteIndividually = async (ids: string[]) => {
      const deleteResults: DeleteResultDetail[] = [];
      let successCount = 0;
      let failureCount = 0;

      for (const flowlogId of ids) {
        try {
          const individualDeleteUrl = `${baseUrl}/flowlogs(${flowlogId})`;
          const individualRes = await fetch(individualDeleteUrl, {
            method: 'DELETE',
            headers,
          });

          if (individualRes.status === 204 || individualRes.status === 200) {
            successCount++;
            deleteResults.push({
              flowlogId,
              success: true,
              statusCode: individualRes.status,
              error: null,
            });
          } else {
            failureCount++;
            const errorText = await individualRes.text();
            deleteResults.push({
              flowlogId,
              success: false,
              statusCode: individualRes.status,
              error: errorText || 'Delete failed',
            });
          }
        } catch (deleteError) {
          failureCount++;
          console.error('[FlowLogs] Individual delete request failed:', {
            flowlogId,
            error: deleteError,
          });
          deleteResults.push({
            flowlogId,
            success: false,
            statusCode: 500,
            error: 'Network error',
          });
        }
      }

      return { successCount, failureCount, deleteResults };
    };

    const deleteBatch = async (ids: string[], _startIndex: number) => {
      const targets = ids.map((id: string) => ({
        '@odata.type': 'Microsoft.Dynamics.CRM.flowlog',
        flowlogid: id,
      }));

      const deleteRes = await fetch(deleteUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ Targets: targets }),
      });

      if (deleteRes.status === 204) {
        return {
          successCount: ids.length,
          failureCount: 0,
          details: ids.map((flowlogId) => ({
            flowlogId,
            success: true,
            statusCode: 204,
            error: null,
          })),
          status: 204,
        };
      }

      const responseText = await deleteRes.text();
      let errorJson: DeleteMultipleErrorResponse;
      try {
        errorJson = JSON.parse(responseText) as DeleteMultipleErrorResponse;
      } catch {
        errorJson = { raw: responseText };
      }

      if (deleteRes.status === 404) {
        return { notAvailable: true, status: 404, errorJson };
      }

      if (errorJson?.error?.['@Microsoft.PowerApps.CDS.ErrorDetails.OperationResults']) {
        const results = errorJson.error['@Microsoft.PowerApps.CDS.ErrorDetails.OperationResults'];
        const details = results.map((r, idx: number) => {
          const reqIndex = typeof r.RequestIndex === 'number' ? r.RequestIndex : idx;
          const flowlogId = ids[reqIndex] || ids[idx];
          const ok = r.StatusCode >= 200 && r.StatusCode < 300;
          return {
            flowlogId,
            success: ok,
            statusCode: r.StatusCode,
            error: r.Error || null,
          };
        });

        const successCount = details.filter((d: DeleteResultDetail) => d.success).length;
        const failureCount = details.length - successCount;

        return {
          successCount,
          failureCount,
          details,
          status: 207,
        };
      }

      // Unknown error shape: treat entire batch as failed.
      return {
        successCount: 0,
        failureCount: ids.length,
        details: ids.map((flowlogId) => ({
          flowlogId,
          success: false,
          statusCode: deleteRes.status,
          error: errorJson?.error?.message || errorJson?.raw || 'DeleteMultiple failed',
        })),
        status: deleteRes.status,
        errorJson,
      };
    };

    let deletedCount = 0;
    let failedCount = 0;
    const details: DeleteResultDetail[] = [];

    // Process in batches of 100
    for (let i = 0; i < flowlogIds.length; i += batchSize) {
      const batchIds = flowlogIds.slice(i, i + batchSize);
      const result = await deleteBatch(batchIds, i);

      if (result?.notAvailable) {
        logger.debug('[FlowLogs] DeleteMultiple not available, deleting records individually...');
        const indiv = await deleteIndividually(flowlogIds);
        deletedCount = indiv.successCount;
        failedCount = indiv.failureCount;
        await auditOutcome(deletedCount, failedCount);
        return indiv.failureCount === 0
          ? Response.json({
              success: true,
              deletedCount,
              message: `Successfully deleted ${deletedCount} flowlog record(s)`,
              fallbackUsed: 'individual-delete',
              note: 'DeleteMultiple not available, used individual DELETE requests',
            })
          : indiv.successCount > 0
            ? Response.json(
                {
                  success: true,
                  partialSuccess: true,
                  deletedCount,
                  failedCount,
                  totalRequested: flowlogIds.length,
                  details: indiv.deleteResults,
                  message: `Deleted ${deletedCount} record(s), ${failedCount} failed`,
                  fallbackUsed: 'individual-delete',
                  note: 'DeleteMultiple not available, used individual DELETE requests',
                },
                { status: 207 }
              )
            : Response.json(
                {
                  success: false,
                  deletedCount: 0,
                  failedCount,
                  totalRequested: flowlogIds.length,
                  details: indiv.deleteResults,
                  error: 'All delete operations failed',
                  fallbackUsed: 'individual-delete',
                },
                { status: 500 }
              );
      }

      deletedCount += result.successCount || 0;
      failedCount += result.failureCount || 0;
      if (Array.isArray(result.details)) details.push(...result.details);
    }

    if (failedCount === 0) {
      await auditOutcome(deletedCount, 0);
      return Response.json({
        success: true,
        deletedCount,
        message: `Successfully deleted ${deletedCount} flowlog record(s)`,
      });
    }

    await auditOutcome(deletedCount, failedCount);

    if (deletedCount > 0) {
      return Response.json(
        {
          success: true,
          partialSuccess: true,
          deletedCount,
          failedCount,
          totalRequested: flowlogIds.length,
          details,
          message: `Deleted ${deletedCount} record(s), ${failedCount} failed`,
        },
        { status: 207 }
      );
    }

    return Response.json(
      {
        success: false,
        deletedCount: 0,
        failedCount,
        totalRequested: flowlogIds.length,
        details,
        error: 'DeleteMultiple operation failed',
        hint: 'Ensure: 1) Desktop Flow Logs V2 is enabled, 2) Application user has delete permissions on flowlog table, 3) Provided flowlog IDs are valid',
        documentationUrl: 'https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/deletemultiple',
      },
      { status: 500 }
    );

  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'DataverseFlowLogDelete',
      service: 'PowerPlatform',
      targetType: 'dataverseFlowLog',
      error: e,
      details: {
        upstreamApi: 'Dataverse /api/data/v9.2/DeleteMultiple',
        actorRole: getRoleFromSession(session),
      },
    });
    return toClientError(e, {
      fallback: 'Request failed',
      logPrefix: '[FlowLogs] DELETE route error',
      extra: { hint: 'Ensure DeleteMultiple is supported for elastic tables in your Dataverse environment' },
    });
  }
}
