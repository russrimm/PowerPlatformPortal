import type { NextRequest } from 'next/server'
import { getServerTokens } from '@/lib/getServerToken';
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache5min } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'

const isDevelopment = process.env.NODE_ENV === 'development';
const enableApiLogging = process.env.ENABLE_API_LOGGING === 'true';

// For mock data in case API integration continues to fail
const MOCK_FLOWS_DATA = {
  value: [
    {
      name: 'Sample Flow 1',
      id: '12345678-1234-1234-1234-123456789012',
      type: 'Microsoft.Flow/flows',
      properties: {
        displayName: 'Process Email Attachments',
        state: 'Started',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          triggers: { 
            manual: { 
              type: 'Request',
              kind: 'Button',
              inputs: {
                schema: {
                  type: 'object',
                  properties: {
                    emailSubject: {
                      type: 'string'
                    },
                    emailBody: {
                      type: 'string'
                    },
                    attachmentCount: {
                      type: 'integer'
                    }
                  },
                  required: ['emailSubject']
                }
              },
              metadata: {
                operationMetadataId: 'Manual trigger - Process Email'
              }
            } 
          },
          actions: {
            'Initialize_variable_-_Counter': {
              type: 'InitializeVariable',
              inputs: {
                variables: [
                  {
                    name: 'Counter',
                    type: 'Integer',
                    value: 0
                  }
                ]
              },
              metadata: {
                operationMetadataId: 'Initialize variable - Counter'
              }
            },
            'Initialize_variable_-_EmailList': {
              type: 'InitializeVariable',
              inputs: {
                variables: [
                  {
                    name: 'EmailList',
                    type: 'Array',
                    value: []
                  }
                ]
              },
              metadata: {
                operationMetadataId: 'Initialize variable - EmailList'
              }
            },
            'Initialize_variable_-_IsEnabled': {
              type: 'InitializeVariable',
              inputs: {
                variables: [
                  {
                    name: 'IsEnabled',
                    type: 'Boolean',
                    value: true
                  }
                ]
              },
              metadata: {
                operationMetadataId: 'Initialize variable - IsEnabled'
              }
            },
            'Initialize_variable_-_EmptyString': {
              type: 'InitializeVariable',
              inputs: {
                variables: [
                  {
                    name: 'EmptyString',
                    type: 'String',
                    value: ''
                  }
                ]
              },
              metadata: {
                operationMetadataId: 'Initialize variable - EmptyString'
              }
            },
            'Initialize_variable_-_NullValue': {
              type: 'InitializeVariable',
              inputs: {
                variables: [
                  {
                    name: 'NullValue',
                    type: 'String',
                    value: null
                  }
                ]
              },
              metadata: {
                operationMetadataId: 'Initialize variable - NullValue'
              }
            }
          }
        },
        createdTime: '2023-01-15T10:30:00.000Z',
        lastModifiedTime: '2023-03-20T14:45:00.000Z',
      }
    },
    {
      name: 'Sample Flow 2',
      id: '87654321-4321-4321-4321-210987654321',
      type: 'Microsoft.Flow/flows',
      properties: {
        displayName: 'Weekly Report Generator',
        state: 'Started',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          triggers: { recurrence: { type: 'Recurrence' } },
        },
        createdTime: '2023-02-10T09:15:00.000Z',
        lastModifiedTime: '2023-04-05T11:20:00.000Z',
      }
    },
    {
      name: 'Sample Flow 3',
      id: '55555555-5555-5555-5555-555555555555',
      type: 'Microsoft.Flow/flows',
      properties: {
        displayName: 'Customer Feedback Analysis',
        state: 'Suspended',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          triggers: { when_a_file_is_created: { type: 'ApiConnection' } },
        },
        createdTime: '2023-03-05T16:40:00.000Z',
        lastModifiedTime: '2023-04-18T13:10:00.000Z',
      }
    }
  ]
};

