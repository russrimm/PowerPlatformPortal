/**
 * Power Platform Token Helper
 * 
 * This module implements OAuth 2.0 token acquisition patterns for Power Platform APIs
 * following Microsoft's official authentication guidance.
 * 
 * Reference: https://learn.microsoft.com/en-us/power-platform/admin/security/authenticate-services
 * 
 * Key Flows Implemented:
 * 1. On-Behalf-Of (OBO) Flow - Exchange user tokens for Power Platform API tokens
 * 2. Refresh Token Exchange - Fallback when OBO tokens expire
 * 3. Token Caching & Expiration - Automatic token refresh with 5-minute buffer
 * 
 * Supported APIs:
 * - Power Platform API (api.bap.microsoft.com / api.powerplatform.com)
 * - Power Apps API (api.powerapps.com)
 * - Dataverse API (org.crm.dynamics.com)
 * - Microsoft Fabric API (api.fabric.microsoft.com)
 */

import { AuthError } from '@azure/msal-node';
import { adminConsentDetail, DATAVERSE_CONSENT_PERMISSIONS } from '@/lib/auth/consentGuidance'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getDelegatedCca } from '@/lib/delegatedCca'

/**
 * Delegated credentials forwarded from `getServerTokens()`, whose fields are
 * `string | null`. Accepted as nullable here so callers can pass the session
 * tokens through without pre-filtering.
 */
export interface DelegatedTokenArguments {
  userAccessToken?: string | null
  userIdToken?: string | null
  refreshToken?: string | null
}

// Read environment variables lazily to avoid build-time errors
const isDevelopment = process.env.NODE_ENV === 'development';
const debugTokens = false;

const getCca = getDelegatedCca;

/**
 * Narrow a thrown value to its message text. `catch` bindings are `unknown`
 * under `strict`, and MSAL rejects with `Error` instances, but a non-Error
 * throw must still produce readable diagnostics rather than "undefined".
 */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Entra's short error code, present only when MSAL rejects with an `AuthError`. */
function authErrorCode(err: unknown): string | undefined {
  return err instanceof AuthError ? err.errorCode : undefined;
}

/** MSAL's detailed error text, present only when it rejects with an `AuthError`. */
function authErrorDetail(err: unknown): string | undefined {
  return err instanceof AuthError ? err.errorMessage : undefined;
}

/**
 * Check if a JWT token is expired or will expire soon
 * @param {string} token - The JWT token to check
 * @param {number} bufferSeconds - Consider token expired if it expires within this many seconds (default: 600 = 10 minutes)
 * @returns {boolean} - True if token is expired or will expire soon, false otherwise
 */
function isTokenExpired(token: string | null | undefined, bufferSeconds = 600): boolean {
  if (!token || typeof token !== 'string') return true;
  
  try {
    // JWT tokens have 3 parts separated by dots: header.payload.signature
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    
    // Decode the payload (second part)
    const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
    
    // Check if exp claim exists
    if (!payload.exp || typeof payload.exp !== 'number') {
      // If no expiry claim, consider it valid (shouldn't happen with proper tokens)
      return false;
    }
    
    // exp is in seconds since epoch, Date.now() is in milliseconds
    const expiryTime = payload.exp * 1000;
    const currentTime = Date.now();
    const bufferTime = bufferSeconds * 1000;
    
    // Token is expired if: current time + buffer >= expiry time
    const isExpired = (currentTime + bufferTime) >= expiryTime;
    
    if (isExpired) {
      const expiryDate = new Date(expiryTime).toISOString();
      const currentDate = new Date(currentTime).toISOString();
    }
    
    return isExpired;
  } catch (err) {
    // If we can't decode it, assume it's invalid
    return true;
  }
}

/**
 * Detect Entra "not consented" failures (AADSTS65001). These are configuration
 * problems, not expired sessions — signing the user out will never fix them.
 */
function isConsentError(message: string | null | undefined): boolean {
  if (!message) return false;
  return message.includes('AADSTS65001') || message.toLowerCase().includes('has not consented');
}

/**
 * Build an error that API routes can translate into a `consentRequired` response
 * instead of a generic 401 (which forces a sign-out redirect on the client).
 *
 * `message` carries the raw AADSTS chain for operators and is never sent to the
 * browser. `clientDetail` is the short, safe version `toClientError` surfaces
 * as `details`. Keep it under 300 characters: `describeClientApiError` drops
 * longer details and shows a generic message instead.
 *
 * `permissions` optionally names the delegated permissions an admin must grant,
 * so the message says what to approve instead of only which API is blocked.
 * Consent is evaluated in the organization the user signed in to, which can
 * differ from the one that owns the app registration, so the steps point at the
 * enterprise application rather than the registration.
 */
