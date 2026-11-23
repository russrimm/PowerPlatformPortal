import UsageClient from './components/UsageClient'

export const metadata = {
  title: 'Power Platform usage',
  description:
    'Tenant-wide Power Apps, Power Automate, and Copilot Studio usage trends and per-resource detail.',
}

export default function PowerPlatformUsagePage() {
  return (
    <div className="p-4 min-w-0 flex-1 min-h-0 flex flex-col">
      <UsageClient />
    </div>
  )
}
