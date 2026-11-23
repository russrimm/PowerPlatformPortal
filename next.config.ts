import type { NextConfig } from "next";

// Server Actions are public HTTP endpoints; the framework only accepts them when the
// browser's Origin matches an allow-list (or the request Host, which is spoofable behind
// a reverse proxy). Configure the allow-list explicitly from env so misconfigured Hosts
// or X-Forwarded-Host headers cannot smuggle Server Action POSTs cross-site.
function getServerActionAllowedOrigins(): string[] {
  const fromEnv = (process.env.AUTH_URL || process.env.NEXTAUTH_URL || '').trim()
  const extra = (process.env.SERVER_ACTIONS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const websiteHostname = (process.env.WEBSITE_HOSTNAME || '').trim()
  const origins = new Set<string>()
  if (fromEnv) {
    try {
      origins.add(new URL(fromEnv).host)
    } catch {
      // ignore malformed AUTH_URL
    }
  }
  if (websiteHostname) origins.add(websiteHostname)
  for (const o of extra) {
    try {
      origins.add(o.startsWith('http') ? new URL(o).host : o)
    } catch {
      origins.add(o)
    }
  }
  if (process.env.NODE_ENV !== 'production') {
    origins.add('localhost:3000')
    origins.add('localhost:8080')
    origins.add('127.0.0.1:3000')
  }
  return Array.from(origins)
}

function getBuildWorkerCount(): number {
  const configured = Number.parseInt(process.env.PORTAL360_BUILD_CPUS || '', 10)
  if (!Number.isFinite(configured)) return 4
  return Math.min(Math.max(configured, 1), 8)
}

const nextConfig: NextConfig = {
  distDir: process.env.PORTAL360_ISOLATED_BUILD === '1' ? '.next-production-check' : '.next',
  // Don't advertise the stack on every response (info disclosure / fingerprinting).
  poweredByHeader: false,
  // Defensive: keep browser source maps off in prod even if a tool flips the default.
  productionBrowserSourceMaps: false,
  // Ensure server-only packages (especially Azure SDK v3 which uses node: prefix)
  // are not bundled — Node.js resolves them at runtime instead.
  serverExternalPackages: [
    'require-in-the-middle',
    'import-in-the-middle',
    '@azure/arm-resourcesdeployments',
    '@azure/arm-resources',
    '@azure/identity',
    '@azure/msal-node',
    '@azure/cosmos',
    '@azure/monitor-opentelemetry',
    '@azure/core-auth',
    '@azure/core-rest-pipeline',
    '@azure/core-util',
  ],
  // Turbopack is the default bundler in Next.js 16. Empty config acknowledges
  // we have no Turbopack-specific overrides (node: URIs are handled natively).
  turbopack: {},
  experimental: {
    // Cap build fan-out to avoid OOM failures on constrained CI/App Service agents.
    cpus: getBuildWorkerCount(),
    // Production runs on App Service with WEBSITE_RUN_FROM_PACKAGE=1, which mounts
    // /home/site/wwwroot read-only. Every unstable_cache/"use cache" write would
    // otherwise fail against .next/cache and log "Failed to update prerender cache"
    // (IncrementalCache.set swallows the error but still warns on each miss).
    // Disabling the disk flush keeps the in-memory LRU — which is all a read-only
    // filesystem can offer anyway — and drops the recurring warning. Reads of
    // prebuilt prerender output are unaffected; only the fetch cache skips disk.
    isrFlushToDisk: false,
    // Optimize package imports for better tree shaking
    optimizePackageImports: ['@heroicons/react', 'recharts', '@azure/msal-browser'],
    // Restrict where Server Actions can be invoked from. Without this, Next.js falls
    // back to allowing any Origin that matches the request Host — which is spoofable
    // when the BFF sits behind App Service / Front Door (we rewrite X-Forwarded-Host).
    serverActions: {
      allowedOrigins: getServerActionAllowedOrigins(),
      bodySizeLimit: '2mb',
    },
  },
  // Expose server env values to client as NEXT_PUBLIC_* to avoid duplication in .env.local.
  // SECURITY: Never add secrets here. Anything in this block is inlined into the browser
  // bundle and readable by anyone who loads the app. Client identifiers (tenant ID, public
  // app ID, App Insights connection string) are the ONLY thing this block should contain.
  env: {
    NEXT_PUBLIC_AZURE_TENANT_ID: process.env.AZURE_TENANT_ID,
    // Expose AppInsights connection string to client for browser telemetry.
    // The connection string is not a secret — it is designed to be public.
    NEXT_PUBLIC_APPLICATIONINSIGHTS_CONNECTION_STRING: process.env.APPLICATIONINSIGHTS_CONNECTION_STRING,
  },
  typescript: {
    // TypeScript type checking is enabled during builds (set to true to skip type errors)
    ignoreBuildErrors: false,
  },
  // Image optimization
  images: {
    formats: ['image/webp', 'image/avif'],
    dangerouslyAllowSVG: true,
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
  },
  async redirects() {
    return []
  },
};

export default nextConfig;