function consentRequiredError(
  resourceName: string,
  appId: string,
  errors: string[],
  scopes: string[],
  permissions?: string,
): DelegatedAuthRequiredError {
  const clientDetail = permissions
    ? adminConsentDetail(resourceName, permissions)
    : `Admin consent required for the ${resourceName} API. ` +
      `An Entra administrator must grant this app registration the delegated ` +
      `permissions for application ${appId}.`;
  const err = new DelegatedAuthRequiredError(
    'consent_required',
    `${clientDetail} Errors: ${errors.join('; ')}`,
    scopes,
    clientDetail
  );
  // `consentRequired` is set by the constructor for the 'consent_required'
  // reason, so routes that inspect the flag directly (e.g.
  // src/app/api/power-platform/connectors/route.ts) still see it.
  return err;
}

function isConsentOrGrantError(message: string | null | undefined): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    message.includes('AADSTS65001') ||
    message.includes('AADSTS50013') ||
    lower.includes('has not consented') ||
    lower.includes('signature validation')
  );
}

// First-party application IDs for the resources this module acquires delegated
// tokens for. Surfaced in consent errors so an admin knows exactly which API to
// grant. Reference: https://learn.microsoft.com/en-us/power-platform/admin/programmability-authentication-v2
const POWERAPPS_SERVICE_APP_ID = '475226c6-020e-4fb2-8a90-7a972cbfc1d4';
const POWER_PLATFORM_API_APP_ID = '8578e004-a5c6-46e7-913e-12f58912df43';
const POWER_AUTOMATE_APP_ID = '7df0a125-d3be-4c96-aa54-591f83ff541c';
// Microsoft Flow Service delegated permissions: Flows.Read.All covers listing and
// inspecting flows; Flows.Manage.All is only needed for delete and share.
// Microsoft does not publish a per-endpoint scope table for api.flow.microsoft.com.
const POWER_AUTOMATE_CONSENT_PERMISSIONS = 'Flows.Read.All (Flows.Manage.All to delete or share flows)';
const PVA_APP_ID = '96ff4394-9197-43aa-b393-6a41652e21f8';
const DATAVERSE_APP_ID = '00000007-0000-0000-c000-000000000000';

export async function acquireTokenByRefreshToken(
  refreshToken: string | null | undefined,
  scopes: string[],
): Promise<string> {
  if (!refreshToken) throw new Error('Missing refresh token');
  const app = await getCca();
  const result = await app.acquireTokenByRefreshToken({
    refreshToken,
    scopes,
  });
  if (!result?.accessToken) throw new Error('Failed to acquire token with refresh token');
  return result.accessToken;
}

async function getMicrosoftApiDelegatedToken({
  userAccessToken,
  userIdToken,
  refreshToken,
  scopes,
  serviceName,
}: DelegatedTokenArguments & { scopes: string[]; serviceName: string }): Promise<string> {
  const app = await getCca();
  const errors: string[] = [];

  // Check if tokens are expired before attempting OBO
  const accessTokenExpired = isTokenExpired(userAccessToken);
  const idTokenExpired = isTokenExpired(userIdToken);

  // Helper: try refresh token and surface the actual error if it fails
  async function tryRefreshToken(reason: string): Promise<string | null> {
    if (!refreshToken) return null;
    try {
      const res = await app.acquireTokenByRefreshToken({ refreshToken, scopes });
      if (res?.accessToken) {
        return res.accessToken;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Refresh token (after ${reason}): ${msg}`);
    }
    return null;
  }

  // 1) Try OBO with access token (only if not expired)
  if (userAccessToken && !accessTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userAccessToken, scopes });
      if (res?.accessToken) {
        return res.accessToken;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Access token OBO: ${msg}`);
      // AADSTS50013: signature validation failed — skip remaining OBO and fall through to refresh token
    if (isConsentOrGrantError(msg)) {
        const t = await tryRefreshToken('signature validation');
        if (t) return t;
      throw new DelegatedAuthRequiredError('consent_required', msg, scopes);
      }
    }
  } else if (accessTokenExpired && debugTokens) {
    errors.push('Access token OBO: token expired');
  }

  // 2) Try OBO with id token (only if not expired)
  if (userIdToken && !idTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userIdToken, scopes });
      if (res?.accessToken) {
        return res.accessToken;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`ID token OBO: ${msg}`);
      if (isConsentOrGrantError(msg)) {
        const t = await tryRefreshToken('id-token signature validation');
        if (t) return t;
        throw new DelegatedAuthRequiredError('consent_required', msg, scopes);
      }
    }
  }

  // 3) Refresh token fallback
  const t = await tryRefreshToken('OBO exhausted');
  if (t) return t;

  throw new DelegatedAuthRequiredError('obo_failed', `${serviceName} delegated token acquisition failed`, scopes);
}

