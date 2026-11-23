import 'server-only'

import {
  classifyDataverseSolutionError,
  type ClassifiedDataverseError,
} from './solution-metadata'

/**
 * Reduce a failed Dataverse write to a safe classification. The upstream body can
 * contain record names and stack text, so only a classified kind, Dataverse's own
 * error code and, for a deploy, the logical names of missing connection references
 * leave the server.
 */
export async function readDataverseWriteError(response: Response): Promise<ClassifiedDataverseError> {
  const text = await response.text().catch(() => '')
  try {
    return classifyDataverseSolutionError(JSON.parse(text))
  } catch {
    return { kind: 'unknown' }
  }
}
