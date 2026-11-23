import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { ManagedAppScopeSchema, type ManagedAppScope } from '../../src/lib/managed-apps/contracts'

export const IMMUTABLE_BUILD_IMAGE = /^(?:sha256:|[a-zA-Z0-9./:_-]+@sha256:)[a-f0-9]{64}$/
export type WorkerEnvironment = Readonly<Record<string, string | undefined>>

export interface WorkerConfig {
  secret: string
  scope: ManagedAppScope
  environmentName: string
  playerOrigin: string
  dataDir: string
  cliPath: string
  buildImage: string
  port: number
}

export class WorkerError extends Error {
  constructor(readonly code: string, readonly status = 503) {
    super(code)
  }
}

export function readWorkerConfig(env: WorkerEnvironment = process.env): WorkerConfig {
  const required = (name: string) => {
    const value = env[name]
    if (!value) throw new WorkerError('invalid_configuration')
    return value
  }
  const secret = required('MANAGED_APPS_WORKER_SECRET')
  const scope = ManagedAppScopeSchema.safeParse({
    tenantId: required('MANAGED_APPS_TENANT_ID').toLowerCase(),
    userId: required('MANAGED_APPS_USER_ID').toLowerCase(),
    environmentId: required('MANAGED_APPS_ENVIRONMENT_ID').toLowerCase(),
  })
  const dataDir = required('MANAGED_APPS_WORKER_DATA_DIR')
  const cliPath = required('MANAGED_APPS_CLI_PATH')
  const buildImage = required('MANAGED_APPS_BUILD_IMAGE')
  const environmentName = required('MANAGED_APPS_ENVIRONMENT_NAME')
  const playerOrigin = required('MANAGED_APPS_PLAYER_ORIGIN')
  const origin = z.url().safeParse(playerOrigin)
  const player = origin.success ? new URL(playerOrigin) : undefined
  const port = Number(env.MANAGED_APPS_WORKER_PORT ?? '4319')
  if (!/^[a-fA-F0-9]{64}$/.test(secret) || !scope.success || !isAbsolute(dataDir)
    || !isAbsolute(cliPath) || !/\.(?:m?js|cjs)$/i.test(cliPath)
    || (env.MS_CLI_CONFIG_DIR !== undefined && !isAbsolute(env.MS_CLI_CONFIG_DIR))
    || /[\r\n,]/.test(dataDir) || !IMMUTABLE_BUILD_IMAGE.test(buildImage) || !player
    || player.protocol !== 'https:' || player.origin !== playerOrigin
    || environmentName.length > 160 || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new WorkerError('invalid_configuration')
  }
  return { secret, scope: scope.data, dataDir, cliPath, buildImage, environmentName, playerOrigin, port }
}
