import InventoryReportEntry, { type InventoryReportPageProps } from '../InventoryReportEntry'

export const metadata = {
  title: 'Agent Flows Inventory | Portal 360°',
  description: 'Inventory of Power Automate agent flows across environments',
}

export default function AgentFlowsInventoryPage({ searchParams }: InventoryReportPageProps) {
  return <InventoryReportEntry searchParams={searchParams} reportId="agent-flows" />
}
