import { redirect } from 'next/navigation'
import SolutionComponentsBrowser from './SolutionComponentsBrowser'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ solutionId: string }>
  searchParams: Promise<{
    instanceUrl?: string
    environmentId?: string
    solutionName?: string
  }>
}

export default async function SolutionComponentsPage({ params, searchParams }: PageProps) {
  const { solutionId } = await params
  const sp = await searchParams
  const instanceUrl = sp.instanceUrl
  if (!instanceUrl) {
    // No environment context — bounce back to the environments picker.
    redirect('/power-platform/environments')
  }
  return (
    <SolutionComponentsBrowser
      solutionId={solutionId}
      instanceUrl={instanceUrl}
      environmentId={sp.environmentId || null}
      solutionName={sp.solutionName || null}
    />
  )
}
