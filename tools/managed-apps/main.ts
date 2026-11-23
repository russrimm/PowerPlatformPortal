import { readWorkerConfig } from './config'
import { ManagedAppsWorker } from './worker'
import { createWorkerServer } from './server'
import { assertWorkerRuntime } from './runtime'

async function main() {
  assertWorkerRuntime()
  process.umask(0o077)
  const config = readWorkerConfig()
  const worker = new ManagedAppsWorker(config)
  await worker.initialize()
  const server = createWorkerServer(worker)
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(config.port, '127.0.0.1', resolve)
    })
  } catch { await worker.close(); throw new Error('Worker listener failed') }
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    server.close(() => {
      worker.close().catch(() => { process.exitCode = 1 })
    })
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

main().catch(() => {
  process.stderr.write('Managed Apps worker could not start. Check private configuration and storage.\n')
  process.exitCode = 1
})
