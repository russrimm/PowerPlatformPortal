/**
 * Where an AI request, and the signed-in user's Entra token with it, may go.
 *
 * `AZURE_ENDPOINT` is administrator configuration, but it decides which host
 * receives a delegated Cognitive Services token plus flow, solution and agent
 * content. It is therefore validated here before any token is requested:
 * HTTPS only, an Azure OpenAI, Cognitive Services or Foundry account host, no
 * embedded credentials, port, fragment, IP literal or look-alike. There is no
 * default endpoint, so an unset value means "AI is not configured" and nothing
 * is sent. GitHub Models is a different credential (`GITHUB_AI_PAT`) and a
 * different host list; the two never mix.
 */

/** One DNS label, then an Azure AI account suffix. Public cloud only, like the rest of the portal. */
const AZURE_AI_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)$/

/** The hosts GitHub Models is served from. A personal access token goes only to these. */
const GITHUB_MODELS_HOSTS = new Set(['models.github.ai', 'models.inference.ai.azure.com'])

export type AiEndpointProblem = 'not_configured' | 'invalid_endpoint'

/** Thrown before any token is requested. The message is fixed and safe to show; it never echoes the configured value. */
export class AiEndpointError extends Error {
  readonly status = 503

  constructor(readonly code: AiEndpointProblem, message: string) {
    super(message)
    this.name = 'AiEndpointError'
  }
}

function parseHttpsUrl(raw: string | null | undefined): URL | null {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 2048) return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash ? url : null
}

/** True for an `https` URL on an Azure OpenAI, Cognitive Services or Foundry account host. */
export function isAzureAiUrl(raw: string | null | undefined): boolean {
  const url = parseHttpsUrl(raw)
  return url !== null && AZURE_AI_HOST.test(url.hostname)
}

/**
 * The configured `AZURE_ENDPOINT`, validated. Call before acquiring a token.
 * Unset is "not configured"; anything that is not an Azure AI account host is refused.
 */
export function requireAzureAiEndpoint(raw: string | null | undefined = process.env.AZURE_ENDPOINT): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new AiEndpointError('not_configured', 'AI is not configured. Set AZURE_ENDPOINT and AZURE_AI_DEPLOYMENT to an Azure OpenAI, Cognitive Services or Foundry endpoint.')
  }
  if (!isAzureAiUrl(raw)) {
    throw new AiEndpointError('invalid_endpoint', 'AZURE_ENDPOINT must be an https Azure OpenAI, Cognitive Services or Foundry account URL (*.openai.azure.com, *.cognitiveservices.azure.com or *.services.ai.azure.com). No request was sent.')
  }
  return raw.trim()
}

/** Re-checks a URL built from the endpoint, immediately before it is fetched with a token. */
export function assertAzureAiUrl(url: string): string {
  if (!isAzureAiUrl(url)) {
    throw new AiEndpointError('invalid_endpoint', 'The AI request URL is not an Azure AI account URL. No request was sent.')
  }
  return url
}

/** The GitHub Models endpoint for `GITHUB_AI_PAT`. A token for another host is never attached. */
export function requireGithubModelsEndpoint(raw: string): string {
  const url = parseHttpsUrl(raw)
  if (!url || !GITHUB_MODELS_HOSTS.has(url.hostname)) {
    throw new AiEndpointError('invalid_endpoint', 'GITHUB_AI_ENDPOINT must be an https GitHub Models URL (models.github.ai or models.inference.ai.azure.com). No request was sent.')
  }
  return url.href
}
