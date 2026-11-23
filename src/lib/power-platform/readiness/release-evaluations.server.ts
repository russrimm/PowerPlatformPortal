import 'server-only'

import { z } from 'zod'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { ReadinessEnvironmentIdSchema, ReadinessGuidSchema } from './contracts'
import { EvaluationQuerySchema, type EvaluationEvidence, type EvaluationQuery } from './release-contracts'
import {
  parseReleaseResponse, readReleaseJson, ReleaseEvidenceError,
  releasePageIsPartial, releasePageSchema, releaseSignal,
} from './release-http.server'
import { resolveReadinessEnvironment } from './scope.server'

const stateSchema = z.string().max(100).nullish()
const countSchema = z.number().int().nonnegative().max(1_000_000).nullish()
const dateSchema = z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()).nullish()
const caseSchema = z.object({
  testCaseId: ReadinessGuidSchema,
  state: stateSchema,
  metricsResults: z.array(z.object({
    type: stateSchema,
    result: z.object({ status: stateSchema, errorReason: stateSchema }).nullish(),
  })).max(100).nullish(),
})
const runSchema = z.object({
  id: ReadinessGuidSchema,
  environmentId: ReadinessEnvironmentIdSchema,
  cdsBotId: ReadinessGuidSchema,
  testSetId: ReadinessGuidSchema,
  state: stateSchema,
  startTime: dateSchema,
  endTime: dateSchema,
  totalTestCases: countSchema,
  testCasesResults: z.array(caseSchema).max(10_000).nullish(),
})
const testSetSchema = z.object({
  id: ReadinessGuidSchema,
  displayName: z.string().max(500),
  state: stateSchema,
  totalTestCases: countSchema,
})
const metricTypes = new Set([
  'AllKeywordMatch', 'AnyKeywordMatch', 'CapabilityUse', 'CompareMeaning',
  'CustomLabels', 'ExactMatch', 'GeneralQuality', 'TextSimilarity',
])
type EvaluationRun = EvaluationEvidence['runs'][number]
const knownRunStateSchema = z.enum(['Abandoned', 'Cancelled', 'Completed', 'Deleted', 'Failed', 'InProgress', 'Queued'])

function summarizeRun(value: unknown, query: EvaluationQuery): EvaluationRun {
  const run = parseReleaseResponse(runSchema, value)
  if (run.environmentId.toLowerCase() !== query.environmentId.toLowerCase() ||
      run.cdsBotId.toLowerCase() !== query.botId.toLowerCase() ||
      (query.runId && run.id.toLowerCase() !== query.runId.toLowerCase())) {
    throw new ReleaseEvidenceError(502, 'Evaluation evidence did not match the requested scope.')
  }
  const cases = run.testCasesResults ?? []
  if (new Set(cases.map(test => test.testCaseId.toLowerCase())).size !== cases.length ||
      (run.totalTestCases != null && cases.length > run.totalTestCases)) {
    throw new ReleaseEvidenceError(502, 'Evaluation evidence contained inconsistent test case counts.')
  }
  const counts = { passed: 0, failed: 0, errors: 0, unknown: 0 }
  for (const test of cases) {
    const metrics = test.metricsResults ?? []
    if (test.state === 'Error' || metrics.some(metric => metric.result?.status === 'Error' || !!metric.result?.errorReason)) {
      counts.errors++
    } else if (metrics.some(metric => metric.result?.status === 'Fail')) {
      counts.failed++
    } else if (test.state === 'Completed' && metrics.length > 0 &&
        metrics.every(metric => metric.result?.status === 'Pass' && metricTypes.has(metric.type ?? ''))) {
      counts.passed++
    } else {
      counts.unknown++
    }
  }
  const partial = run.testCasesResults == null || run.totalTestCases == null || cases.length !== run.totalTestCases
  const parsedState = knownRunStateSchema.safeParse(run.state)
  const state = parsedState.success ? parsedState.data : 'Unknown'
  // Completion describes execution, not quality. Missing/error/unknown graders
  // must never produce a passing evaluation, including for a completed run.
  const outcome: EvaluationRun['outcome'] =
    counts.errors > 0 ? 'error' :
    counts.failed > 0 || state === 'Failed' ? 'failed' :
    state === 'Completed' && !partial && cases.length > 0 && counts.passed === cases.length ? 'passed' :
    'unverified'
  return {
    id: run.id, testSetId: run.testSetId, state,
    startedAt: run.startTime ?? null, endedAt: run.endTime ?? null,
    totalTestCases: run.totalTestCases ?? null, returnedTestCases: cases.length,
    ...counts, outcome, partial,
  }
}

