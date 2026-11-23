import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import Script from "next/script";
import AppInsightsProvider from './components/AppInsightsProvider';
import ClientLayout from './components/ClientLayout';
import ErrorBoundary from './components/ErrorBoundary';
import SWRProvider from './components/SWRProvider';
import ThemeProvider from './components/ThemeProvider';
import { ToastProvider, ResultDialogProvider } from './components/Toast';
import { ConfirmProvider } from '@/components/ui/use-confirm';
import GlobalAssistants from './components/GlobalAssistants';
import "./globals.css";
import SessionProviderWrapper from "./SessionProviderWrapper";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "Power Platform & Copilot Studio",
  icons: { icon: "/PowerPlatform_scalable.svg" },
  description: "Power Platform and Copilot Studio administration, inventory, governance, and development.",
  keywords: "Power Platform, Copilot Studio, Power Apps, Power Automate, Dataverse, governance",
  openGraph: {
    title: "Power Platform & Copilot Studio",
    description: "Power Platform and Copilot Studio administration, inventory, governance, and development.",
    type: "website",
    siteName: "Power Platform & Copilot Studio",
  },
  robots: {
    index: false, // Since this is an admin portal
    follow: false,
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined
  return (
    <html lang="en" suppressHydrationWarning data-theme-mode="system" data-theme="dark" className="dark">
      <head>
        <meta name="color-scheme" content="light dark" />
      </head>
      <body
        suppressHydrationWarning
        className="min-h-dvh antialiased bg-gray-50 dark:bg-neutral-900"
      >
        {/* Skip to main content link for accessibility */}
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>
        
        {/* Resolve the selected mode before interactive hydration to reduce a flash
            of the wrong theme.
            Behavior:
            - If ?theme=system|dark|light, use and persist that mode
            - Else if localStorage('pulseTheme') is set, honor it
            - Else use the operating-system preference
            Note: Uses the same key as ThemeProvider ('pulseTheme') to prevent hydration overrides. */}
        {/* suppressHydrationWarning: browsers strip the `nonce` attribute from the DOM
            after the script executes (a CSP security measure), so a client-side
            hydration pass always sees nonce="" even though the server rendered the
            real value and the script executed under the correct CSP nonce. This is a
            benign, browser-enforced attribute diff with no security or correctness
            impact — see https://github.com/vercel/next.js/issues/77952. */}
        <Script id="theme-init" strategy="beforeInteractive" nonce={nonce} suppressHydrationWarning>
          {`
            (function() {
              var valid = ['system', 'light', 'dark'];
              var params = new URLSearchParams(window.location.search);
              var requested = params.get('theme');
              var stored = null;
              var cookieTheme = null;
              var doc = document.documentElement;

              try { stored = localStorage.getItem('pulseTheme'); } catch {}
              try {
                var cookieMatch = document.cookie.match(/(?:^|; )pulseTheme=([^;]+)/);
                cookieTheme = cookieMatch ? decodeURIComponent(cookieMatch[1]) : null;
              } catch {}

              var mode = valid.indexOf(requested) >= 0
                ? requested
                : valid.indexOf(stored) >= 0
                  ? stored
                  : valid.indexOf(cookieTheme) >= 0
                    ? cookieTheme
                    : 'system';
              var preference = window.matchMedia('(prefers-color-scheme: dark)');

              function persistMode(nextMode) {
                try { localStorage.setItem('pulseTheme', nextMode); } catch {}
                try {
                  document.cookie = 'pulseTheme=' + encodeURIComponent(nextMode) + '; path=/; max-age=31536000; SameSite=Lax';
                } catch {}
              }

              function updateButtons(activeMode) {
                var buttons = document.querySelectorAll('[data-theme-value]');
                for (var index = 0; index < buttons.length; index += 1) {
                  buttons[index].setAttribute(
                    'aria-pressed',
                    buttons[index].getAttribute('data-theme-value') === activeMode ? 'true' : 'false'
                  );
                }
              }

              function applyMode(nextMode, shouldPersist) {
                var resolved = nextMode === 'system'
                  ? (preference.matches ? 'dark' : 'light')
                  : nextMode;
                doc.classList.toggle('dark', resolved === 'dark');
                doc.setAttribute('data-theme-mode', nextMode);
                doc.setAttribute('data-theme', resolved);
                updateButtons(nextMode);
                if (shouldPersist) persistMode(nextMode);
              }

              applyMode(mode, valid.indexOf(requested) >= 0 || (!stored && !cookieTheme));
              doc.setAttribute('data-theme-ready', 'true');

              document.addEventListener('click', function(event) {
                if (!(event.target instanceof Element)) return;
                var button = event.target.closest('button[data-theme-value]');
                if (!button) return;
                var nextMode = button.getAttribute('data-theme-value');
                if (valid.indexOf(nextMode) < 0) return;
                applyMode(nextMode, true);
              });

              preference.addEventListener('change', function() {
                if (doc.getAttribute('data-theme-mode') === 'system') {
                  applyMode('system', false);
                }
              });

              if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', function() {
                  updateButtons(doc.getAttribute('data-theme-mode') || 'system');
                }, { once: true });
              } else {
                updateButtons(doc.getAttribute('data-theme-mode') || 'system');
              }
              doc.setAttribute('data-theme-control-ready', 'true');
            })();
          `}
        </Script>
        <ThemeProvider>
          <SessionProviderWrapper>
            <AppInsightsProvider connectionString={process.env.NEXT_PUBLIC_APPLICATIONINSIGHTS_CONNECTION_STRING}>
              <SWRProvider>
                <ToastProvider>
                  <ResultDialogProvider>
                    <ConfirmProvider>
                      <ErrorBoundary>
                        <ClientLayout>
                          {children}
                        </ClientLayout>
                        <GlobalAssistants />
                      </ErrorBoundary>
                    </ConfirmProvider>
                  </ResultDialogProvider>
                </ToastProvider>
              </SWRProvider>
            </AppInsightsProvider>
          </SessionProviderWrapper>
        </ThemeProvider>
      </body>
    </html>
  );
}