export async function getFabricDelegatedToken({ userAccessToken, userIdToken, refreshToken }: DelegatedTokenArguments): Promise<string> {
  return getMicrosoftApiDelegatedToken({
    userAccessToken,
    userIdToken,
    refreshToken,
    scopes: ['https://api.fabric.microsoft.com/.default'],
    serviceName: 'Fabric',
  });
}

export async function getPowerBiDelegatedToken({ userAccessToken, userIdToken, refreshToken }: DelegatedTokenArguments): Promise<string> {
  return getMicrosoftApiDelegatedToken({
    userAccessToken,
    userIdToken,
    refreshToken,
    scopes: ['https://analysis.windows.net/powerbi/api/.default'],
    serviceName: 'Power BI',
  });
}

export async function getDataverseDelegatedToken({ userAccessToken, userIdToken, refreshToken, instanceUrl }: DelegatedTokenArguments & { instanceUrl?: string | null }): Promise<string> {
  // Dataverse API requires delegated permissions with instance-specific scope
  // Reference: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/authenticate-web-api
  // Each Dataverse instance has its own audience (e.g., https://org5e15fdde.api.crm.dynamics.com)
  // We must scope the token to the specific instance URL using .default
  if (!instanceUrl) throw new Error('instanceUrl is required for Dataverse delegated token');
  
  // Check if we have ANY tokens at all
  if (!userAccessToken && !userIdToken && !refreshToken) {
    throw new Error('No tokens available for Dataverse authentication. Please sign out and sign back in.');
  }
  let cleanedUrl = String(instanceUrl).replace(/\/+$/, ''); // Remove trailing slashes
  if (!/^https:\/\//i.test(cleanedUrl)) throw new Error('Invalid instanceUrl (must start with https://)');
  
  // Normalize URL: Some APIs return .crm.dynamics.com while Web API uses .api.crm.dynamics.com
  // The token scope should match the actual instance URL format
  if (!cleanedUrl.includes('.api.') && cleanedUrl.includes('.crm.dynamics.com')) {
    cleanedUrl = cleanedUrl.replace('.crm.dynamics.com', '.api.crm.dynamics.com');
  }
  
  const scopes = [`${cleanedUrl}/.default`];
  const app = await getCca();
  const errors = [];
  
  // Check if tokens are expired before attempting OBO
  const accessTokenExpired = isTokenExpired(userAccessToken);
  const idTokenExpired = isTokenExpired(userIdToken);
  
  if (accessTokenExpired && idTokenExpired && debugTokens) {
  }
  
  // 1) Try OBO with access token (only if not expired)
  if (userAccessToken && !accessTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userAccessToken, scopes });
      if (res?.accessToken) {
        return res.accessToken;
      }
    } catch (err) {
      // Only log signature validation errors at debug level since we handle them with refresh token
      const isSignatureError = errorMessage(err)?.includes('AADSTS50013') || errorMessage(err)?.includes('signature validation');
      if (isSignatureError) {
      } else {
        console.error('[Dataverse Token] OBO with access token failed:', errorMessage(err));
      }
      errors.push(`Access token OBO: ${errorMessage(err)}`);
      
      // If signature validation fails (AADSTS50013), skip remaining OBO attempts and use refresh token
      if (errorMessage(err)?.includes('AADSTS50013') || errorMessage(err)?.includes('signature validation')) {
        if (refreshToken) {
          try {
            const res = await app.acquireTokenByRefreshToken({ refreshToken, scopes });
            if (res?.accessToken) {
              return res.accessToken;
            }
          } catch (refreshErr) {
            console.error('[Dataverse Token] Refresh token failed after signature error:', errorMessage(refreshErr));
            errors.push(`Refresh token (after signature error): ${errorMessage(refreshErr)}`);
            // Skip remaining OBO attempts since signature validation will fail for all assertions
            if (isConsentError(errorMessage(refreshErr))) {
              throw consentRequiredError('Dataverse', DATAVERSE_APP_ID, errors, scopes, DATAVERSE_CONSENT_PERMISSIONS);
            }
            throw new Error(`Signature validation error and refresh token failed. Errors: ${errors.join('; ')}`);
          }
        }
        // If no refresh token available, throw immediately
        throw new Error(`Signature validation error and no refresh token available. Errors: ${errors.join('; ')}`);
      }
    }
  } else if (userAccessToken && accessTokenExpired && debugTokens) {
    errors.push('Access token OBO: Token expired');
  }
  
  // 2) Try OBO with id token (only if not expired)
  if (userIdToken && !idTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userIdToken, scopes });
      if (res?.accessToken) {
        return res.accessToken;
      }
    } catch (err) {
      console.error('[Dataverse Token] OBO with id token failed:', errorMessage(err));
      errors.push(`ID token OBO: ${errorMessage(err)}`);
    }
  } else if (userIdToken && idTokenExpired && debugTokens) {
    errors.push('ID token OBO: Token expired');
  }
  
  // 3) Try refresh token exchange
  if (refreshToken) {
    try {
      const token = await acquireTokenByRefreshToken(refreshToken, scopes);
      return token;
    } catch (err) {
      console.error('[Dataverse Token] Refresh token exchange failed:', errorMessage(err));
      errors.push(`Refresh token: ${errorMessage(err)}`);
      if (isConsentError(errorMessage(err))) {
        throw consentRequiredError('Dataverse', DATAVERSE_APP_ID, errors, scopes, DATAVERSE_CONSENT_PERMISSIONS);
      }
    }
  }
  
  // A consent gap can surface on an earlier attempt (for example the OBO call) even
  // when no refresh token was available to repeat it, so check every collected error.
  if (errors.some((message) => isConsentError(message))) {
    throw consentRequiredError('Dataverse', DATAVERSE_APP_ID, errors, scopes, DATAVERSE_CONSENT_PERMISSIONS);
  }

  console.error('[Dataverse Token] All token acquisition methods failed');
  console.error('[Dataverse Token] Token availability:', {
    hasAccessToken: !!userAccessToken,
    hasIdToken: !!userIdToken,
    hasRefreshToken: !!refreshToken,
    accessTokenExpired,
    idTokenExpired
  });
  console.error('[Dataverse Token] Errors:', errors);
  
  throw new Error(`Unable to acquire Dataverse delegated token. ${errors.length > 0 ? 'Errors: ' + errors.join('; ') : 'All tokens expired or unavailable. Please sign out and sign back in.'}`);
}

