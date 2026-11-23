import 'server-only'

import { isUpstreamTimeoutError } from '@/lib/fetchWithTimeout'

import {
  buildDataverseUrl,
  DataverseReadError,
  dataverseGet,
  dataverseGetAllPages,
} from './dataverseRead.server'
import {
  asBoolean,
  asString,
  holdingSolutionUniqueName,
  normalizeDependencyRow,
  normalizeSolutionHistoryRow,
  normalizeSolutionRow,
  SOLUTION_CORE_COLUMNS,
  SOLUTION_DETAIL_COLUMNS,
  SOLUTION_HISTORY_COLUMNS,
  SOLUTION_PARENT_EXPAND,
  SOLUTION_PUBLISHER_EXPAND,
  SOLUTION_UNIQUE_NAME_RE,
  SOLUTION_USER_EXPAND,
  type DataverseRow,
  type SolutionDependency,
  type SolutionDetails,
  type SolutionHistoryEntry,
  type SolutionPatchSummary,
  type SolutionSection,
  type StagedUpgradeSummary,
} from './solution-metadata'

const HISTORY_LIMIT = 10
const MAX_DEPENDENCIES = 500
const DEPENDENCY_TIMEOUT_MS = 60_000
const PATCH_PAGE_CAP = 3

export interface LoadSolutionDetailsInput {
  instanceUrl: string
  token: string
  solutionId: string
  includeDependencies: boolean
}

function failedSection<T>(label: string, error: unknown): SolutionSection<T> {
  if (isUpstreamTimeoutError(error)) return { status: 'failed', error: `${label} timed out.` }
  if (error instanceof DataverseReadError) {
    if (error.status === 401 || error.status === 403) return { status: 'failed', error: `You do not have permission to read ${label.toLowerCase()}.` }
    if (error.status === 404) return { status: 'failed', error: `${label} is not available in this environment.` }
  }
  return { status: 'failed', error: `${label} could not be loaded.` }
}

async function fetchSolutionRow(
  instanceUrl: string,
  token: string,
  solutionId: string,
): Promise<{ row: DataverseRow; limited: boolean }> {
  const expand = [
    SOLUTION_PUBLISHER_EXPAND,
    SOLUTION_USER_EXPAND('createdby'),
    SOLUTION_USER_EXPAND('modifiedby'),
    SOLUTION_PARENT_EXPAND,
  ].join(',')
  const resource = `solutions(${solutionId})`
  try {
    const row = await dataverseGet<DataverseRow>(
      buildDataverseUrl(instanceUrl, resource, { $select: SOLUTION_DETAIL_COLUMNS.join(','), $expand: expand }),
      token,
    )
    return { row, limited: false }
  } catch (error) {
    // An older organization can reject a newer column; keep showing what it does expose.
    if (!(error instanceof DataverseReadError) || error.status !== 400) throw error
    const row = await dataverseGet<DataverseRow>(
      buildDataverseUrl(instanceUrl, resource, { $select: SOLUTION_CORE_COLUMNS.join(','), $expand: expand }),
      token,
    )
    return { row, limited: true }
  }
}

async function loadPatches(instanceUrl: string, token: string, solutionId: string): Promise<SolutionSection<SolutionPatchSummary[]>> {
  try {
    const { rows, truncated } = await dataverseGetAllPages(
      buildDataverseUrl(instanceUrl, 'solutions', {
        $select: 'solutionid,uniquename,friendlyname,version,ismanaged,createdon,modifiedon',
        $filter: `_parentsolutionid_value eq ${solutionId}`,
        $orderby: 'createdon desc',
      }),
      token,
      { maxPages: PATCH_PAGE_CAP },
    )
    const data = rows.map<SolutionPatchSummary>((row) => ({
      id: asString(row.solutionid) ?? '',
      uniqueName: asString(row.uniquename),
      displayName: asString(row.friendlyname),
      version: asString(row.version),
      isManaged: asBoolean(row.ismanaged),
      createdOn: asString(row.createdon),
      modifiedOn: asString(row.modifiedon),
    }))
    return { status: 'ok', data, ...(truncated ? { truncated } : {}) }
  } catch (error) {
    return failedSection('Patches', error)
  }
}

