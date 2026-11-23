import 'server-only'
import { z } from 'zod'
import { ManagedAppScopeSchema, type ManagedAppsSetupState } from './contracts'

export class ManagedAppsError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super('Managed Apps could not complete the request.')
    this.name = 'ManagedAppsError'
  }
}

export const MANAGED_APPS_WORKER_SETTINGS = [
  'MANAGED_APPS_WORKER_URL', 'MANAGED_APPS_WORKER_SECRET', 'MANAGED_APPS_TENANT_ID',
  'MANAGED_APPS_USER_ID', 'MANAGED_APPS_ENVIRONMENT_ID', 'MANAGED_APPS_PLAYER_ORIGIN',
] as const
export const MANAGED_APPS_GENERATION_SETTINGS = ['MANAGED_APPS_AI_ENDPOINT', 'MANAGED_APPS_AI_MODEL'] as const

function parseWorkerUrl(raw: string | undefined): URL | null {
  let url: URL
  try { url = new URL(raw ?? '') } catch { return null }
  const localDevelopment = process.env.NODE_ENV !== 'production'
    && url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)
  return (!localDevelopment && url.protocol !== 'https:')
    || url.username || url.password || url.search || url.hash || url.pathname !== '/' ? null : url
}

function parsePlayerOrigin(raw: string | undefined): URL | null {
  let player: URL
  try { player = new URL(raw ?? '') } catch { return null }
  return player.protocol !== 'https:' || player.username || player.password
    || player.search || player.hash || player.pathname !== '/' ? null : player
}

const secretSchema = z.string().regex(/^[a-fA-F0-9]{64}$/)

export function getManagedAppsConfig() {
  const rawUrl = process.env.MANAGED_APPS_WORKER_URL
  if (!rawUrl) return null
  const url = parseWorkerUrl(rawUrl)
  const player = parsePlayerOrigin(process.env.MANAGED_APPS_PLAYER_ORIGIN)
  if (!url || !player) throw new ManagedAppsError('invalid_worker_configuration', 503)
  const scope = ManagedAppScopeSchema.safeParse({
    tenantId: process.env.MANAGED_APPS_TENANT_ID,
    userId: process.env.MANAGED_APPS_USER_ID,
    environmentId: process.env.MANAGED_APPS_ENVIRONMENT_ID,
  })
  const secret = secretSchema.safeParse(process.env.MANAGED_APPS_WORKER_SECRET)
  if (!scope.success || !secret.success) throw new ManagedAppsError('invalid_worker_configuration', 503)
  return {
    url: url.origin,
    playerOrigin: player.origin,
    secret: secret.data,
    scope: {
      tenantId: scope.data.tenantId.toLowerCase(),
      userId: scope.data.userId.toLowerCase(),
      environmentId: scope.data.environmentId.toLowerCase(),
    },
  }
}

function setupArea(
  settings: readonly string[], isInvalid: (name: string) => boolean,
): { state: ManagedAppsSetupState; missing?: string[]; invalid?: string[] } {
  const missing = settings.filter(name => !process.env[name]?.trim())
  if (missing.length === settings.length) return { state: 'not_configured', missing }
  if (missing.length) return { state: 'incomplete', missing }
  const invalid = settings.filter(isInvalid)
  return invalid.length ? { state: 'invalid', invalid } : { state: 'configured' }
}

// Reports setting names and states only, never values. Callers decide who may see names.
export function inspectManagedAppsSetup() {
  const worker = setupArea(MANAGED_APPS_WORKER_SETTINGS, name => {
    const value = process.env[name]
    switch (name) {
      case 'MANAGED_APPS_WORKER_URL': return !parseWorkerUrl(value)
      case 'MANAGED_APPS_PLAYER_ORIGIN': return !parsePlayerOrigin(value)
      case 'MANAGED_APPS_WORKER_SECRET': return !secretSchema.safeParse(value).success
      default: return !z.uuid().safeParse(value).success
    }
  })
  const generation = setupArea(MANAGED_APPS_GENERATION_SETTINGS, name => name === 'MANAGED_APPS_AI_MODEL'
    ? !parseGenerationModel(process.env[name]) : !parseGenerationEndpoint(process.env[name]))
  return { worker, generation }
}

const generationModelPattern = /^[a-zA-Z0-9._-]{1,128}$/

function parseGenerationModel(model: string | undefined): string | null {
  return model && generationModelPattern.test(model) ? model : null
}

// A full, administrator-configured OpenAI v1 endpoint. No arbitrary token destinations.
function parseGenerationEndpoint(raw: string | undefined): URL | null {
  let endpoint: URL
  try { endpoint = new URL(raw ?? '') } catch { return null }
  return endpoint.protocol !== 'https:' || endpoint.username || endpoint.password
    || endpoint.port || endpoint.search || endpoint.hash
    || !/^[a-z0-9-]+\.(openai\.azure\.com|services\.ai\.azure\.com)$/.test(endpoint.hostname)
    || endpoint.pathname !== '/openai/v1/chat/completions' ? null : endpoint
}

export function getManagedAppsGenerationConfig() {
  const raw = process.env.MANAGED_APPS_AI_ENDPOINT
  const model = parseGenerationModel(process.env.MANAGED_APPS_AI_MODEL)
  if (!raw && !process.env.MANAGED_APPS_AI_MODEL) return null
  const endpoint = parseGenerationEndpoint(raw)
  if (!endpoint || !model) throw new ManagedAppsError('invalid_generation_configuration', 503)
  return { endpoint: endpoint.href, model }
}
