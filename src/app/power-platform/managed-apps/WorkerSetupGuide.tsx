import type { ManagedAppsSetup } from '@/lib/managed-apps/contracts'

const docsBase = 'https://github.com/russrimm/PortalofPortals/blob/main/docs'
const links = [
  { href: `${docsBase}/managed-apps.md#portal-configuration`, label: 'Portal configuration and setting reference' },
  { href: `${docsBase}/managed-apps-worker.md`, label: 'Worker installation and enrollment runbook' },
  { href: `${docsBase}/ENVIRONMENT-VARIABLES.md`, label: 'Environment variables reference' },
]

const intro = {
  not_configured: 'None of the worker settings are present in this portal instance.',
  incomplete: 'Some worker settings are missing, so the portal cannot contact the worker.',
  invalid: 'Every worker setting is present, but at least one value is not valid.',
  configured: '',
} as const

function SettingList({ title, names }: { title: string; names?: string[] }) {
  if (!names?.length) return null
  return (
    <div>
      <p className="font-medium">{title}</p>
      <ul className="mt-1 list-disc space-y-1 pl-6">
        {names.map(name => <li key={name}><code className="break-all">{name}</code></li>)}
      </ul>
    </div>
  )
}

// Setting names only. Values, including the worker secret, never reach the browser.
export default function WorkerSetupGuide({ setup }: { setup?: ManagedAppsSetup }) {
  const state = setup?.worker.state ?? 'not_configured'
  const canViewNames = setup?.canViewSettingNames === true
  return (
    <div className="space-y-3">
      <h3 className="font-semibold">Worker setup required</h3>
      <p>An operator must configure and enroll the dedicated worker and its target environment.
        No deployment has been attempted. Managed Apps enablement alone does not configure this portal integration.</p>
      {setup && state !== 'configured' && <p>{intro[state]}</p>}
      {canViewNames && setup && <>
        <SettingList title="Missing settings" names={setup.worker.missing} />
        <SettingList title="Invalid settings (values are not shown)" names={setup.worker.invalid} />
        <div>
          <p className="font-medium">Who does this</p>
          <p className="mt-1">A portal administrator who can edit the portal&apos;s runtime settings (the private
            <code> .env.local</code> file for local development, or App Service app settings with the
            App Service Contributor role for a hosted slot), working with the operator who owns the worker host.</p>
        </div>
        <div>
          <p className="font-medium">Setup path</p>
          <ol className="mt-1 list-decimal space-y-1 pl-6">
            <li>Install and enroll the dedicated worker on its own host, then note its private HTTPS origin.</li>
            <li>Create the shared worker secret (64 hexadecimal characters). Store it as a secret, never in
              <code> NEXT_PUBLIC_*</code> settings, and configure the same value on the worker.</li>
            <li>Add the missing settings above to the portal&apos;s runtime settings.</li>
            <li>Restart the portal (or the target slot) so the settings are read.</li>
            <li>Return here and choose <strong>Refresh configuration and catalog</strong>.</li>
          </ol>
        </div>
      </>}
      {!canViewNames && <p>Ask a portal administrator to complete setup. Setting names are shown only to portal administrators.</p>}
      <ul className="space-y-1">
        {links.map(link => <li key={link.href}>
          <a href={link.href} target="_blank" rel="noopener noreferrer" className="underline">{link.label} (opens in a new tab)</a>
        </li>)}
      </ul>
    </div>
  )
}
