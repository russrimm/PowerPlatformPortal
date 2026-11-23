import { WorkerError } from './config'

export interface BuildIdentity {
  platform: NodeJS.Platform
  uid?: number
  gid?: number
}

export function assertWorkerRuntime(version = process.versions.node) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!match || Number(match[1]) < 24 || (Number(match[1]) === 24 && Number(match[2]) < 11)) {
    throw new WorkerError('unsupported_node_runtime')
  }
}

export function builderUser(identity: BuildIdentity = {
  platform: process.platform,
  uid: process.geteuid?.(),
  gid: process.getegid?.(),
}): string {
  if (identity.platform === 'win32') return 'node'
  const validId = (value: number | undefined): value is number =>
    value !== undefined && Number.isInteger(value) && value > 0 && value <= 2_147_483_647
  if (!validId(identity.uid) || !validId(identity.gid)) throw new WorkerError('unsafe_builder_identity')
  return `${identity.uid}:${identity.gid}`
}
