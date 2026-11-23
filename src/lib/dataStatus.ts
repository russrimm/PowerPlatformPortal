/** Only transport metadata, never upstream exception text, belongs in read-status messages. */
export function describeDataError(error: unknown, source: string): string {
  if (typeof error === 'object' && error !== null) {
    if ('consentRequired' in error && error.consentRequired === true) {
      return `${source}: delegated consent is required. Sign in again after access is approved.`
    }
    const status = 'status' in error ? error.status : 'statusCode' in error ? error.statusCode
      : 'name' in error && error.name === 'DelegatedAuthError' ? 401 : undefined
    if (status === 401) return `${source}: a valid sign-in is required. Sign in again to continue.`
    if (status === 403) return `${source}: unavailable with your current access.`
    if (status === 429) return `${source}: temporarily rate limited. Wait before trying again.`
    if (status === 0) return `${source}: could not be reached. Check your connection and try again.`
  }
  return `${source}: could not be loaded. Try again.`
}