export async function getPowerPlatformDelegatedToken({ userAccessToken, userIdToken, refreshToken }: DelegatedTokenArguments) {
  // Power Platform API uses delegated permissions only (per Microsoft docs)
  // Reference: https://learn.microsoft.com/en-us/power-platform/admin/programmability-authentication-v2
  // API GUID: 8578e004-a5c6-46e7-913e-12f58912df43
  // For OBO, use resource .default scopes here. Do not add these to the initial sign-in scope.
  const scopes = ['https://api.powerplatform.com/.default'];
  const app = await getCca();
  
  const errors = [];
  
  // Check if we have ANY tokens at all
  if (!userAccessToken && !userIdToken && !refreshToken) {
    throw new Error('No tokens available for Power Platform authentication. Please sign out and sign back in.');
  }
  
  // Check if tokens are expired before attempting OBO (prevents signature validation errors)
  const accessTokenExpired = isTokenExpired(userAccessToken);
  const idTokenExpired = isTokenExpired(userIdToken);
  
  // 1) Try OBO with access token (only if not expired)
  if (userAccessToken && !accessTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userAccessToken, scopes });
      if (res?.accessToken) {
        return res.accessToken;
      }
    } catch (err) {
      // Only log signature validation errors at debug level since we handle them with refresh token
      const isSignatureError = errorMessage(err)?.includes('AADSTS50013') || errorMessage(err)?.includes('signature validation');
      if (isSignatureError) {
      } else {
        console.error('[PP Token] Access token OBO failed:', errorMessage(err));
      }
      if (debugTokens) {
        console.error('[PP Token] Error code:', authErrorCode(err));
        console.error('[PP Token] Error details:', authErrorDetail(err) || errorMessage(err));
      }
      errors.push(`Access token OBO: ${errorMessage(err)}`);
      
      // If signature validation fails (AADSTS50013), skip remaining OBO attempts and use refresh token
      if (errorMessage(err)?.includes('AADSTS50013') || errorMessage(err)?.includes('signature validation')) {
        if (refreshToken) {
          try {
            const res = await app.acquireTokenByRefreshToken({ refreshToken, scopes });
            if (res?.accessToken) {
              return res.accessToken;
            }
          } catch (refreshErr) {
            console.error('[PP Token] Refresh token failed after signature error:', errorMessage(refreshErr));
            errors.push(`Refresh token (after signature error): ${errorMessage(refreshErr)}`);
            // Skip remaining OBO attempts since signature validation will fail for all assertions
            if (isConsentError(errorMessage(refreshErr))) {
              throw consentRequiredError('Power Platform', POWER_PLATFORM_API_APP_ID, errors, scopes);
            }
            throw new Error(`Signature validation error and refresh token failed. Errors: ${errors.join('; ')}`);
          }
        }
        // If no refresh token available, throw immediately
        throw new Error(`Signature validation error and no refresh token available. Errors: ${errors.join('; ')}`);
      }
    }
  } else if (userAccessToken && accessTokenExpired) {
    errors.push('Access token OBO: Token expired');
  }
  
  // 2) Try OBO with id token (only if not expired)
  if (userIdToken && !idTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userIdToken, scopes });
      if (res?.accessToken) {
        return res.accessToken;
      }
    } catch (err) {
      console.error('[PP Token] ID token OBO failed:', errorMessage(err));
      if (debugTokens) {
        console.error('[PP Token] Error code:', authErrorCode(err));
        console.error('[PP Token] Error details:', authErrorDetail(err) || errorMessage(err));
      }
      errors.push(`ID token OBO: ${errorMessage(err)}`);
    }
  } else if (userIdToken && idTokenExpired) {
    errors.push('ID token OBO: Token expired');
  }
  
  // 3) Try refresh token exchange
  if (refreshToken) {
    try {
      const token = await acquireTokenByRefreshToken(refreshToken, scopes);
      return token;
    } catch (err) {
      console.error('[PP Token] Refresh token exchange failed:', errorMessage(err));
      if (debugTokens) {
        console.error('[PP Token] Error code:', authErrorCode(err));
        console.error('[PP Token] Error details:', authErrorDetail(err) || errorMessage(err));
      }
      errors.push(`Refresh token: ${errorMessage(err)}`);
      if (isConsentError(errorMessage(err))) {
        throw consentRequiredError('Power Platform', POWER_PLATFORM_API_APP_ID, errors, scopes);
      }
    }
  }
  
  // All methods failed - provide detailed error message
  console.error('[PP Token] All token acquisition methods failed');
  console.error('[PP Token] Token availability:', {
    hasAccessToken: !!userAccessToken,
    hasIdToken: !!userIdToken,
    hasRefreshToken: !!refreshToken,
    accessTokenExpired,
    idTokenExpired
  });
  console.error('[PP Token] Errors:', errors);
  
  throw new Error(`Unable to get Power Platform delegated token. ${errors.length > 0 ? 'Errors: ' + errors.join('; ') : 'All tokens expired or unavailable. Please sign out and sign back in.'}`);
}

