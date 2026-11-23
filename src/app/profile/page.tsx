import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import { verifySession } from '@/lib/dal/session'
import { getDelegatedGraphClient, DelegatedAuthError } from '@/lib/delegatedGraph'
import { describeDataError } from '@/lib/dataStatus'
import ProfileEditorClient, { type ProfileData } from './ProfileEditorClient'

export const dynamic = 'force-dynamic'

const PROFILE_SELECT = [
  'id',
  'displayName',
  'givenName',
  'surname',
  'userPrincipalName',
  'mail',
  'jobTitle',
  'department',
  'officeLocation',
  'companyName',
  'employeeId',
  'employeeType',
  'mobilePhone',
  'businessPhones',
  'preferredLanguage',
  'city',
  'state',
  'country',
  'streetAddress',
  'postalCode',
  'usageLocation',
  'aboutMe',
  'mySite',
  'preferredName',
  'skills',
  'interests',
  'pastProjects',
  'responsibilities',
  'schools',
  'birthday',
  'hireDate',
].join(',')

export default async function ProfilePage() {
  const session = await verifySession()
  if (!session) redirect('/')

  let initialProfile: ProfileData | null = null
  let initialError: string | null = null

  try {
    const graph = await getDelegatedGraphClient()
    initialProfile = (await graph.api('/me').select(PROFILE_SELECT).get()) as ProfileData
  } catch (err) {
    if (err instanceof DelegatedAuthError) {
      redirect('/')
    }
    initialError = describeDataError(err, 'Profile')
  }

  return (
    <>
      <Suspense fallback={null}>
        <ProfileEditorClient initialProfile={initialProfile} initialError={initialError} />
      </Suspense>
    </>
  )
}
