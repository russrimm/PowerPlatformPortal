import InventoryReportEntry, { type InventoryReportPageProps } from '../InventoryReportEntry'

export const metadata = {
  title: 'App Builder Apps Inventory | Portal 360°',
  description: 'Inventory of Power Apps App Builder apps across environments',
}

export default function AppBuilderAppsInventoryPage({ searchParams }: InventoryReportPageProps) {
  return <InventoryReportEntry searchParams={searchParams} reportId="app-builder-apps" />
}
