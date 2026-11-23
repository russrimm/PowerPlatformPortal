/**
 * Application Insights Browser SDK Configuration
 * 
 * Initializes client-side telemetry for tracking:
 * - Page views and navigation
 * - User interactions and clicks
 * - Client-side errors and exceptions
 * - AJAX/fetch requests
 * - Performance metrics
 * 
 * References:
 * - https://learn.microsoft.com/en-us/azure/azure-monitor/app/javascript
 * - https://github.com/microsoft/applicationinsights-react-js
 */

// Type-only imports are erased at compile time, so they add no runtime weight.
// The SDK itself is pulled in lazily by initializeAppInsights() below — importing
// it eagerly here put ~60 KB gzip of telemetry code into the chunk shared by every
// route, including when no connection string is configured and telemetry is off.
import type { ReactPlugin } from '@microsoft/applicationinsights-react-js';
import type { ApplicationInsights } from '@microsoft/applicationinsights-web';

import { resolveTelemetryRoleName } from '@/lib/telemetryRoleName';

// The literal env reference lets Next.js inline the build-time value for the browser.
const configuredRoleName = resolveTelemetryRoleName(process.env.NEXT_PUBLIC_PORTAL360_TELEMETRY_ROLE_NAME, '');
const CLIENT_ROLE_NAME = configuredRoleName ? `${configuredRoleName}-client` : 'portal-360-portal-client';

let reactPlugin: ReactPlugin | null = null;
let appInsights: ApplicationInsights | null = null;
let initPromise: Promise<{ reactPlugin: ReactPlugin; appInsights: ApplicationInsights }> | null = null;

/**
 * Telemetry raised before the lazily-loaded SDK finishes downloading would
 * otherwise be dropped. Buffer it and flush on load so early page-load errors
 * still reach App Insights. Bounded so a failed load cannot grow without limit.
 */
type QueuedCall = (instance: ApplicationInsights) => void;
const MAX_QUEUED_CALLS = 50;
const queuedCalls: QueuedCall[] = [];

function withAppInsights(call: QueuedCall) {
  if (appInsights) {
    call(appInsights);
    return;
  }
  if (initPromise && queuedCalls.length < MAX_QUEUED_CALLS) {
    queuedCalls.push(call);
  }
}

/**
 * Initialize Application Insights for browser telemetry
 * Call this once during app initialization.
 *
 * Resolves once the SDK has been fetched and loaded. Telemetry recorded through
 * the helpers below in the meantime is queued and flushed on completion.
 */
export function initializeAppInsights(
  connectionString: string
): Promise<{ reactPlugin: ReactPlugin; appInsights: ApplicationInsights }> {
  if (initPromise) {
    // Already initialized, or initialization is in flight
    return initPromise;
  }

  initPromise = loadAppInsights(connectionString);
  return initPromise;
}