export async function getPowerAppsServiceDelegatedToken({ userAccessToken, userIdToken, refreshToken }: DelegatedTokenArguments) {
  // Power Apps REST Management API (api.powerapps.com) uses service.powerapps.com as the resource.
  // This is distinct from api.powerplatform.com – using the wrong token yields 403 UnrecognizedScope.
  // Reference: https://learn.microsoft.com/en-us/connectors/custom-connectors/basicLogging#prerequisites
  const scopes = ['https://service.powerapps.com/.default'];
  const app = await getCca();

  if (!userAccessToken && !userIdToken && !refreshToken) {
    throw new Error('No tokens available for Power Apps API authentication. Please sign out and sign back in.');
  }

  const errors = [];
  const accessTokenExpired = isTokenExpired(userAccessToken);
  const idTokenExpired = isTokenExpired(userIdToken);

  // 1) OBO with access token
  if (userAccessToken && !accessTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userAccessToken, scopes });
      if (res?.accessToken) return res.accessToken;
    } catch (err) {
      errors.push(`Access token OBO: ${errorMessage(err)}`);
      if (errorMessage(err)?.includes('AADSTS50013') || errorMessage(err)?.includes('signature validation')) {
        if (refreshToken) {
          try {
            const res = await app.acquireTokenByRefreshToken({ refreshToken, scopes });
            if (res?.accessToken) return res.accessToken;
          } catch (refreshErr) {
            errors.push(`Refresh token (after signature error): ${errorMessage(refreshErr)}`);
            if (isConsentError(errorMessage(refreshErr))) {
              throw consentRequiredError('PowerApps Service', POWERAPPS_SERVICE_APP_ID, errors, scopes);
            }
            throw new Error(`Signature error and refresh failed. Errors: ${errors.join('; ')}`);
          }
        }
        throw new Error(`Signature error and no refresh token. Errors: ${errors.join('; ')}`);
      }
    }
  } else if (userAccessToken && accessTokenExpired) {
    errors.push('Access token OBO: Token expired');
  }

  // 2) OBO with id token
  if (userIdToken && !idTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userIdToken, scopes });
      if (res?.accessToken) return res.accessToken;
    } catch (err) {
      errors.push(`ID token OBO: ${errorMessage(err)}`);
    }
  } else if (userIdToken && idTokenExpired) {
    errors.push('ID token OBO: Token expired');
  }

  // 3) Refresh token
  if (refreshToken) {
    try {
      return await acquireTokenByRefreshToken(refreshToken, scopes);
    } catch (err) {
      errors.push(`Refresh token: ${errorMessage(err)}`);
      if (isConsentError(errorMessage(err))) {
        throw consentRequiredError('PowerApps Service', POWERAPPS_SERVICE_APP_ID, errors, scopes);
      }
    }
  }

  throw new Error(`Unable to get PowerApps Service token. ${errors.length > 0 ? 'Errors: ' + errors.join('; ') : 'All tokens expired or unavailable. Please sign out and sign back in.'}`);
}