async function loadStagedUpgrade(
  instanceUrl: string,
  token: string,
  uniqueName: string | undefined,
): Promise<SolutionSection<StagedUpgradeSummary | null>> {
  if (!uniqueName || !SOLUTION_UNIQUE_NAME_RE.test(uniqueName)) return { status: 'skipped', data: null }
  try {
    const holdingName = holdingSolutionUniqueName(uniqueName)
    const json = await dataverseGet<{ value?: DataverseRow[] }>(
      buildDataverseUrl(instanceUrl, 'solutions', {
        $select: 'solutionid,uniquename,friendlyname,version,createdon',
        $filter: `uniquename eq '${holdingName}'`,
        $top: '1',
      }),
      token,
    )
    const row = json.value?.[0]
    if (!row) return { status: 'ok', data: null }
    return {
      status: 'ok',
      data: {
        id: asString(row.solutionid) ?? '',
        uniqueName: asString(row.uniquename) ?? holdingName,
        displayName: asString(row.friendlyname),
        version: asString(row.version),
        createdOn: asString(row.createdon),
      },
    }
  } catch (error) {
    return failedSection('Staged upgrade', error)
  }
}

async function loadHistory(instanceUrl: string, token: string, solutionId: string): Promise<SolutionSection<SolutionHistoryEntry[]>> {
  try {
    const json = await dataverseGet<{ value?: DataverseRow[]; '@odata.nextLink'?: string }>(
      buildDataverseUrl(instanceUrl, 'msdyn_solutionhistories', {
        $select: SOLUTION_HISTORY_COLUMNS.join(','),
        $filter: `msdyn_solutionid eq '${solutionId}'`,
        $orderby: 'msdyn_starttime desc',
        $top: String(HISTORY_LIMIT),
      }),
      token,
    )
    const data = (json.value ?? []).map(normalizeSolutionHistoryRow)
    return { status: 'ok', data, ...(data.length >= HISTORY_LIMIT ? { truncated: true } : {}) }
  } catch (error) {
    return failedSection('Solution history', error)
  }
}

async function loadDependencies(
  instanceUrl: string,
  token: string,
  uniqueName: string | undefined,
): Promise<SolutionSection<SolutionDependency[]>> {
  if (!uniqueName || !SOLUTION_UNIQUE_NAME_RE.test(uniqueName)) {
    return { status: 'failed', error: 'Dependencies cannot be checked without a valid solution unique name.' }
  }
  try {
    const json = await dataverseGet<{ value?: DataverseRow[] }>(
      buildDataverseUrl(instanceUrl, `RetrieveMissingDependencies(SolutionUniqueName='${uniqueName}')`),
      token,
      { timeoutMs: DEPENDENCY_TIMEOUT_MS },
    )
    const rows = json.value ?? []
    return {
      status: 'ok',
      data: rows.slice(0, MAX_DEPENDENCIES).map(normalizeDependencyRow),
      ...(rows.length > MAX_DEPENDENCIES ? { truncated: true } : {}),
    }
  } catch (error) {
    return failedSection('Dependencies', error)
  }
}

/**
 * Read one solution's metadata. The solution row is required, so its failure
 * rejects the call; every supporting section reports its own outcome so one
 * unreadable table never hides the rest or looks like an empty result.
 */
export async function loadSolutionDetails(input: LoadSolutionDetailsInput): Promise<SolutionDetails> {
  const { instanceUrl, token, solutionId, includeDependencies } = input
  const { row, limited } = await fetchSolutionRow(instanceUrl, token, solutionId)
  const solution = normalizeSolutionRow(row, solutionId)

  const [patches, stagedUpgrade, history, dependencies] = await Promise.all([
    loadPatches(instanceUrl, token, solutionId),
    loadStagedUpgrade(instanceUrl, token, solution.uniqueName),
    loadHistory(instanceUrl, token, solutionId),
    includeDependencies
      ? loadDependencies(instanceUrl, token, solution.uniqueName)
      : Promise.resolve<SolutionSection<SolutionDependency[]>>({ status: 'skipped' }),
  ])

  return {
    solutionId,
    generatedAt: new Date().toISOString(),
    solution,
    metadataLimited: limited,
    patches,
    stagedUpgrade,
    history,
    dependencies,
  }
}
