import { spawn } from 'node:child_process'
import { WorkerError, type WorkerEnvironment } from './config'

export interface WorkerProcessEnvironment extends Record<string, string | undefined> {
  NODE_ENV: 'production'
}

export interface ProcessRequest {
  executable: string
  args: string[]
  cwd: string
  env: WorkerProcessEnvironment
  timeoutMs: number
  maxOutputBytes?: number
}

export interface ProcessResult {
  stdout: string
}

export type ProcessTransport = (request: ProcessRequest) => Promise<ProcessResult>
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024

function taskkillEnvironment(env: WorkerProcessEnvironment): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...env }
  for (const key of ['SystemRoot', 'SYSTEMROOT', 'WINDIR', 'PATH', 'Path']) {
    if (!result[key] && process.env[key]) result[key] = process.env[key]
  }
  return result
}

export function cliEnvironment(env: WorkerEnvironment = process.env): WorkerProcessEnvironment {
  const allowed = new Set([
    'PATH', 'SYSTEMROOT', 'WINDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
    'TEMP', 'TMP', 'TMPDIR', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'MS_CLI_CONFIG_DIR',
  ])
  return {
    ...Object.fromEntries(Object.entries(env)
      .filter(([key, value]) => allowed.has(key.toUpperCase()) && value !== undefined)),
    NODE_ENV: 'production',
  }
}

export const runProcess: ProcessTransport = request => new Promise((resolve, reject) => {
  const child = spawn(request.executable, request.args, {
    cwd: request.cwd, env: request.env, shell: false, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
  })
  const output: Buffer[] = []
  const maxOutputBytes = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  let size = 0
  let failed = false
  const fail = () => {
    if (failed) return
    failed = true
    if (child.pid && process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
        env: taskkillEnvironment(request.env), shell: false, windowsHide: true, stdio: 'ignore',
      })
      killer.once('error', () => { child.kill('SIGKILL') })
      killer.once('exit', code => { if (code !== 0) child.kill('SIGKILL') })
    } else if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    } else child.kill('SIGKILL')
  }
  const timer = setTimeout(fail, request.timeoutMs)
  child.stdout.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size > maxOutputBytes) fail()
    else if (!failed) output.push(chunk)
  })
  child.stderr.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size > maxOutputBytes) fail()
  })
  child.once('error', () => {
    clearTimeout(timer)
    reject(new WorkerError('process_failed'))
  })
  child.once('close', code => {
    clearTimeout(timer)
    if (failed || code !== 0) reject(new WorkerError('process_failed'))
    else resolve({ stdout: Buffer.concat(output).toString('utf8') })
  })
})