export async function getPowerAutomateDelegatedToken({ userAccessToken, userIdToken, refreshToken }: DelegatedTokenArguments) {
  // Power Automate (Flow) API uses a different resource endpoint
  // Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/powerautomate/flow-runs/list-flow-run
  // Requires audience: https://service.flow.microsoft.com/ (the audience must match exactly, trailing slash included)
  // Required claims for HTTP trigger authentication: aud, iss, tid, oid
  // Reference: https://learn.microsoft.com/en-us/power-automate/oauth-authentication#choose-the-claims-for-your-http-request
  
  // The registered identifier URI already ends in a slash, so `<identifier>/.default`
  // is intentionally a double slash. It is not the cause of consent errors.
  const scopes = ['https://service.flow.microsoft.com//.default'];
  const app = await getCca();
  const errors = [];
  
  // Check if tokens are expired before attempting OBO
  const accessTokenExpired = isTokenExpired(userAccessToken);
  const idTokenExpired = isTokenExpired(userIdToken);
  
  // 1) Try OBO with access token (only if not expired)
  if (userAccessToken && !accessTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ 
        oboAssertion: userAccessToken, 
        scopes 
      });
      if (res?.accessToken) return res.accessToken;
    } catch (err) {
      // Only log signature validation errors at debug level since we handle them with refresh token
      const isSignatureError = errorMessage(err)?.includes('AADSTS50013') || errorMessage(err)?.includes('signature validation');
      if (!isSignatureError) {
        console.error('[Power Automate Token] OBO with access token failed:', errorMessage(err));
      }
      errors.push(`Access token OBO: ${errorMessage(err)}`);
      
      // If signature validation fails (AADSTS50013), skip remaining OBO attempts and use refresh token
      if (errorMessage(err)?.includes('AADSTS50013') || errorMessage(err)?.includes('signature validation')) {
        if (refreshToken) {
          try {
            const res = await app.acquireTokenByRefreshToken({ refreshToken, scopes });
            if (res?.accessToken) {
              return res.accessToken;
            }
          } catch (refreshErr) {
            console.error('[Power Automate Token] Refresh token failed after signature error:', errorMessage(refreshErr));
            errors.push(`Refresh token (after signature error): ${errorMessage(refreshErr)}`);
            if (isConsentError(errorMessage(refreshErr))) {
              throw consentRequiredError('Microsoft Flow Service', POWER_AUTOMATE_APP_ID, errors, scopes, POWER_AUTOMATE_CONSENT_PERMISSIONS);
            }
            throw new Error(`Signature validation error and refresh token failed: ${errorMessage(refreshErr)}`);
          }
        }
        throw new Error('Signature validation error and no refresh token available');
      }
    }
  }
  // 2) Try OBO with id token (only if not expired)
  if (userIdToken && !idTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ 
        oboAssertion: userIdToken, 
        scopes 
      });
      if (res?.accessToken) return res.accessToken;
    } catch (err) {
      console.error('[Power Automate Token] OBO with id token failed:', errorMessage(err));
      errors.push(`ID token OBO: ${errorMessage(err)}`);
    }
  }
  // 3) Try refresh token exchange
  if (refreshToken) {
    try {
      const result = await app.acquireTokenByRefreshToken({
        refreshToken,
        scopes
      });
      if (result?.accessToken) return result.accessToken;
    } catch (err) {
      console.error('[Power Automate Token] Refresh token exchange failed:', errorMessage(err));
      errors.push(`Refresh token: ${errorMessage(err)}`);
      if (isConsentError(errorMessage(err))) {
        throw consentRequiredError('Microsoft Flow Service', POWER_AUTOMATE_APP_ID, errors, scopes, POWER_AUTOMATE_CONSENT_PERMISSIONS);
      }
    }
  }
  throw new Error('Unable to get Power Automate delegated token');
}

