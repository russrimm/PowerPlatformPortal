import InventoryReportsClient from '../InventoryReportsClient'

export const metadata = {
  title: 'Environment Groups Inventory | Portal 360°',
  description: 'Inventory of Power Platform environment groups from the Resource Graph',
}

export default function EnvironmentGroupsInventoryPage() {
  return <InventoryReportsClient initialSelectedReportId="environment-groups-report" autoRun />
}
