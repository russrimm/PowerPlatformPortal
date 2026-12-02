/**
 * Reads the JSON body of a failed response without throwing, so a page can keep
 * the server's flags and codes for `resolveAccessState`. An empty, non-JSON or
 * non-object body reads as `{}`.
 */
export async function readFailureBody(response: Response): Promise<Record<string, unknown>> {
  try {
    const text = await response.text()
    if (!text) return {}
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
