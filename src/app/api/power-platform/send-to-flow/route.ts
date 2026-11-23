import type { NextRequest } from 'next/server'
import { getPowerAutomateDelegatedToken } from '@/lib/ppToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getServerTokens } from '@/lib/getServerToken'
import { assertExternalUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { SendToFlowBodySchema } from '@/lib/schemas/power-platform-writes'

export const dynamic = 'force-dynamic';

// SSRF allow-list. A delegated Power Automate token is attached on the no-SAS
// branch, so an unrestricted fetch would let a malicious flowUrl exfiltrate the
// token to attacker infrastructure or pivot to internal endpoints (App Service
// IMDS, VNet resources, loopback). Restrict outbound calls to the documented
// Power Automate / Logic Apps hostnames per cloud.
const FLOW_ALLOWED_HOST_SUFFIXES = [
  // Public cloud
  '.logic.azure.com',
  '.flow.microsoft.com',
  '.powerautomate.com',
  // US Government
  '.logic.azure.us',
  '.flow.microsoft.us',
  '.service.flow.microsoft.us',
  // China (21Vianet)
  '.logic.chinacloudapi.cn',
  '.service.powerautomate.cn',
  // Air-gapped
  '.service.flow.appsplatform.us',
];

/**
 * Claims inspected on a delegated Power Automate token. Every field is
 * optional: the token is decoded without verification purely so the route can
 * report a useful error when a flow trigger rejects it, so nothing here may be
 * assumed present.
 */
interface FlowTokenClaims {
  aud?: string
  iss?: string
  tid?: string
  oid?: string
  sub?: string
  appid?: string
  exp?: number
  nbf?: number
  [claim: string]: unknown
}

/**
 * Decode JWT token without verification (for claim inspection)
 * Returns the decoded payload or null if invalid
 */
function decodeJwt(token: string): FlowTokenClaims | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = Buffer.from(parts[1], 'base64url').toString('utf-8');
    return JSON.parse(payload);
  } catch (err) {
    console.error('[Token Decode] Error:', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Validate that token contains required claims for Power Automate HTTP trigger
 * Required claims: aud, iss, tid
 * Reference: https://learn.microsoft.com/en-us/power-automate/oauth-authentication#choose-the-claims-for-your-http-request
 */
function validateFlowTokenClaims(token: string) {
  const claims = decodeJwt(token);
  if (!claims) {
    return { valid: false, error: 'Token cannot be decoded' };
  }

  const requiredClaims = ['aud', 'iss', 'tid'];
  const missingClaims = requiredClaims.filter(claim => !claims[claim]);
  
  if (missingClaims.length > 0) {
    return { 
      valid: false, 
      error: `Token missing required claims: ${missingClaims.join(', ')}`,
      claims
    };
  }

  // Validate audience for Power Automate
  // Public cloud should be: https://service.flow.microsoft.com/ or https://service.flow.microsoft.com
  // Reference: https://learn.microsoft.com/en-us/power-automate/oauth-authentication#audience-values
  const validAudiences = [
    'https://service.flow.microsoft.com/',
    'https://service.flow.microsoft.com',
    'https://gov.service.flow.microsoft.us/',
    'https://high.service.flow.microsoft.us/',
    'https://service.powerautomate.cn/',
    'https://service.flow.appsplatform.us/'
  ];
  
  const isValidAudience = validAudiences.some(validAud =>
    claims.aud === validAud || (claims.aud?.startsWith(validAud) ?? false)
  );
  
  if (!isValidAudience) {
    return {
      valid: false,
      error: `Token audience (${claims.aud}) is not valid for Power Automate. Expected one of: ${validAudiences.join(', ')}`,
      claims
    };
  }

  return { 
    valid: true, 
    claims,
    summary: {
      aud: claims.aud,
      iss: claims.iss,
      tid: claims.tid,
      oid: claims.oid,
      sub: claims.sub
    }
  };
}

/**
 * POST /api/power-platform/send-to-flow
 * 
 * Proxy endpoint to send solution data to a Power Automate flow with proper authentication
 * 
 * Request body:
 * {
 *   flowUrl: string (Power Automate HTTP trigger URL),
 *   payload: object (data to send to the flow)
 * }
 */
export async function POST(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Triggering a flow runs arbitrary tenant automation under the caller's
  // delegated token, so this is a write even though nothing here is stored.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const auditBase = {
    request: req,
    session,
    operation: 'power-platform.flow.trigger',
    service: 'power-platform' as const,
    targetType: 'flow',
  }
  let auditDetails: Record<string, unknown> = {}

  try {
    const parsedBody = SendToFlowBodySchema.safeParse(await req.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    const { flowUrl, payload } = parsedBody.data

    // Validate flowUrl is a proper URL AND passes the SSRF allow-list.
    // assertExternalUrl blocks private/loopback/link-local/IMDS addresses and
    // enforces the Power Automate hostname allow-list defined above.
    let urlObj;
    try {
      urlObj = assertExternalUrl(flowUrl, {
        allowedHostSuffixes: FLOW_ALLOWED_HOST_SUFFIXES,
        allowedProtocols: ['https:'],
      });
    } catch (urlError) {
      console.error('[Send to Flow] URL rejected:', urlError);
      return toClientError(urlError, {
        fallback: 'Invalid flow URL',
        status: 400,
        extra: {
          message: 'The provided flow URL is not a valid Power Automate or Logic Apps trigger URL. ' +
            'Only https URLs hosted on Microsoft-managed Power Automate / Logic Apps domains are accepted.',
        },
        logPrefix: 'Send to Flow',
      });
    }

    // Check if the flow URL already contains authentication (SAS token in query string)
    // Power Automate URLs with "Anyone" authentication include sig, se, sv, sp parameters
    const hasSasAuth = urlObj.searchParams.has('sig') || 
                       urlObj.searchParams.has('sp') || 
                       urlObj.searchParams.has('sv') ||
                       urlObj.searchParams.has('se');

    logger.debug('[Send to Flow] URL has SAS auth:', hasSasAuth);
    logger.debug('[Send to Flow] Query params:', Array.from(urlObj.searchParams.keys()));

    // Record the host and which auth path was taken, never the URL itself —
    // a Power Automate trigger URL carries its SAS signature in the query
    // string, so logging it would put a working credential in the audit trail.
    // Payload is reduced to field names for the same reason.
    auditDetails = {
      flowHost: urlObj.hostname,
      hasSasAuth,
      payloadFields:
        payload && typeof payload === 'object' ? Object.keys(payload as Record<string, unknown>) : [],
    };

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken && !idToken && !refreshToken) {
      return Response.json(
        {
          error: 'Unauthorized - missing tokens',
          message: 'Please sign out and sign back in to refresh your session.'
        },
        { status: 401 }
      )
    }

    // Prepare headers
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    // Only add Bearer token if the URL doesn't have SAS authentication already
    // If it has SAS, don't add OAuth token (would cause "more than one auth" error)
    if (!hasSasAuth) {
      logger.debug('[Send to Flow] No SAS detected, attempting OAuth token...');
      try {
        // Get Power Automate-specific token (audience: https://service.flow.microsoft.com/)
        const flowToken = await getPowerAutomateDelegatedToken({
          userAccessToken: accessToken,
          userIdToken: idToken,
          refreshToken
        });
        
        // Validate token contains required claims (aud, iss, tid) for Power Automate HTTP triggers
        const validation = validateFlowTokenClaims(flowToken);
        if (!validation.valid) {
          console.error('[Send to Flow] Token validation failed:', validation.error);
          console.error('[Send to Flow] Token claims:', validation.claims);
          return Response.json({
            error: 'Token validation failed',
            message: validation.error,
            details: 'The token does not contain the required claims (aud, iss, tid) for Power Automate HTTP trigger authentication. Ensure your app registration has the correct permissions for Power Automate.'
          }, { status: 401 });
        }
        
        logger.debug('[Send to Flow] Token validation successful');

        // SECURITY: only the claims needed to debug an OAuth *policy* mismatch.
        // `tid`, `oid` and `sub` are directory identifiers for the signed-in
        // user and must not be written to the application log; the audit sinks
        // are where actor identity belongs.
        logger.debug('[Send to Flow] Token policy claims:', {
          aud: validation.claims?.aud,
          iss: validation.claims?.iss,
          appid: validation.claims?.appid,
          exp: validation.claims?.exp ? new Date(validation.claims.exp * 1000).toISOString() : undefined,
          nbf: validation.claims?.nbf ? new Date(validation.claims.nbf * 1000).toISOString() : undefined
        });
        
        headers['Authorization'] = `Bearer ${flowToken}`;
        logger.debug('[Send to Flow] OAuth token added to headers');
      } catch (tokenError) {
        console.error('[Send to Flow] Failed to get OAuth token:', tokenError);
        return toClientError(tokenError, {
          fallback: 'Cannot get authentication token',
          status: 400,
          extra: {
            message: 'Your flow URL requires SAS authentication (sig, sp parameters). Please use a flow URL configured with "Anyone" trigger setting.',
          },
          logPrefix: 'Send to Flow',
        });
      }
    } else {
      logger.debug('[Send to Flow] SAS auth detected in URL, skipping OAuth token');
    }

    // Send the request to the Power Automate flow as JSON
    // Note: Power Automate HTTP triggers expect JSON content type
    // File content must be sent as base64 string in the JSON payload
    // Use the validated URL object and refuse to follow redirects — a 3xx
    // response could otherwise bounce the delegated Bearer token out of the
    // Power Automate hostname allow-list to attacker infrastructure.
    const flowResponse = await fetch(urlObj.toString(), {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(payload),
      redirect: 'error',
    });

    const responseText = await flowResponse.text();
    let responseData;
    try {
      responseData = JSON.parse(responseText);
    } catch {
      responseData = { raw: responseText };
    }

    if (!flowResponse.ok) {
      console.error('Flow request failed:', flowResponse.status, responseData);

      // Power Automate signals rejection with a non-2xx body rather than a
      // thrown error, and this block has two exits, so the failure is recorded
      // once here to cover both.
      await logSensitiveActionFailure({
        ...auditBase,
        targetId: urlObj.hostname,
        error: new Error(`Flow trigger returned ${flowResponse.status}`),
        details: { ...auditDetails, upstreamStatus: flowResponse.status },
      });
      
      // Special handling for OAuth claim mismatch errors
      if (responseData?.error?.code === 'MisMatchingOAuthClaims') {
        return Response.json({
          error: 'OAuth claim validation failed',
          status: flowResponse.status,
          message: 'The Power Automate flow rejected the token because the claims do not match its access control policy.',
          troubleshooting: {
            issue: 'The flow\'s HTTP trigger has claim restrictions that don\'t match the provided token.',
            currentTokenClaims: {
              aud: 'https://service.flow.microsoft.com',
              iss: 'Issuer from Azure AD',
              tid: 'Your tenant ID',
              oid: 'Your user object ID',
              note: 'All required claims are present and valid'
            },
            solutions: [
              '1. RECOMMENDED: Set flow trigger to "Any user in my tenant"',
              '   - Open your flow in Power Automate',
              '   - Edit the HTTP trigger',
              '   - Under "Who can trigger the flow", select "Any user in my tenant"',
              '   - Save the flow',
              '   - This allows any authenticated user in your tenant to trigger the flow',
              '',
              '2. If using "Specific users in my tenant":',
              '   - Ensure your user is listed in the "Allowed users" field',
              '   - OR leave "Allowed users" blank to allow any user in the tenant',
              '',
              '3. Check authorization policies:',
              '   - In the flow trigger settings, check if custom authorization policies are configured',
              '   - Ensure the policy allows your tenant ID: ' + (responseData.tid || '[check token]'),
              '   - Ensure the policy allows your user object ID (oid claim)',
              '',
              '4. Verify issuer format:',
              '   - Azure AD issuer should be: https://sts.windows.net/{tenant-id}/',
              '   - Some policies expect: https://login.microsoftonline.com/{tenant-id}/v2.0'
            ]
          },
          details: responseData
        }, { status: flowResponse.status });
      }
      
      return Response.json({
        error: 'Flow request failed',
        status: flowResponse.status,
        details: responseData
      }, { status: flowResponse.status });
    }

    await logSensitiveActionSuccess({
      ...auditBase,
      targetId: urlObj.hostname,
      details: auditDetails,
    });

    return Response.json({
      success: true,
      status: flowResponse.status,
      data: responseData
    });

  } catch (e) {
    console.error('Send to flow error:', e);
    await logSensitiveActionFailure({ ...auditBase, error: e, details: auditDetails });
    return toClientError(e, { fallback: "Internal server error", status: 500 });
  }
}
