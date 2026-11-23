import InventoryReportEntry, { type InventoryReportPageProps } from '../InventoryReportEntry'

export default function DesktopFlowsInventoryReportPage({ searchParams }: InventoryReportPageProps) {
  return <InventoryReportEntry searchParams={searchParams} reportId="desktop-flows" />
}