export async function getBAPDelegatedToken({ userAccessToken, userIdToken, refreshToken }: DelegatedTokenArguments) {
  // Microsoft-owned Power Platform clients call the legacy BAP host with a
  // PowerApps Service delegated token. The user still needs a Power Platform,
  // Dynamics 365, or Global Administrator role for tenant-level BAP operations.
  // See docs/power-platform-bap-api-setup.md.
  const scopes = ['https://service.powerapps.com/.default'];
  const app = await getCca();
  
  // Check if we have ANY tokens at all
  if (!userAccessToken && !userIdToken && !refreshToken) {
    throw new Error('No tokens available for BAP API authentication. Please sign out and sign back in.');
  }
  
  const errors = [];
  
  // Check if tokens are expired before attempting OBO
  const accessTokenExpired = isTokenExpired(userAccessToken);
  const idTokenExpired = isTokenExpired(userIdToken);
  
  // 1) Try OBO with access token (only if not expired)
  if (userAccessToken && !accessTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userAccessToken, scopes });
      if (res?.accessToken) {
        return res.accessToken;
      }
    } catch (err) {
      // Only log signature validation errors at debug level since we handle them with refresh token
      const isSignatureError = errorMessage(err)?.includes('AADSTS50013') || errorMessage(err)?.includes('signature validation');
      if (isSignatureError) {
      } else {
        console.error('[BAP Token] OBO with access token failed:', errorMessage(err));
      }
      if (authErrorCode(err)) console.error('[BAP Token] Error code:', authErrorCode(err));
      errors.push(`Access token OBO: ${errorMessage(err)}`);
    }
  } else if (userAccessToken && accessTokenExpired) {
    errors.push('Access token OBO: Token expired');
  }
  
  // 2) Try OBO with id token (only if not expired)
  if (userIdToken && !idTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userIdToken, scopes });
      if (res?.accessToken) {
        return res.accessToken;
      }
    } catch (err) {
      console.error('[BAP Token] OBO with id token failed:', errorMessage(err));
      if (authErrorCode(err)) console.error('[BAP Token] Error code:', authErrorCode(err));
      errors.push(`ID token OBO: ${errorMessage(err)}`);
    }
  } else if (userIdToken && idTokenExpired) {
    errors.push('ID token OBO: Token expired');
  }
  
  // 3) Try refresh token exchange
  if (refreshToken) {
    try {
      const token = await acquireTokenByRefreshToken(refreshToken, scopes);
      return token;
    } catch (err) {
      console.error('[BAP Token] Refresh token exchange failed:', errorMessage(err));
      if (authErrorCode(err)) console.error('[BAP Token] Error code:', authErrorCode(err));
      errors.push(`Refresh token: ${errorMessage(err)}`);
      if (isConsentError(errorMessage(err))) {
        throw consentRequiredError('PowerApps Service', POWERAPPS_SERVICE_APP_ID, errors, scopes);
      }
    }
  }
  
  console.error('[BAP Token] All token acquisition methods failed');
  console.error('[BAP Token] Token availability:', {
    hasAccessToken: !!userAccessToken,
    hasIdToken: !!userIdToken,
    hasRefreshToken: !!refreshToken
  });
  console.error('[BAP Token] Errors:', errors);
  console.error('[BAP Token] Required: PowerApps Service delegated permission');
  console.error('[BAP Token] Scope: https://service.powerapps.com/.default');
  console.error('[BAP Token] Application ID: 475226c6-020e-4fb2-8a90-7a972cbfc1d4');
  console.error('[BAP Token] Consent URL: Azure Portal > App registrations > API permissions > Grant admin consent');
  
  throw new Error(`Unable to get BAP delegated token. ${errors.length > 0 ? 'Required scope: https://service.powerapps.com/.default - Errors: ' + errors.join('; ') : 'All tokens expired or unavailable. Please sign out and sign back in.'}`);
}

