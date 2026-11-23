import InventoryReportEntry, { type InventoryReportPageProps } from '../InventoryReportEntry'

export const metadata = {
  title: 'M365 Workflow Agent Flows Inventory | Portal 360°',
  description: 'Inventory of Microsoft 365 workflow agent flows across environments',
}

export default function M365AgentFlowsInventoryPage({ searchParams }: InventoryReportPageProps) {
  return <InventoryReportEntry searchParams={searchParams} reportId="m365-agent-flows" />
}
