import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  MANAGED_APPS_CLI_VERSION, MANAGED_APPS_MAX_BODY_BYTES, ManagedAppCreateSchema,
  ManagedAppGenerationClaimSchema,
  ManagedAppDeploySchema, ManagedAppScopeSchema, type ManagedApp, type ManagedAppDetail,
} from '../../src/lib/managed-apps/contracts'
import { sourceRevision, verifyWorkerSignature } from '../../src/lib/managed-apps/protocol'
import { type WorkerConfig, WorkerError } from './config'
import { type BuildSource, dockerBuild, packStaticApp } from './builder'
import { ManagedAppsCli } from './cli'
import { privateDirectory } from './files'
import { WorkerStore } from './store'

export interface WorkerRequest {
  method: string
  path: string
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

export interface WorkerResponse { status: number; body: unknown }

export function appSummary(detail: ManagedAppDetail): ManagedApp {
  const { source: _source, ...app } = detail
  return app
}

const SAFE_PREWRITE_FAILURES = new Set<ManagedApp['failureCode']>([
  'build_failed', 'cli_signin_required', 'cli_identity_mismatch',
])

export class ManagedAppsWorker {
  private active: Promise<void> | null = null
  private closing = false
  constructor(
    readonly config: WorkerConfig,
    readonly store = new WorkerStore(config),
    private readonly cli = new ManagedAppsCli(config),
    private readonly build: BuildSource = dockerBuild(config),
  ) {}

  async initialize() { await this.store.initialize() }
  async idle() { await this.active }
  async close() { this.closing = true; await this.idle(); await this.store.close() }

  async handle(request: WorkerRequest): Promise<WorkerResponse> {
    try {
      if (request.body.length > MANAGED_APPS_MAX_BODY_BYTES) throw new WorkerError('body_too_large', 413)
      const header = (name: string): string => {
        const values = Object.entries(request.headers).filter(([key]) => key.toLowerCase() === name)
        return values.length === 1 && typeof values[0][1] === 'string' ? values[0][1] : ''
      }
      const scope = ManagedAppScopeSchema.safeParse({
        tenantId: header('x-portal-tenant'), userId: header('x-portal-user'),
        environmentId: header('x-portal-environment'),
      })
      const body = request.body.toString('utf8')
      if (!scope.success || !request.body.equals(Buffer.from(body, 'utf8'))
        || !verifyWorkerSignature(this.config.secret, request.method, request.path,
          header('x-portal-timestamp'), scope.data, body, header('x-portal-signature'))) {
        throw new WorkerError('invalid_signature', 401)
      }
      if (scope.data.tenantId !== this.config.scope.tenantId || scope.data.userId !== this.config.scope.userId
        || scope.data.environmentId !== this.config.scope.environmentId) throw new WorkerError('wrong_scope', 403)
      this.store.checkHealthy()
      if (this.closing) throw new WorkerError('worker_stopping')
      if (request.method === 'GET' && body !== '') throw new WorkerError('invalid_request', 400)
      if (request.method === 'GET' && request.path === '/v1/config') {
        let signedIn = false
        try { await this.cli.assertIdentity(); signedIn = true } catch { /* Cached identity is not live authorization. */ }
        return { status: 200, body: {
          environmentId: this.config.scope.environmentId, environmentName: this.config.environmentName,
          cliVersion: MANAGED_APPS_CLI_VERSION, signedIn,
        } }
      }
      if (request.method === 'GET' && request.path === '/v1/apps') {
        return { status: 200, body: { apps: this.store.list().map(appSummary) } }
      }
      if (request.method === 'POST' && header('content-type').split(';')[0] !== 'application/json') {
        throw new WorkerError('invalid_request', 400)
      }
      if (request.method === 'POST' && request.path === '/v1/generation-claims') {
        const input = ManagedAppGenerationClaimSchema.safeParse(this.parse(body))
        if (!input.success) throw new WorkerError('invalid_request', 400)
        await this.store.claimGeneration(input.data.requestId)
        return { status: 201, body: input.data }
      }
      if (request.method === 'POST' && request.path === '/v1/apps') {
        const input = ManagedAppCreateSchema.safeParse(this.parse(body))
        if (!input.success) throw new WorkerError('invalid_request', 400)
        return await this.store.exclusive(async () => {
          const revision = sourceRevision(input.data.source)
          const existing = this.store.list().find(app => app.id === input.data.requestId)
          if (existing) {
            if (existing.revision !== revision) throw new WorkerError('request_conflict', 409)
            return { status: 200, body: existing }
          }
          this.store.requireCapacity(input.data.requestId)
          const now = new Date().toISOString()
          const detail: ManagedAppDetail = {
            id: input.data.requestId, displayName: input.data.source.displayName,
            description: input.data.source.description, source: input.data.source,
            environmentId: this.config.scope.environmentId, revision, status: 'ready',
            createdAt: now, updatedAt: now, appId: null, launchUrl: null, failureCode: null,
          }
          if (Buffer.byteLength(JSON.stringify(detail)) > MANAGED_APPS_MAX_BODY_BYTES - 4096) {
            throw new WorkerError('body_too_large', 413)
          }
          await this.store.audit({
            appId: detail.id, attemptId: null, event: 'saved', status: 'ready', providerAppId: null,
          })
          await this.store.put(detail)
          return { status: 201, body: detail }
        })
      }
      const match = /^\/v1\/apps\/([a-fA-F0-9-]{36})(\/deploy)?$/.exec(request.path)
      if (match && request.method === 'GET' && !match[2]) {
        return { status: 200, body: this.store.get(match[1]) }
      }
      if (match && request.method === 'POST' && match[2]) {
        const input = ManagedAppDeploySchema.safeParse(this.parse(body))
        if (!input.success) throw new WorkerError('invalid_request', 400)
        return await this.store.exclusive(async () => {
          const app = this.store.get(match[1])
          if (app.revision !== input.data.revision) throw new WorkerError('revision_mismatch', 409)
          const eligible = app.status === 'ready'
            || (app.status === 'failed' && SAFE_PREWRITE_FAILURES.has(app.failureCode))
          if (this.active || !eligible || app.appId) {
            throw new WorkerError('deployment_conflict', 409)
          }
          const attempt = randomUUID()
          await this.store.audit({
            appId: app.id, attemptId: attempt, event: 'preflight_requested', status: app.status, providerAppId: null,
          })
          try { await this.cli.assertIdentity() } catch (error) {
            const code = error instanceof WorkerError && error.code === 'cli_identity_mismatch'
              ? 'cli_identity_mismatch' : 'cli_signin_required'
            await this.store.put({
              ...app, status: 'failed', failureCode: code, updatedAt: new Date().toISOString(),
            })
            await this.store.audit({
              appId: app.id, attemptId: attempt, event: 'outcome', status: 'failed', providerAppId: null,
            })
            throw new WorkerError(code, 409)
          }
          await this.store.audit({
            appId: app.id, attemptId: attempt, event: 'build_requested', status: 'building', providerAppId: null,
          })
          const accepted: ManagedAppDetail = { ...app, status: 'building', failureCode: null, updatedAt: new Date().toISOString() }
          await this.store.put(accepted)
          this.active = this.execute(accepted, attempt).finally(() => { this.active = null })
          return { status: 202, body: appSummary(accepted) }
        })
      }
      throw new WorkerError('not_found', 404)
    } catch (error) {
      return { status: error instanceof WorkerError ? error.status : 503,
        body: { error: 'Managed Apps request could not be completed.',
          code: error instanceof WorkerError ? error.code : 'worker_unavailable' } }
    }
  }

