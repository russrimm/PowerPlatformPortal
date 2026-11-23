import { getRequestedTenantId } from '@/lib/dal/tenant-context'
import ReadinessWorkspace from './ReadinessWorkspace'

export const metadata = {
  title: 'Power Platform Readiness | Portal 360',
  description: 'Review solution deployment prerequisites, connection impact, Checker reports, guided PAC handoffs, and release evidence.',
}

export default async function ReadinessPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const query = await searchParams
  const tenant = await getRequestedTenantId()
  const value = (name: string) => typeof query[name] === 'string' ? query[name] : ''
  return <ReadinessWorkspace key={`${tenant}|${value('sourceEnvironmentId')}|${value('targetEnvironmentId')}|${value('solutionId')}`} requestedTenantId={tenant ?? undefined}
    initialSourceId={value('sourceEnvironmentId')} initialTargetId={value('targetEnvironmentId')}
    initialSolutionId={value('solutionId')} />
}
