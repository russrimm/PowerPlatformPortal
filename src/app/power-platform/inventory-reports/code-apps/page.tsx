import InventoryReportEntry, { type InventoryReportPageProps } from '../InventoryReportEntry'

export const metadata = {
  title: 'Code Apps Inventory | Portal 360°',
  description: 'Inventory of Power Apps code apps (BYOC and Vibe apps) across environments',
}

export default function CodeAppsInventoryPage({ searchParams }: InventoryReportPageProps) {
  return <InventoryReportEntry searchParams={searchParams} reportId="code-apps" />
}
