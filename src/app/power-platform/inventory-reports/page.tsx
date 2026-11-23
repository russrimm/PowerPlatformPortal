import InventoryReportEntry, { type InventoryReportPageProps } from './InventoryReportEntry'

export default function InventoryReportsPage({ searchParams }: InventoryReportPageProps) {
  return <InventoryReportEntry searchParams={searchParams} />
}