async function loadAppInsights(connectionString: string) {
  const [{ ReactPlugin }, { ApplicationInsights }] = await Promise.all([
    import('@microsoft/applicationinsights-react-js'),
    import('@microsoft/applicationinsights-web'),
  ]);

  // Create React plugin for automatic component tracking
  const plugin = new ReactPlugin();
  reactPlugin = plugin;

  // Initialize Application Insights
  const instance = new ApplicationInsights({
    config: {
      connectionString,
      enableAutoRouteTracking: true, // Automatically track route changes
      // SECURITY: do NOT enable cross-origin correlation by default. It propagates a
      // session correlation ID to third-party APIs the page may call.
      enableCorsCorrelation: false,
      // SECURITY: header tracking is OFF. Enabling either of these sends Cookie /
      // x-csrf-token / Authorization values to App Insights with every request.
      // The audit-trail value is not worth the credential leak risk.
      enableRequestHeaderTracking: false,
      enableResponseHeaderTracking: false,
      enableAjaxErrorStatusText: true,
      autoTrackPageVisitTime: true, // Track time spent on each page
      disableFetchTracking: false, // Track fetch() calls
      disableAjaxTracking: false, // Track XMLHttpRequest calls
      disablePageUnloadEvents: ['unload'],
      extensions: [plugin],
      extensionConfig: {
        AppInsightsCfgSyncPlugin: {
          // Keep the reviewed local configuration; CSP intentionally denies remote SDK config.
          blkCdnCfg: true,
        },
        [plugin.identifier]: {
          // Track component lifecycle
        }
      }
    }
  });

  instance.loadAppInsights();

  // Sanitizing telemetry initializer: strip credential-bearing headers from any
  // ajax/fetch envelopes before they leave the browser, in case a future config
  // change re-enables header capture inadvertently.
  instance.addTelemetryInitializer((envelope) => {
    envelope.tags = envelope.tags || [];
    envelope.tags['ai.cloud.role'] = CLIENT_ROLE_NAME;
    const data = (envelope as { data?: { baseData?: Record<string, unknown> } }).data
    const baseData = data?.baseData
    if (baseData && typeof baseData === 'object') {
      const FORBIDDEN = ['cookie', 'set-cookie', 'authorization', 'x-csrf-token']
      const scrub = (headers: unknown) => {
        if (!headers || typeof headers !== 'object') return
        const h = headers as Record<string, unknown>
        for (const key of Object.keys(h)) {
          if (FORBIDDEN.includes(key.toLowerCase())) {
            h[key] = '[redacted]'
          }
        }
      }
      const props = baseData.properties as Record<string, unknown> | undefined
      if (props) {
        scrub(props.requestHeaders)
        scrub(props.responseHeaders)
      }
    }
    return true;
  });

  appInsights = instance;

  // Flush anything recorded while the SDK was downloading.
  while (queuedCalls.length > 0) {
    queuedCalls.shift()!(instance);
  }

  return { reactPlugin: plugin, appInsights: instance };
}

/**
 * Get the initialized Application Insights instance
 */
export function getAppInsights(): ApplicationInsights | null {
  return appInsights;
}

/**
 * Get the React plugin instance for use with AppInsightsContext
 */
export function getReactPlugin(): ReactPlugin | null {
  return reactPlugin;
}

/**
 * Track a custom event
 */
export function trackEvent(name: string, properties?: Record<string, unknown>) {
  withAppInsights((instance) => instance.trackEvent({ name }, properties));
}

/**
 * Track a custom metric
 */
export function trackMetric(name: string, value: number, properties?: Record<string, unknown>) {
  withAppInsights((instance) => instance.trackMetric({ name, average: value }, properties));
}

/**
 * Track an exception
 */
export function trackException(error: Error, properties?: Record<string, unknown>) {
  withAppInsights((instance) => instance.trackException({ exception: error }, properties));
}

/**
 * Set authenticated user context.
 * Pass a non-reversible hash of the user's UPN/oid — never the UPN itself.
 * App Insights stores user_AuthenticatedId indefinitely; raw UPN is PII.
 */
export function setAuthenticatedUser(userId: string, accountId?: string) {
  if (!userId) return;
  const hashed = hashIdentifier(userId);
  const hashedAccount = accountId ? hashIdentifier(accountId) : undefined;
  withAppInsights((instance) =>
    instance.setAuthenticatedUserContext(hashed, hashedAccount, true)
  );
}

/**
 * Browser-safe identifier hash. SubtleCrypto.digest is async; for telemetry we
 * want a fast deterministic transform with no PII content. Uses a simple FNV-1a
 * over the UTF-8 bytes of the input. The output is not a security hash — its job
 * is to make the value irreversible in App Insights, not to resist cryptanalysis.
 */
function hashIdentifier(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `u_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Clear authenticated user context
 */
export function clearAuthenticatedUser() {
  // Queued rather than dropped so it cannot be reordered behind a
  // setAuthenticatedUser() call that was buffered during the lazy SDK load.
  withAppInsights((instance) => instance.clearAuthenticatedUserContext());
}
