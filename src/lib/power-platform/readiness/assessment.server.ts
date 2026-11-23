import 'server-only'

import { TenantAccessError } from '@/lib/dal/authorized-tenant'
import {
  AssessmentQuerySchema, type AssessmentEvidence, type Evidence, type ReadinessAssessment,
} from './contracts'
import { assessReadiness } from './assessment'
import { createReadinessDataverseReader } from './dataverse.server'
import { authorizeReadinessTenant, readReadinessEnvironment } from './scope.server'
import { captureReadinessEvidence, ReadinessProviderError, readinessSignal } from './transport.server'

export async function getReadinessAssessment(
  request: { sourceEnvironmentId: string; targetEnvironmentId: string; solutionId: string; tenant?: string },
  signal?: AbortSignal,
): Promise<ReadinessAssessment> {
  const context = await authorizeReadinessTenant(request.tenant)
  const parsed = AssessmentQuerySchema.safeParse(request)
  if (!parsed.success) throw new TenantAccessError('Invalid readiness assessment scope.', 400)
  const boundedSignal = readinessSignal(signal)
  const sourceReader = await createReadinessDataverseReader(request.sourceEnvironmentId, context.tenantId, boundedSignal)
  const sourceSolutions = await sourceReader.solutions({ id: request.solutionId })
  if (sourceSolutions.state !== 'complete') throw new ReadinessProviderError('unavailable')
  if (sourceSolutions.items.length !== 1) throw new TenantAccessError('Solution is unavailable in the source environment.', 404)
  const solution = sourceSolutions.items[0]
  const sourceMetadata = await readReadinessEnvironment(request.sourceEnvironmentId, context.tenantId, boundedSignal)
  const targetMetadata = await readReadinessEnvironment(request.targetEnvironmentId, context.tenantId, boundedSignal)
  if (sourceReader.environment.instanceUrl === targetMetadata.summary.instanceUrl) {
    throw new TenantAccessError('Source and target resolve to the same environment.', 400)
  }
  const targetReader = targetMetadata.summary.instanceUrl
    ? await createReadinessDataverseReader(request.targetEnvironmentId, context.tenantId, boundedSignal)
    : null
  const unsupported = <T>(): Evidence<T> => ({ state: 'unsupported', items: [] })
  const unavailable = <T>(): Evidence<T> => ({ state: 'unavailable', items: [] })
  const components = await captureReadinessEvidence(() => sourceReader.components(solution.id))
  const dependencies = await captureReadinessEvidence(() => sourceReader.missingDependencies(solution.uniqueName))
  const workflowIds = components.items.filter(item => item.type === 29).map(item => item.id)
  const workflows = await captureReadinessEvidence(() => sourceReader.workflows(workflowIds))
  const sourceConnections = await captureReadinessEvidence(() => sourceReader.connections({
    ids: components.items.filter(item => item.type === 10039).map(item => item.id),
  }))
  const existingNames = new Set(sourceConnections.items.map(item => item.logicalName))
  const referencedNames = [...new Set(workflows.items.flatMap(item => item.connectionReferenceNames))]
    .filter(name => !existingNames.has(name))
  if (referencedNames.length) {
    const correlated = await captureReadinessEvidence(() => sourceReader.connections({ names: referencedNames }))
    sourceConnections.items.push(...correlated.items)
    if (correlated.state !== 'complete') sourceConnections.state = 'partial'
  }
  const sourceVariables = await captureReadinessEvidence(() => sourceReader.variables({
    ids: components.items.filter(item => item.type === 380).map(item => item.id),
  }))
  const targetSolutions = targetReader
    ? await captureReadinessEvidence(() => targetReader.solutions({ uniqueName: solution.uniqueName }))
    : unsupported<AssessmentEvidence['targetSolutions']['items'][number]>()
  const targetConnections = targetReader
    ? await captureReadinessEvidence(() => targetReader.connections({ names: sourceConnections.items.map(item => item.logicalName) }))
    : unsupported<AssessmentEvidence['targetConnections']['items'][number]>()
  const targetVariables = targetReader
    ? await captureReadinessEvidence(() => targetReader.variables({ names: sourceVariables.items.map(item => item.schemaName) }))
    : unsupported<AssessmentEvidence['targetVariables']['items'][number]>()
  const targetSolution = targetSolutions.items.length === 1 ? targetSolutions.items[0] : undefined
  // New installs retain stable solution IDs, while existing target installations
  // must be queried with the ID actually returned by that environment.
  const history = targetReader && (targetSolution || targetSolutions.state === 'complete')
    ? await captureReadinessEvidence(() => targetReader.history(targetSolution?.id ?? solution.id))
    : targetReader ? unavailable<AssessmentEvidence['history']['items'][number]>()
      : unsupported<AssessmentEvidence['history']['items'][number]>()
  boundedSignal.throwIfAborted()
  await authorizeReadinessTenant(context.tenantId)
  return assessReadiness({
    tenantId: context.tenantId, source: sourceReader.environment, target: targetMetadata.summary, solution,
    capturedAt: new Date().toISOString(), targetSolutions, components, dependencies, sourceConnections,
    targetConnections, sourceVariables, targetVariables, workflows, history,
    sourceConfiguration: sourceMetadata.configuration, targetConfiguration: targetMetadata.configuration,
  })
}
