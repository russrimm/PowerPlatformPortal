/**
 * Next.js discovers this hook beside src/app, not at the repository root.
 * https://nextjs.org/docs/app/api-reference/file-conventions/instrumentation
 */
export function register(): Promise<void> {
  const g = globalThis as typeof globalThis & { __portalInstrumentationRegistration?: Promise<void> }
  // Share concurrent calls and module reloads. Retain rejections so a failed
  // required guard can never become a successful registration on a retry.
  g.__portalInstrumentationRegistration ??= registerOnce()
  return g.__portalInstrumentationRegistration
}

async function registerOnce(): Promise<void> {
  // Auth validation is runtime-independent, including synthetic-auth rejection.
  // Import only the pure configuration helper, never the auth/token-store graph.
  try {
    const { validateAuthConfig } = await import('./lib/authConfig')
    const { errors, warnings } = validateAuthConfig()
    for (const warning of warnings) console.warn('[auth][cfg]', warning)
    if (errors.length > 0) {
      const message = `Auth configuration invalid:\n  - ${errors.join('\n  - ')}`
      if (process.env.NODE_ENV === 'production') throw new Error(message)
      console.error('[auth][cfg]', message)
    }
  } catch (error) {
    if (process.env.NODE_ENV === 'production') throw error
    console.error('[auth][cfg] validateAuthConfig threw; check auth configuration and startup imports.')
  }

  // A literal runtime branch keeps Node SDKs and timers out of Edge bundles.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerNode } = await import('./instrumentation-node')
    await registerNode()
  }
}
