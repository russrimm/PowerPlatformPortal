import ConnectorCatalogClient from './ConnectorCatalogClient'

export const metadata = {
  title: 'Connector Catalog | Portal 360°',
  description:
    'Browse every Power Platform connector your account can list, with its icon, publisher, tier, and description.',
}

export default function ConnectorCatalogPage() {
  return <ConnectorCatalogClient />
}
