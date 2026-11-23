import { createServer, type IncomingMessage } from 'node:http'
import { MANAGED_APPS_MAX_BODY_BYTES } from '../../src/lib/managed-apps/contracts'
import { ManagedAppsWorker } from './worker'

class BodyTooLargeError extends Error {
  constructor() {
    super('body_too_large')
  }
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > MANAGED_APPS_MAX_BODY_BYTES) throw new BodyTooLargeError()
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

export function createWorkerServer(worker: Pick<ManagedAppsWorker, 'handle'>) {
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 10_000, requestTimeout: 15_000 }, async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    try {
      const result = await worker.handle({
        method: request.method ?? '', path: request.url ?? '',
        headers: request.headers, body: await readBody(request),
      })
      response.writeHead(result.status)
      response.end(JSON.stringify(result.body))
    } catch (error) {
      const bodyTooLarge = error instanceof BodyTooLargeError
      if (bodyTooLarge) {
        request.resume()
        response.setHeader('Connection', 'close')
      }
      const status = bodyTooLarge ? 413 : 500
      const code = bodyTooLarge ? 'body_too_large' : 'worker_error'
      response.writeHead(status)
      response.end(JSON.stringify({ error: 'Managed Apps request could not be completed.', code }))
    }
  })
  server.maxConnections = 16
  server.setTimeout(20_000, socket => socket.destroy())
  return server
}
