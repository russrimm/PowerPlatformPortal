import { join, resolve } from 'node:path'
import { z } from 'zod'
import { MANAGED_APPS_CLI_VERSION, validateManagedAppLaunchUrl } from '../../src/lib/managed-apps/contracts'
import { type WorkerConfig, WorkerError, type WorkerEnvironment } from './config'
import { atomicWrite, readRegularFile } from './files'
import { cliEnvironment, type ProcessTransport, runProcess } from './process'

const IdSchema = z.uuid()
const CreateResultSchema = z.object({ appId: IdSchema, repoType: z.literal('none'), appDir: z.string() })
const ConfigSchema = z.object({
  version: z.literal('0.0').optional(),
  appId: IdSchema,
  environmentId: z.uuid(),
  repoType: z.literal('none'),
  cloud: z.literal('public'),
  buildPath: z.literal('./dist'),
  buildCommand: z.literal('npm run build'),
  buildEntryPoint: z.literal('index.html'),
  hasCustomMiddleTier: z.literal(false).optional(),
  connectionReferences: z.record(z.string(), z.unknown()).refine(value => Object.keys(value).length === 0).optional(),
}).refine(value => !('functions' in value))

export function trustedAppConfig(appId: string, config: WorkerConfig) {
  return {
    version: '0.0', appId, environmentId: config.scope.environmentId, repoType: 'none',
    cloud: 'public', buildPath: './dist', buildCommand: 'npm run build',
    buildEntryPoint: 'index.html', hasCustomMiddleTier: false,
  }
}

export class ManagedAppsCli {
  constructor(
    private readonly config: WorkerConfig,
    private readonly transport: ProcessTransport = runProcess,
    private readonly environment: WorkerEnvironment = process.env,
  ) {}

  private async command(args: string[], cwd = this.config.dataDir) {
    return this.transport({
      executable: process.execPath, args: [this.config.cliPath, ...args], cwd,
      env: cliEnvironment(this.environment),
      timeoutMs: args[0] === '--version' || args[0] === 'auth' ? 8000
        : args.includes('deploy') ? 15 * 60_000 : 120_000,
    })
  }

  async assertIdentity() {
    try {
      const version = await this.command(['--version'])
      if (version.stdout.trim() !== MANAGED_APPS_CLI_VERSION) throw new WorkerError('cli_signin_required')
      const result = await this.command(['auth', 'status', '--non-interactive', '--json'])
      const status = z.object({
        signedIn: z.boolean(),
        activeAccount: z.object({ homeAccountId: z.string() }).nullable(),
      }).safeParse(JSON.parse(result.stdout))
      if (!status.success || !status.data.signedIn || !status.data.activeAccount) {
        throw new WorkerError('cli_signin_required')
      }
      const expected = `${this.config.scope.userId}.${this.config.scope.tenantId}`
      if (status.data.activeAccount.homeAccountId.toLowerCase() !== expected) {
        throw new WorkerError('cli_identity_mismatch')
      }
    } catch (error) {
      if (error instanceof WorkerError && error.code === 'cli_identity_mismatch') throw error
      throw new WorkerError('cli_signin_required')
    }
  }

  async create(directory: string, displayName: string): Promise<string> {
    const result = await this.command([
      'app', 'create', directory, '--display-name', displayName, '--repo', 'none',
      '--environment-id', this.config.scope.environmentId, '--cloud', 'public',
      '--build-path', './dist', '--build-command', 'npm run build',
      '--build-entry-point', 'index.html', '--non-interactive', '--json',
    ])
    const parsed = CreateResultSchema.safeParse(JSON.parse(result.stdout))
    if (!parsed.success || resolve(parsed.data.appDir) !== resolve(directory)) {
      throw new WorkerError('invalid_cli_result')
    }
    return parsed.data.appId
  }

  async verifyCreatedConfig(directory: string, appId: string) {
    const path = join(directory, 'ms.config.json')
    const raw: unknown = JSON.parse((await readRegularFile(path, 64 * 1024)).toString('utf8'))
    const config = ConfigSchema.safeParse(raw)
    if (!config.success || config.data.appId !== appId
      || config.data.environmentId.toLowerCase() !== this.config.scope.environmentId
      || typeof raw !== 'object' || raw === null
      || ['functions', 'data', 'db', 'repositoryId', 'externalRepoUrl'].some(key => key in raw)) {
      throw new WorkerError('invalid_cli_result')
    }
    // The downloaded template is not a trusted execution/configuration surface.
    await atomicWrite(path, JSON.stringify(trustedAppConfig(appId, this.config)))
  }

  async recoverCreatedId(directory: string): Promise<string | null> {
    try {
      const value = ConfigSchema.safeParse(JSON.parse(
        (await readRegularFile(join(directory, 'ms.config.json'), 64 * 1024)).toString('utf8'),
      ))
      return value.success && value.data.environmentId.toLowerCase() === this.config.scope.environmentId
        ? value.data.appId : null
    } catch { return null }
  }

  async deploy(directory: string, artifact: string, appId: string): Promise<string> {
    const result = await this.command(
      ['app', 'deploy', '--artifact', artifact, '--non-interactive', '--json'], directory,
    )
    const parsed = z.object({
      appId: IdSchema, repoType: z.literal('none'), appPlayUri: z.string(),
    }).safeParse(JSON.parse(result.stdout))
    if (!parsed.success || parsed.data.appId !== appId) throw new WorkerError('invalid_cli_result')
    return validateManagedAppLaunchUrl(parsed.data.appPlayUri, this.config.playerOrigin)
  }
}
