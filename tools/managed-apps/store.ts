import { constants } from 'node:fs'
import { lstat, open, readdir, rm, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  ManagedAppDetailSchema, ManagedAppScopeSchema, type ManagedAppDetail, type ManagedAppScope,
} from '../../src/lib/managed-apps/contracts'
import { sourceRevision } from '../../src/lib/managed-apps/protocol'
import { IMMUTABLE_BUILD_IMAGE, type WorkerConfig, WorkerError } from './config'
import { atomicWrite, privateDirectory, readRegularFile } from './files'

const StateSchema = z.object({
  version: z.literal(1), scope: ManagedAppScopeSchema, buildImage: z.string().regex(IMMUTABLE_BUILD_IMAGE),
  apps: z.array(ManagedAppDetailSchema).max(100),
  generationClaims: z.array(z.uuid()).max(100).default([]),
}).strict()
const IN_FLIGHT = new Set(['building', 'creating', 'deploying'])

export interface AuditEntry {
  appId: string
  attemptId: string | null
  event: 'generation_requested' | 'saved' | 'preflight_requested' | 'build_requested' | 'create_requested' | 'deploy_requested' | 'outcome' | 'recovered'
  status: ManagedAppDetail['status'] | 'generating'
  providerAppId: string | null
}

export class WorkerStore {
  private readonly records = new Map<string, ManagedAppDetail>()
  private readonly generationClaims = new Set<string>()
  private lock: FileHandle | null = null
  private unhealthy = false
  private queue: Promise<unknown> = Promise.resolve()
  private writes: Promise<unknown> = Promise.resolve()
  constructor(private readonly config: WorkerConfig) {}

  get scope(): ManagedAppScope { return this.config.scope }
  private get statePath() { return join(this.config.dataDir, 'state.json') }
  private get lockPath() { return join(this.config.dataDir, 'worker.lock') }

  async initialize() {
    await privateDirectory(this.config.dataDir)
    try { this.lock = await open(this.lockPath, 'wx', 0o600) } catch {
      throw new WorkerError('worker_locked')
    }
    try {
      await this.lock.writeFile(JSON.stringify({ pid: process.pid }))
      await this.lock.sync()
      const names = await readdir(this.config.dataDir)
      if (names.includes('state.json')) {
        const state = StateSchema.parse(JSON.parse(
          (await readRegularFile(this.statePath, 64 * 1024 * 1024)).toString('utf8'),
        ))
        if (JSON.stringify(state.scope) !== JSON.stringify(this.scope)
          || state.buildImage !== this.config.buildImage) throw new WorkerError('enrollment_mismatch')
        for (const id of state.generationClaims) {
          if (this.generationClaims.has(id)) throw new WorkerError('invalid_storage')
          this.generationClaims.add(id)
        }
        for (const app of state.apps) {
          if (app.environmentId !== this.scope.environmentId || sourceRevision(app.source) !== app.revision
            || this.records.has(app.id)) throw new WorkerError('invalid_storage')
          this.records.set(app.id, app)
        }
        if (new Set([...this.records.keys(), ...this.generationClaims]).size > 100) {
          throw new WorkerError('invalid_storage')
        }
      } else {
        if (names.some(name => name !== 'worker.lock')) throw new WorkerError('invalid_storage')
        await this.persist()
      }
      for (const app of this.records.values()) {
        if (!IN_FLIGHT.has(app.status)) continue
        await this.audit({
          appId: app.id, attemptId: null, event: 'recovered', status: 'unknown', providerAppId: app.appId,
        })
        await this.put({
          ...app, status: 'unknown', failureCode: 'worker_restarted', launchUrl: null,
          updatedAt: new Date().toISOString(),
        })
      }
    } catch {
      await this.close()
      throw new WorkerError('storage_failed')
    }
  }

  checkHealthy() {
    if (this.unhealthy) throw new WorkerError('storage_failed')
  }

  async exclusive<T>(action: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(() => { this.checkHealthy(); return action() })
    this.queue = pending.catch(() => undefined)
    return pending
  }

  list(): ManagedAppDetail[] {
    this.checkHealthy()
    return [...this.records.values()].map(app => structuredClone(app))
  }

  get(id: string): ManagedAppDetail {
    this.checkHealthy()
    const app = this.records.get(id)
    if (!app) throw new WorkerError('app_not_found', 404)
    return structuredClone(app)
  }

  requireCapacity(id: string) {
    this.checkHealthy()
    if (!this.records.has(id) && !this.generationClaims.has(id)
      && new Set([...this.records.keys(), ...this.generationClaims]).size >= 100) {
      throw new WorkerError('retention_limit', 409)
    }
  }

  async claimGeneration(id: string) {
    const pending = this.writes.then(async () => {
      this.checkHealthy()
      if (this.generationClaims.has(id) || this.records.has(id)) {
        throw new WorkerError('generation_already_started', 409)
      }
      this.requireCapacity(id)
      await this.audit({
        appId: id, attemptId: null, event: 'generation_requested', status: 'generating', providerAppId: null,
      })
      const next = [...this.generationClaims, id]
      await this.persist([...this.records.values()], next)
      this.generationClaims.add(id)
    })
    this.writes = pending.catch(() => undefined)
    await pending
  }

  async put(app: ManagedAppDetail) {
    const pending = this.writes.then(async () => {
      this.requireCapacity(app.id)
      const validated = ManagedAppDetailSchema.parse(app)
      const next = new Map(this.records)
      next.set(app.id, validated)
      await this.persist([...next.values()])
      this.records.set(app.id, validated)
    })
    this.writes = pending.catch(() => undefined)
    return pending
  }

  private async persist(apps = [...this.records.values()], generationClaims = [...this.generationClaims]) {
    try {
      await atomicWrite(this.statePath, JSON.stringify({
        version: 1, scope: this.scope, buildImage: this.config.buildImage, apps, generationClaims,
      }))
    } catch {
      this.unhealthy = true
      throw new WorkerError('storage_failed')
    }
  }

  async audit(entry: AuditEntry) {
    this.checkHealthy()
    try {
      const path = join(this.config.dataDir, 'audit.jsonl')
      try {
        const existing = await lstat(path)
        if (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1) throw new Error('Unsafe audit file')
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
      }
      const file = await open(path, constants.O_CREAT | constants.O_WRONLY | constants.O_APPEND
        | (constants.O_NOFOLLOW ?? 0), 0o600)
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('Unsafe audit file')
        await file.writeFile(`${JSON.stringify({ ...entry, scope: this.scope, at: new Date().toISOString() })}\n`)
        await file.sync()
      } finally { await file.close() }
    } catch {
      this.unhealthy = true
      throw new WorkerError('storage_failed')
    }
  }

  async flagPostAuditFailure(id: string) {
    const app = this.records.get(id)
    if (!app || app.status !== 'deployed') return
    const flagged: ManagedAppDetail = {
      ...app, failureCode: 'storage_failed', updatedAt: new Date().toISOString(),
    }
    const pending = this.writes.then(async () => {
      const next = new Map(this.records)
      next.set(id, flagged)
      await this.persist([...next.values()])
      this.records.set(id, flagged)
    })
    this.writes = pending.catch(() => undefined)
    await pending
  }

  async close() {
    await this.queue
    await this.writes
    if (!this.lock) return
    await this.lock.close()
    this.lock = null
    await rm(this.lockPath)
  }
}