  private parse(body: string): unknown {
    try { return JSON.parse(body) } catch { throw new WorkerError('invalid_request', 400) }
  }

  private async execute(initial: ManagedAppDetail, attemptId: string) {
    let app = initial
    let phase: 'building' | 'creating' | 'deploying' = 'building'
    const directory = join(this.config.dataDir, app.id, attemptId)
    const createDir = join(directory, 'app')
    try {
      await privateDirectory(directory)
      const assets = await this.build(app.source, directory)
      await this.cli.assertIdentity()
      await privateDirectory(createDir)
      await this.store.audit({
        appId: app.id, attemptId, event: 'create_requested', status: 'creating', providerAppId: null,
      })
      app = { ...app, status: 'creating', updatedAt: new Date().toISOString() }
      await this.store.put(app)
      phase = 'creating'
      const appId = await this.cli.create(createDir, app.displayName)
      app = { ...app, appId, updatedAt: new Date().toISOString() }
      await this.store.put(app)
      await this.cli.verifyCreatedConfig(createDir, appId)
      const artifact = join(directory, 'app.zip')
      await packStaticApp(this.config, appId, assets, artifact)
      await this.cli.assertIdentity()
      await this.store.audit({
        appId: app.id, attemptId, event: 'deploy_requested', status: 'deploying', providerAppId: appId,
      })
      app = { ...app, status: 'deploying', updatedAt: new Date().toISOString() }
      await this.store.put(app)
      phase = 'deploying'
      const launchUrl = await this.cli.deploy(createDir, artifact, appId)
      app = { ...app, status: 'deployed', launchUrl, failureCode: null, updatedAt: new Date().toISOString() }
      await this.store.put(app)
      await this.store.audit({
        appId: app.id, attemptId, event: 'outcome', status: app.status, providerAppId: appId,
      })
    } catch (error) {
      // Persistence/audit failures poison the worker. Never roll back a durable
      // deployed outcome or allow another write because its follow-up audit failed.
      if (app.status === 'deployed') {
        try { await this.store.flagPostAuditFailure(app.id) } catch { /* Preserve the last durable outcome. */ }
        return
      }
      try {
        this.store.checkHealthy()
        const identityCode = error instanceof WorkerError
          && (error.code === 'cli_signin_required' || error.code === 'cli_identity_mismatch')
          ? error.code : 'build_failed'
        app = {
          ...app, status: phase === 'building' ? 'failed' : 'unknown', launchUrl: null,
          appId: app.appId ?? (phase === 'creating' ? await this.cli.recoverCreatedId(createDir) : null),
          failureCode: phase === 'creating' ? 'creation_unknown'
            : phase === 'deploying' ? 'deployment_unknown' : identityCode,
          updatedAt: new Date().toISOString(),
        }
        await this.store.put(app)
        await this.store.audit({
          appId: app.id, attemptId, event: 'outcome', status: app.status, providerAppId: app.appId,
        })
      } catch { /* Fail closed; startup converts interrupted writes to unknown. */ }
    }
  }
}
