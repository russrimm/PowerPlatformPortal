'use client'

import { clearAuthenticatedUser, initializeAppInsights, setAuthenticatedUser } from '@/lib/appInsights';
import { useSession } from 'next-auth/react';
import { useEffect } from 'react';

interface AppInsightsProviderProps {
  children: React.ReactNode;
  connectionString?: string;
}

/**
 * A usable connection string always carries an instrumentation key. Placeholder
 * values (e.g. `your-app-insights-connection-string` from .env templates) are
 * truthy but make the SDK throw "Please provide instrumentation key" during
 * loadAppInsights(), which surfaces as a console error on every page load.
 */
function isUsableConnectionString(value?: string): value is string {
  return typeof value === 'string' && /instrumentationkey\s*=\s*[^;\s]+/i.test(value);
}

/**
 * Application Insights Provider
 * 
 * Initializes browser-side telemetry and provides context to child components.
 * Automatically tracks authenticated user context from NextAuth session.
 *
 * The SDK is fetched lazily after mount: it is not needed to render anything, and
 * loading it eagerly put ~60 KB gzip on the critical path of every page — even for
 * deployments with no connection string configured.
 *
 * The children are always rendered at the same position in the tree. Swapping in a
 * context provider once the SDK loads would change the element type above the whole
 * app and unmount/remount every page, discarding state and in-flight requests. No
 * component consumes AppInsightsContext, so none is supplied.
 */
export default function AppInsightsProvider({ children, connectionString }: AppInsightsProviderProps) {
  const { data: session } = useSession();

  // Initialize App Insights once, after mount
  useEffect(() => {
    if (!isUsableConnectionString(connectionString)) {
      if (process.env.NODE_ENV === 'development') {
        console.info(
          '[AppInsights] No valid connection string configured, browser telemetry disabled'
        );
      }
      return;
    }

    initializeAppInsights(connectionString).catch((error) => {
      console.error('[AppInsights] Failed to initialize:', error);
    });
  }, [connectionString]);

  // Update authenticated user context when session changes.
  // Calls made before the SDK finishes downloading are buffered by the telemetry
  // module and flushed on load, so no early user context is lost.
  useEffect(() => {
    if (!isUsableConnectionString(connectionString)) return;

    if (session?.user?.email) {
      // Use email as user ID, and tenant/account info if available
      const userId = session.user.email;
      const accountId = session.user.name || undefined;
      setAuthenticatedUser(userId, accountId);
      if (process.env.NODE_ENV === 'development') console.log('[AppInsights] Set authenticated user:', userId);
    } else {
      clearAuthenticatedUser();
      if (process.env.NODE_ENV === 'development') console.log('[AppInsights] Cleared authenticated user');
    }
  }, [session, connectionString]);

  return <>{children}</>;
}
