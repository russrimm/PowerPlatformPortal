"use client";
import { useSession } from 'next-auth/react';
import { Suspense, useEffect, useMemo, useState, type ComponentType } from 'react';
import { useSearchParams } from 'next/navigation';
import { startEntraSignIn } from './actions/signInActions';
import SignInSubmitButton from './components/SignInSubmitButton';
import { DisclaimerNotice } from './components/AboutDisclaimer';
import { DashboardSkeleton } from './components/Skeleton';
import SectionError from './components/SectionError';
import { LoadingSpinner } from '@/components/LoadingSpinner';
import { useSessionExpired } from './SessionProviderWrapper';

/** Map NextAuth error codes to user-friendly messages. */
const AUTH_ERROR_MESSAGES: Record<string, string> = {
  OAuthCallbackError: 'Sign-in could not be completed. Verify the callback URI and that the app registration supports work or school accounts in the selected organization, with any required administrator consent.',
  OAuthSignin: 'Could not start the sign-in flow. Check the Entra ID app registration.',
  OAuthAccountNotLinked: 'This account is linked to a different provider.',
  Callback: 'The authentication callback encountered an error.',
  AccessDenied: 'Access was denied. You may not have permission to sign in.',
  Configuration: 'There is a server configuration error. Check AUTH_SECRET, AUTH_URL, and client ID/secret.',
  SessionRequired: 'Please sign in to continue.',
  MissingCSRF: 'Your sign-in request is no longer valid. Please try again to start a fresh sign-in.',
  SessionRecovery: 'We could not restore your session automatically. Please sign in again.',
  Default: 'An unexpected authentication error occurred.',
};

/**
 * Login screen component shown to unauthenticated users
 */
function LoginScreen({ sessionError, oauthError, setupError }: { sessionError?: boolean; oauthError?: string; setupError?: string }) {
  const isRecoverable = (!oauthError && sessionError) ||
    oauthError === 'MissingCSRF' || oauthError === 'SessionRecovery';
  const errorMessage = useMemo(() => {
    if (setupError) return setupError;
    if (oauthError) return AUTH_ERROR_MESSAGES[oauthError] || AUTH_ERROR_MESSAGES.Default;
    if (sessionError) return 'Your session expired or the server restarted. Please sign in again.';
    return null;
  }, [oauthError, sessionError, setupError]);

  return (
    <div className="portal-surface relative flex min-h-full items-center justify-center px-4 py-6 sm:py-10">
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -top-24 left-1/2 h-72 w-72 -translate-x-1/2 rounded-full bg-gradient-to-br from-portal-accent-cyan-bg to-emerald-300/10 blur-3xl dark:to-emerald-500/5" />
        <div className="absolute bottom-0 right-1/2 h-80 w-80 translate-x-1/2 rounded-full bg-gradient-to-tr from-amber-200/40 to-sky-200/10 blur-3xl dark:from-amber-400/10 dark:to-sky-500/5" />
      </div>
      <div className="portal-auth-card relative min-w-0 w-full max-w-md rounded-3xl border px-6 py-8 sm:px-8 sm:py-12 ring-1 ring-black/5 transition-transform duration-300 ease-out motion-safe:hover:-translate-y-1 motion-reduce:transition-none dark:ring-slate-200/15 [overflow-wrap:anywhere]">
        <div className="text-center mb-8">
          <h1 className="text-4xl sm:text-5xl font-semibold tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-slate-900 via-slate-700 to-slate-500 dark:from-white dark:via-slate-200 dark:to-slate-400 mb-2">Power Platform</h1>
          <p className="text-sm uppercase tracking-[0.2em] text-slate-600 dark:text-slate-400">Power Platform &amp; Copilot Studio</p>
        </div>

        <div role="status" aria-label="Sign-in status">
          {errorMessage && (
            <div className={`mb-6 rounded-lg border p-4 text-sm ${isRecoverable
              ? 'portal-standard-status-warning'
              : 'border-red-200 bg-red-50 text-red-800 dark:border-red-800/40 dark:bg-red-900/20 dark:text-red-300'}`}>
              <div className="flex items-start gap-2">
                <svg className="mt-0.5 h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" />
                </svg>
                <span>{errorMessage}</span>
              </div>
              {oauthError && (
                <p className="mt-2 text-xs">Error code: {oauthError}</p>
              )}
            </div>
          )}
        </div>

        <div className="space-y-6">
          <form action={startEntraSignIn}>
            {sessionError && <input type="hidden" name="reauth" value="1" />}
            <SignInSubmitButton
              disabled={!!setupError}
              className="w-full flex items-center justify-center gap-3 px-4 py-3 text-sm font-semibold text-white rounded-xl bg-gradient-to-r from-portal-accent-cyan-solid to-emerald-500 shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_18px_35px_-15px_rgba(6,182,212,0.9)] ring-1 ring-white/20 transition-[box-shadow,transform] duration-200 motion-safe:hover:-translate-y-0.5 motion-reduce:transition-none hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_26px_45px_-18px_rgba(6,182,212,0.9)] active:translate-y-0 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--portal-control-focus)]"
              idleLabel={oauthError ? 'Try Again' : 'Sign In with Entra ID'}
              pendingLabel="Signing in..."
              icon={
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.75" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 5.25a3 3 0 0 1 3 3m3 0a6 6 0 0 1-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 0 1 21.75 8.25Z" />
                </svg>
              }
            />
          </form>

          <div className="text-center text-sm text-gray-500 dark:text-gray-400">
            Access requires a Microsoft work or school account
          </div>
        </div>

        <div className="mt-8 pt-6 border-t border-gray-200 dark:border-neutral-800">
          {/*
            Entra reuses its own SSO cookie for a plain sign-in, so a user already
            signed in to another account in this browser is silently re-authenticated
            as that account. prompt=select_account forces the picker instead.
          */}
          <form action={startEntraSignIn}>
            <input type="hidden" name="prompt" value="select_account" />
            {sessionError && <input type="hidden" name="reauth" value="1" />}
            <SignInSubmitButton
              disabled={!!setupError}
              className="w-full flex items-center justify-center gap-3 rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:text-slate-300 dark:hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--portal-control-focus)]"
              idleLabel="Use a different account"
              pendingLabel="Signing in..."
            />
          </form>
          <div className="mt-4 text-xs text-gray-500 dark:text-gray-400 text-center space-y-2">
            <p>Signed in as the wrong account? Use the option above to pick another.</p>
            <p>Supports multi-tenant authentication</p>
          </div>
        </div>
        <DisclaimerNotice className="mt-6 pt-4 border-t border-gray-200 dark:border-neutral-800 text-xs text-gray-500 dark:text-gray-400 text-center" />
      </div>
    </div>
  );
}

