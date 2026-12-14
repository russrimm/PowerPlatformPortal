import 'server-only'
import { asString, normalizeSolutionRow } from '@/lib/power-platform/solution-metadata'
import { getAll, get, url, type Reader } from './live-metadata.server'
import type { CatalogSolution } from '@/lib/schemas/solutionAnalysis'

/**
 * Read-only solution list for the picker: friendly and unique name, publisher,
 * version, managed state, installed and modified dates, and (best effort) a
 * component count per solution.
 *
 * Calls: GET solutions?$select=...&$expand=publisherid(...), and one FetchXML
 * aggregate GET on solutioncomponents. The aggregate can be refused by
 * Dataverse on very large environments; counts are then reported as
 * unavailable, never as zero.
 */

const SELECT = 'solutionid,uniquename,friendlyname,version,ismanaged,installedon,modifiedon,_publisherid_value'
const EXPAND = 'publisherid($select=friendlyname,uniquename,customizationprefix)'
const FILTER = '(isvisible eq true) and (solutiontype ne 2)'
const MAX_SOLUTIONS = 5_000

const COUNT_FETCH =
  '<fetch aggregate="true"><entity name="solutioncomponent"><attribute name="solutionid" groupby="true" alias="s" /><attribute name="solutioncomponentid" aggregate="count" alias="n" /></entity></fetch>'

export async function readSolutionCatalog(reader: Reader): Promise<{
  solutions: CatalogSolution[]
  complete: boolean
  componentCounts: 'ok' | 'unavailable'
}> {
  const { rows, truncated } = await getAll(reader, url(reader.origin, 'solutions', {
    $select: SELECT, $expand: EXPAND, $filter: FILTER, $orderby: 'friendlyname asc',
  }))

  let counts: Map<string, number> | null = null
  try {
    const aggregate = await get<{ value?: Record<string, unknown>[] }>(reader, url(reader.origin, 'solutioncomponents', { fetchXml: COUNT_FETCH }), { timeoutMs: 45_000 })
    counts = new Map()
    for (const row of aggregate.value ?? []) {
      const id = String(row.s ?? '').replace(/[{}]/g, '').toLowerCase()
      const n = Number(row.n)
      if (id && Number.isFinite(n)) counts.set(id, n)
    }
  } catch {
    counts = null
  }

  const solutions = rows.slice(0, MAX_SOLUTIONS).map((row): CatalogSolution => {
    const solution = normalizeSolutionRow(row)
    const id = solution.solutionId.toLowerCase()
    return {
      solutionId: solution.solutionId,
      uniqueName: solution.uniqueName ?? '',
      displayName: solution.displayName ?? solution.uniqueName ?? '',
      version: solution.version ?? '',
      managed: solution.isManaged === true,
      publisher: solution.publisher?.displayName ?? solution.publisher?.uniqueName,
      publisherPrefix: solution.publisher?.prefix,
      installedOn: asString(row.installedon),
      modifiedOn: asString(row.modifiedon),
      ...(counts ? { componentCount: counts.get(id) ?? 0 } : {}),
    }
  }).filter((solution) => /^[0-9a-f-]{36}$/i.test(solution.solutionId) && solution.uniqueName)

  return { solutions, complete: !truncated && rows.length <= MAX_SOLUTIONS, componentCounts: counts ? 'ok' : 'unavailable' }
}
