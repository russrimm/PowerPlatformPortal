import { randomUUID } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import type { ManagedAppSource } from '../../src/lib/managed-apps/contracts'
import { MANAGED_APPS_CLI_VERSION } from '../../src/lib/managed-apps/contracts'
import { type WorkerConfig, WorkerError } from './config'
import { atomicWrite, privateDirectory, readRegularFile } from './files'
import { trustedAppConfig } from './cli'
import { type ProcessTransport, runProcess, type WorkerProcessEnvironment } from './process'
import { builderUser, type BuildIdentity } from './runtime'

export interface BuiltAsset { path: string; bytes: Buffer }
export type BuildSource = (source: ManagedAppSource, directory: string) => Promise<BuiltAsset[]>
const MAX_FILES = 100
const MAX_OUTPUT = 20 * 1024 * 1024

export async function collectBuildOutput(directory: string): Promise<BuiltAsset[]> {
  const assets: BuiltAsset[] = []
  let total = 0
  let entriesSeen = 0
  async function walk(folder: string, prefix: string, depth: number) {
    if (depth > 4) throw new WorkerError('invalid_build_output')
    for (const name of await readdir(folder)) {
      entriesSeen++
      if (entriesSeen > MAX_FILES || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(name)
        || name.includes('..')) throw new WorkerError('invalid_build_output')
      const path = join(folder, name)
      const stat = await lstat(path)
      if (stat.isSymbolicLink()) throw new WorkerError('invalid_build_output')
      if (stat.isDirectory()) await walk(path, `${prefix}${name}/`, depth + 1)
      else {
        if (!/\.(?:html|js|css|woff2?|png|jpe?g|webp|ico)$/.test(name)) throw new WorkerError('invalid_build_output')
        const remaining = MAX_OUTPUT - total
        if (remaining <= 0) throw new WorkerError('invalid_build_output')
        const bytes = await readRegularFile(path, remaining)
        total += bytes.length
        assets.push({ path: `${prefix}${name}`, bytes })
      }
    }
  }
  await walk(directory, '', 0)
  if (!assets.some(asset => asset.path === 'index.html')) {
    throw new WorkerError('invalid_build_output')
  }
  return assets.sort((a, b) => a.path.localeCompare(b.path))
}

export function dockerBuild(
  config: WorkerConfig, transport: ProcessTransport = runProcess,
  identity?: BuildIdentity,
): BuildSource {
  const user = builderUser(identity)
  return async (source, directory) => {
    const input = join(directory, 'source')
    const output = join(directory, 'output')
    await privateDirectory(input)
    await privateDirectory(output)
    await atomicWrite(join(input, 'App.tsx'), source.appTsx)
    await atomicWrite(join(input, 'styles.css'), source.css)
    const name = `portal-managed-build-${randomUUID()}`
    await atomicWrite(join(directory, 'build-container.json'), JSON.stringify({ name }))
    const env: WorkerProcessEnvironment = { NODE_ENV: 'production' }
    for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR']) {
      if (process.env[key]) env[key] = process.env[key]
    }
    try {
      await transport({
        executable: process.platform === 'win32' ? 'docker.exe' : 'docker',
        args: [
          'run', '--rm', '--name', name, '--pull', 'never', '--network', 'none',
          '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
          '--memory', '512m', '--memory-swap', '512m', '--cpus', '1', '--pids-limit', '64',
          '--user', user, '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
          '--mount', `type=bind,source=${input},target=/source,readonly`,
          '--mount', `type=bind,source=${output},target=/output`,
          config.buildImage,
        ],
        cwd: directory, env, timeoutMs: 120_000, maxOutputBytes: 128 * 1024,
      })
      return await collectBuildOutput(output)
    } catch {
      try {
        await transport({
          executable: process.platform === 'win32' ? 'docker.exe' : 'docker',
          args: ['rm', '--force', name], cwd: directory, env, timeoutMs: 15_000,
          maxOutputBytes: 16 * 1024,
        })
      } catch { /* Only this attempt's named container is eligible for cleanup. */ }
      throw new WorkerError('build_failed')
    }
  }
}

export async function packStaticApp(
  config: WorkerConfig, appId: string, assets: BuiltAsset[], destination: string,
) {
  const zip = new AdmZip()
  zip.addFile('ms.config.json', Buffer.from(JSON.stringify(trustedAppConfig(appId, config))))
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({
    cliVersion: MANAGED_APPS_CLI_VERSION, manifestVersion: '0.0', clientDirectory: 'client',
    hasCustomMiddleTier: false, routes: { '/': { type: 'client', path: 'index.html' } },
  })))
  let total = 0
  const names = new Set<string>()
  for (const asset of assets) {
    total += asset.bytes.length
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*\.(?:html|js|css|woff2?|png|jpe?g|webp|ico)$/.test(asset.path)
      || asset.path.includes('..') || names.has(asset.path) || total > MAX_OUTPUT || names.size >= MAX_FILES) {
      throw new WorkerError('invalid_build_output')
    }
    names.add(asset.path)
    zip.addFile(`client/${asset.path}`, asset.bytes)
  }
  if (!names.has('index.html')) throw new WorkerError('invalid_build_output')
  await atomicWrite(destination, zip.toBuffer())
}