function AuthenticatedHome() {
  const [Dashboard, setDashboard] = useState<ComponentType | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    import('./power-platform/Overview').then(
      module => { if (!cancelled) setDashboard(() => module.default); },
      error => {
        if (!cancelled) setLoadError(error instanceof Error ? error : new Error('Unable to load the home workspace.'));
      },
    );
    return () => { cancelled = true; };
  }, [attempt]);

  if (loadError) {
    return <SectionError section="Home" error={loadError} reset={() => {
      setLoadError(null);
      setAttempt(value => value + 1);
    }} />;
  }

  const loading = (
    <div role="status" aria-label="Loading home">
      <span className="sr-only">Loading home...</span>
      <div aria-hidden="true"><DashboardSkeleton /></div>
    </div>
  );

  return (
    <Suspense fallback={loading}>
      {Dashboard ? <Dashboard /> : loading}
    </Suspense>
  );
}

function HomeInner({ setupError }: { setupError?: string }) {
  const { status, data: session } = useSession();
  const searchParams = useSearchParams();
  const [mounted, setMounted] = useState(false);
  const sessionExpired = useSessionExpired();
  const [sessionTimedOut, setSessionTimedOut] = useState(false);

  // Read NextAuth error from the URL (e.g., /?error=OAuthCallbackError)
  const oauthError = searchParams.get('error') ?? undefined;

  useEffect(() => {
    setMounted(true);
  }, []);

  // Guard against an indefinite spinner: if /api/auth/session never resolves
  // (network blip, server restart mid-request, etc.), useSession's status can
  // stay 'loading' forever with no error surfaced to the user. After a
  // reasonable wait, stop spinning and offer a way to recover instead of
  // trapping the user on a blank loading screen.
  useEffect(() => {
    if (status !== 'loading') {
      setSessionTimedOut(false);
      return;
    }
    const timer = setTimeout(() => setSessionTimedOut(true), 10000);
    return () => clearTimeout(timer);
  }, [status]);

  if (setupError) return <LoginScreen setupError={setupError} />;

  if (status === 'loading' && sessionTimedOut) {
    return <LoginScreen sessionError />;
  }

  if (status === 'loading' || !mounted) {
    return <LoadingSpinner />;
  }

  // Show login screen if not authenticated OR if the session has a fatal token error
  // OR if there's an OAuth error in the URL.
  if (status === 'unauthenticated' || session?.error || oauthError) {
    return <LoginScreen sessionError={!!session?.error || sessionExpired} oauthError={oauthError} />;
  }

  return (
    <div className="relative">
      <AuthenticatedHome />
    </div>
  );
}

export default function Home({ setupError }: { setupError?: string }) {
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <HomeInner setupError={setupError} />
    </Suspense>
  );
}