export async function getEvaluationEvidence(
  input: EvaluationQuery,
  requestSignal?: AbortSignal,
): Promise<EvaluationEvidence> {
  const query = parseReleaseResponse(EvaluationQuerySchema, input)
  const signal = releaseSignal(requestSignal)
  const environment = await resolveReadinessEnvironment(query.environmentId, query.tenant, signal)
  const token = await getPowerPlatformTokenForUser()
  const root = `https://api.powerplatform.com/copilotstudio/environments/${encodeURIComponent(environment.id)}/bots/${encodeURIComponent(query.botId)}/api/makerevaluation`
  const runUrl = `${root}/testruns${query.runId ? `/${query.runId}` : ''}?api-version=2024-10-01`
  let runs: EvaluationRun[]
  let testSets: EvaluationEvidence['testSets'] = []
  let partial = false
  if (query.runId) {
    const run = summarizeRun(await readReleaseJson(runUrl, token, signal), query)
    if (query.testSetId && run.testSetId.toLowerCase() !== query.testSetId.toLowerCase()) {
      throw new ReleaseEvidenceError(404, 'The evaluation run does not belong to the selected test set.')
    }
    runs = [run]
  } else {
    const page = parseReleaseResponse(releasePageSchema, await readReleaseJson(runUrl, token, signal))
    partial = releasePageIsPartial(page, runUrl)
    runs = page.value.slice(0, 100).map(value => summarizeRun(value, query))
    if (new Set(runs.map(run => run.id.toLowerCase())).size !== runs.length) {
      throw new ReleaseEvidenceError(502, 'Evaluation evidence contained duplicate runs.')
    }
    const setsUrl = `${root}/testsets?api-version=2024-10-01`
    const setsPage = parseReleaseResponse(releasePageSchema, await readReleaseJson(setsUrl, token, signal))
    partial = releasePageIsPartial(setsPage, setsUrl) || partial
    testSets = setsPage.value.slice(0, 100).map((value): EvaluationEvidence['testSets'][number] => {
      const set = parseReleaseResponse(testSetSchema, value)
      return {
        id: set.id, displayName: set.displayName,
        state: set.state === 'Active' || set.state === 'Inactive' ? set.state : 'Unknown',
        totalTestCases: set.totalTestCases ?? null,
      }
    })
    if (new Set(testSets.map(set => set.id.toLowerCase())).size !== testSets.length) {
      throw new ReleaseEvidenceError(502, 'Evaluation evidence contained duplicate test sets.')
    }
    // The documented list API has no test-set filter. Filter only within the
    // returned bounded evidence and keep the source truncation flag.
    if (query.testSetId) {
      const selectedTestSet = query.testSetId.toLowerCase()
      runs = runs.filter(run => run.testSetId.toLowerCase() === selectedTestSet)
    }
  }
  partial ||= runs.some(run => run.partial)
  return {
    status: partial ? 'partial' : 'available',
    environmentId: environment.id, botId: query.botId, preview: true,
    retrievedAt: new Date().toISOString(), testSets, runs,
    notice: `${partial ? 'Partial evidence: bounded lists or incomplete test case results. ' : ''}Preview API evidence for the selected environment and agent only. Completed runs are not automatically passing evaluations. Unknown or missing graders remain unverified; no prompts, conversations, connections, or grader explanations are returned.`,
  }
}