export async function GET(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Log request details for debugging
    const cookies = request.headers.get('cookie');
    const host = request.headers.get('host');
    const protocol = request.headers.get('x-forwarded-proto') || 'http';
    const fullUrl = `${protocol}://${host}${request.url}`;
    
    if (enableApiLogging) {
      // console.log('[Flows API] Request details:', {
      //   hasCookies: !!cookies,
      //   cookieNames: cookies ? cookies.split(';').map(c => c.trim().split('=')[0]) : [],
      //   host,
      //   protocol,
      //   fullUrl: fullUrl.substring(0, 200),
      //   origin: request.headers.get('origin'),
      //   referer: request.headers.get('referer'),
      //   nodeEnv: process.env.NODE_ENV,
      //   siteName: process.env.WEBSITE_SITE_NAME
      // });
    }
    // if (enableApiLogging) {
    //   console.log('[Flows API] Session check:', { 
    //     hasSession: !!session, 
    //     hasUser: !!session?.user,
    //     hasAccessToken: !!session?.accessToken,
    //     hasIdToken: !!session?.idToken,
    //     hasRefreshToken: !!session?.refreshToken,
    //     nodeEnv: process.env.NODE_ENV,
    //     authUrl: process.env.AUTH_URL || process.env.NEXTAUTH_URL || 'not set',
    //     authSecretSet: !!process.env.AUTH_SECRET,
    //     nextAuthSecretSet: !!process.env.NEXTAUTH_SECRET
    //   });
    // }
    
    if (!session?.user) {
      return Response.json({ 
        error: 'Not authenticated', 
        requiresAuth: true,
        details: process.env.NODE_ENV === 'production' 
          ? 'Session not found in production. Ensure AUTH_SECRET and AUTH_URL are set in Azure App Service application settings, then redeploy.'
          : 'Session not found. Please log in.',
        troubleshooting: process.env.NODE_ENV === 'production' ? {
          authSecretSet: !!process.env.AUTH_SECRET,
          authSecretLength: process.env.AUTH_SECRET?.length || 0,
          authUrlSet: !!(process.env.AUTH_URL || process.env.NEXTAUTH_URL),
          authUrl: process.env.AUTH_URL || process.env.NEXTAUTH_URL,
          host: request.headers.get('host'),
          cookiesReceived: !!request.headers.get('cookie')
        } : undefined
      }, { status: 401 });
    }

    // Extract environment ID from query parameters
    const { searchParams } = new URL(request.url);
    const environmentId = searchParams.get('environmentId');
    const countOnly = searchParams.get('$count') === 'true' || searchParams.get('count') === 'true';

    // if (enableApiLogging) {
    //   console.log('[Flows API] Environment ID received:', environmentId, 'Count only:', countOnly);
    // }

    if (!environmentId) {
      return Response.json({ error: 'Environment ID is required' }, { status: 400 });
    }
    
    // Validate environment ID format
    // Support both "Default-GUID" for default environments and plain "GUID" for regular environments
    const guidWithPrefixRegex = /^(Default-)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
    const match = environmentId.match(guidWithPrefixRegex);

    if (!match) {
      if (enableApiLogging) {
        console.warn(`[Flows API] Invalid environment ID format: ${environmentId}`);
      }
      return Response.json({
        error: 'Invalid environment ID format',
        details: `Received: ${environmentId}. Expected a GUID or "Default-GUID" format.`
      }, { status: 400 });
    }

    // Keep the full environment ID including "Default-" prefix if present
    // console.log('[Flows API] Using environment ID:', environmentId);

    // Get delegated Power Platform API token using OBO (audience: https://api.powerplatform.com)
    // Per https://learn.microsoft.com/en-us/rest/api/power-platform/powerautomate/cloud-flows/list-cloud-flows
    // Uses the Power Platform API service principal (8578e004-a5c6-46e7-913e-12f58912df43)
    // which is what the api.powerplatform.com endpoint actually validates against.
    let token;
    try {
      const { accessToken: userAccessToken, idToken: userIdToken, refreshToken } = await getServerTokens();
      if (!userAccessToken) {
        return Response.json({ error: 'No access token available' }, { status: 401 });
      }
      
      token = await getPowerPlatformDelegatedToken({
        userAccessToken,
        userIdToken,
        refreshToken,
      });
      
      // console.log('[Flows API] Successfully acquired Power Platform token');
      
      // Log token details for debugging
      if (token) {
        const tokenParts = token.split('.');
        if (tokenParts.length === 3) {
          try {
            const payload = JSON.parse(Buffer.from(tokenParts[1], 'base64').toString());
            // console.log('[Flows API] Token payload:', {
            //   aud: payload.aud,
            //   scp: payload.scp,
            //   roles: payload.roles,
            //   appid: payload.appid,
            //   iss: payload.iss,
            //   exp: new Date(payload.exp * 1000).toISOString()
            // });
            
            // Check if token audience is correct
            if (!payload.aud || !payload.aud.includes('api.powerplatform.com')) {
              console.warn('[Flows API] WARNING: Token audience may be incorrect!');
              console.warn('[Flows API] Expected audience containing: api.powerplatform.com');
              console.warn('[Flows API] Actual audience:', payload.aud);
            }
          } catch (e) {
            console.error('[Flows API] Failed to parse token:', e instanceof Error ? e.message : String(e));
          }
        }
      }
    } catch (err) {
      console.error('[Flows API] Failed to get delegated token:', err);
      console.error('[Flows API] Error details:', err instanceof Error ? err.stack : undefined);
      return toClientError(err, { fallback: "Failed to acquire Power Platform token. You may need to sign out and sign in again to consent to Power Platform API access.", status: 401, extra: { requiresAuth: true } });
    }

    // Query flows using Power Platform API with delegated access
    // https://learn.microsoft.com/en-us/rest/api/power-platform/powerautomate/cloud-flows/list-cloud-flows
    // Requires: Power Platform API delegated access
    // OAuth resource: https://api.powerplatform.com/.default
    // When counting only, use $select to minimize payload by selecting only the name field
    let apiUrl = `https://api.powerplatform.com/powerautomate/environments/${environmentId}/cloudFlows?api-version=2024-10-01`;
    
    // Add $select parameter when only counting to minimize response payload
    if (countOnly) {
      apiUrl += '&$select=name';
    }
    
    const response = await fetch(apiUrl, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
    });
    
    const requestId = response.headers.get('x-ms-request-id') || response.headers.get('request-id');
    
    // Handle 204 No Content - no flows found
    if (response.status === 204) {
      return Response.json({ value: [] }, { status: 200 });
    }
    
    if (!response.ok) {
      const errorText = await response.text();
      
      // Try to parse error as JSON for better details
      let errorDetails = errorText;
      let errorJson = null;
      try {
        errorJson = JSON.parse(errorText);
        errorDetails = errorJson.error?.message || errorJson.message || errorText;
      } catch {
        // Not JSON, use raw text
      }
      
      // Check for disabled environment error (404 with XRM API error code)
      if (response.status === 404 && errorJson) {
        const errorCode = errorJson.error?.code;
        const extendedCode = errorJson.error?.extendedData?.code;
        const errorMessage = errorJson.error?.message || '';
        
        // Detect disabled environment by:
        // 1. XrmApiRequestFailed error code
        // 2. Extended data code 0x8004a104 (disabled organization)
        // 3. Message containing "currently disabled"
        const isDisabledEnvironment = 
          errorCode === 'XrmApiRequestFailed' &&
          (extendedCode === '0x8004a104' || errorMessage.includes('currently disabled'));
        
        if (isDisabledEnvironment) {
          // console.log('[Flows API] Detected disabled environment, returning friendly error');
          return Response.json({
            error: 'This environment is currently disabled',
            details: 'The environment cannot be accessed because it has been disabled. Flows and other Dataverse resources are unavailable while the environment is in a disabled state.',
            isDisabledEnvironment: true,
            action: 'enableEnvironment',
            helpText: 'To restore access to flows:\n\n' +
                     '1. Go to the environment\'s "Governance & Protection" section\n' +
                     '2. Look for "Environment State Controls"\n' +
                     '3. Click the "Enable Environment" button\n' +
                     '4. Wait for the environment to become active\n' +
                     '5. Refresh this page to view flows\n\n' +
                     'Note: Only administrators can enable environments. Contact your administrator if you don\'t have permission.'
          }, { status: 503 }); // Service Unavailable
        }
      }
      console.error('[Flows API] Upstream error:', response.status, errorDetails);

      // Handle 500 Internal Server Error - often means missing API permissions
      if (response.status === 500) {
        return Response.json({ 
          error: 'Power Automate API returned 500 Internal Server Error. This usually means the Azure AD app is missing required API permissions.',
          requiresAuth: true,
          helpText: `Required Azure AD API Permissions:\n\n1. Go to Azure Portal (https://portal.azure.com)\n2. Navigate to: Microsoft Entra ID → App Registrations\n3. Find your app (Client ID: ${process.env.AZURE_CLIENT_ID || 'your-client-id'})\n4. Click "API permissions" in left menu\n5. Click "+ Add a permission"\n6. Select "APIs my organization uses" tab\n7. Search for: "Power Platform API" (App ID: 8578e004-a5c6-46e7-913e-12f58912df43)\n8. Select "Power Platform API"\n9. Select "Delegated permissions"\n10. Check: PowerAutomate.Flows.Read (or PowerAutomate.Flows.Write for edit access)\n11. Click "Add permissions"\n12. Click "Grant admin consent for [your tenant]"\n13. Wait for green checkmark\n14. Sign out and sign in again to get new token\n\nAlso confirm the signed-in user has the Power Platform Administrator role, or Environment Admin / Maker rights on the target environment.`,
        }, { status: 500 });
      }
      
      // 401 → token is invalid/expired → user needs to re-authenticate
      if (response.status === 401) {
        return Response.json({
          error: 'Authentication expired. Please sign in again.',
          requiresAuth: true,
        }, { status: 401 });
      }

      // 403 → authenticated but not authorized for THIS environment.
      // Do NOT set requiresAuth (that would trigger a client-side sign-in redirect).
      // The user is signed in fine; they just don't have Power Platform Administrator,
      // Environment Admin, or Maker rights on this specific environment.
      if (response.status === 403) {
        return Response.json({
          error: 'You do not have access to Cloud Flows in this environment.',
          helpText: 'This is not a sign-in problem. To view flows in this environment, one of the following is required:\n  • Power Platform Administrator role (tenant-wide), or\n  • Environment Admin role on this environment, or\n  • Maker access with permission to view flows.\n\nAsk an admin of this environment to grant you the appropriate role, or switch to an environment where you have access.',
        }, { status: 403 });
      }
      
      return toClientError(new Error(`Failed to fetch flows: ${response.status}`), {
        fallback: 'Failed to fetch flows',
        status: response.status,
        logPrefix: 'Flows API',
      });
    }

    // Handle empty responses
    const responseText = await response.text();
    
    if (!responseText || responseText.trim().length === 0) {
      return Response.json({ value: [] }, { status: 200 });
    }

    let data;
    try {
      data = JSON.parse(responseText);
      
      // If count only was requested, return just the count
      if (countOnly) {
        const count = data?.value?.length || 0;
        return Response.json({ count }, { status: 200 });
      }
    } catch (parseError) {
      return toClientError(parseError, { fallback: "Invalid JSON response from Power Platform API", status: 500 });
    }
    
    return Response.json(data, { status: 200 });

  } catch (error) {
    console.error('[Flows API] Unexpected error:', error);
    return toClientError(error, { fallback: "Internal server error", status: 500 });
  }
}
