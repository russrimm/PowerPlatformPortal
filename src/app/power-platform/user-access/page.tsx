import UserAccessClient from './UserAccessClient'

export const metadata = {
  title: 'Dataverse User Access | Portal 360',
  description:
    "Review a user's effective Dataverse access: direct and team-inherited security roles, team memberships, record shares, and field security profiles.",
}

export default function DataverseUserAccessPage() {
  return <UserAccessClient />
}