export async function getGraphDelegatedToken({ userAccessToken, userIdToken, refreshToken }: DelegatedTokenArguments) {
  // Microsoft Graph API with delegated permissions
  // Reference: https://learn.microsoft.com/en-us/graph/auth-v2-user
  const scopes = ['https://graph.microsoft.com/.default'];
  const app = await getCca();
  
  // Check if tokens are expired before attempting OBO
  const accessTokenExpired = isTokenExpired(userAccessToken);
  const idTokenExpired = isTokenExpired(userIdToken);
  
  // 1) Try OBO with access token (only if not expired)
  if (userAccessToken && !accessTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userAccessToken, scopes });
      if (res?.accessToken) return res.accessToken;
    } catch {}
  }
  
  // 2) Try OBO with id token (only if not expired)
  if (userIdToken && !idTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userIdToken, scopes });
      if (res?.accessToken) return res.accessToken;
    } catch {}
  }
  
  // 3) Try refresh token exchange
  if (refreshToken) {
    try {
      return await acquireTokenByRefreshToken(refreshToken, scopes);
    } catch {}
  }
  
  // 4) Fallback to original userAccessToken (only if not expired and no refresh available)
  if (userAccessToken && !accessTokenExpired && !refreshToken) return userAccessToken;
  if (userIdToken && !idTokenExpired && !refreshToken) return userIdToken;
  
  throw new Error('Unable to get Graph delegated token');
}

export async function getPvaDelegatedToken({ userAccessToken, userIdToken, refreshToken }: DelegatedTokenArguments) {
  // Power Virtual Agents (botmanagement) API requires tokens with audience = PVA app ID.
  // Even though the endpoint is at *.api.powerplatform.com, the API is registered under
  // the PVA app (96ff4394-9197-43aa-b393-6a41652e21f8), NOT under api.powerplatform.com.
  // Using https://api.powerplatform.com/.default yields AADSTS500131 ("audience mismatch").
  // Reference: Power Virtual Agents app ID 96ff4394-9197-43aa-b393-6a41652e21f8
  const scopes = ['96ff4394-9197-43aa-b393-6a41652e21f8/.default'];
  const app = await getCca();

  if (!userAccessToken && !userIdToken && !refreshToken) {
    throw new Error('No tokens available for PVA authentication. Please sign out and sign back in.');
  }

  const errors = [];
  const accessTokenExpired = isTokenExpired(userAccessToken);
  const idTokenExpired = isTokenExpired(userIdToken);

  // 1) OBO with access token
  if (userAccessToken && !accessTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userAccessToken, scopes });
      if (res?.accessToken) return res.accessToken;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Access token OBO: ${msg}`);
      if (msg.includes('AADSTS50013') || msg.includes('signature validation')) {
        if (refreshToken) {
          try {
            const res = await app.acquireTokenByRefreshToken({ refreshToken, scopes });
            if (res?.accessToken) return res.accessToken;
          } catch (refreshErr) {
            const rMsg = refreshErr instanceof Error ? refreshErr.message : String(refreshErr);
            errors.push(`Refresh token (after signature error): ${rMsg}`);
            if (isConsentError(rMsg)) {
              throw consentRequiredError('Power Virtual Agents', PVA_APP_ID, errors, scopes);
            }
            throw new Error(`PVA token: signature validation error and refresh failed. Errors: ${errors.join('; ')}`);
          }
        }
        throw new Error(`PVA token: signature validation error and no refresh token. Please sign out and sign back in. Errors: ${errors.join('; ')}`);
      }
      console.error('[PVA Token] Access token OBO failed:', msg);
    }
  } else if (userAccessToken && accessTokenExpired) {
    errors.push('Access token OBO: Token expired');
  }

  // 2) OBO with id token
  if (userIdToken && !idTokenExpired) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userIdToken, scopes });
      if (res?.accessToken) return res.accessToken;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`ID token OBO: ${msg}`);
      console.error('[PVA Token] ID token OBO failed:', msg);
    }
  } else if (userIdToken && idTokenExpired) {
    errors.push('ID token OBO: Token expired');
  }

  // 3) Refresh token
  if (refreshToken) {
    try {
      return await acquireTokenByRefreshToken(refreshToken, scopes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Refresh token: ${msg}`);
      console.error('[PVA Token] Refresh token exchange failed:', msg);
      if (isConsentError(msg)) {
        throw consentRequiredError('Power Virtual Agents', PVA_APP_ID, errors, scopes);
      }
    }
  }

  throw new Error(`Unable to get PVA delegated token. ${errors.length > 0 ? 'Errors: ' + errors.join('; ') : 'All tokens expired or unavailable. Please sign out and sign back in.'}`);
}
