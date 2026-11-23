import 'server-only'

export type BoundedJsonErrorFactory = (reason: 'payload_too_large' | 'invalid_json', status: number) => Error

interface BoundedJsonOptions {
  status?: number
  createError: BoundedJsonErrorFactory
}

/** Bound streamed bodies as well as declared lengths; neither side may allocate an unlimited JSON body. */
export async function readBoundedJson(source: Request | Response, maxBytes: number, options: BoundedJsonOptions): Promise<unknown> {
  const status = options.status ?? 502
  const createError = options.createError
  if (Number(source.headers.get('content-length')) > maxBytes) {
    await source.body?.cancel()
    throw createError('payload_too_large', status === 400 ? 413 : status)
  }
  if (!source.body) throw createError('invalid_json', status)
  const reader = source.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel()
        throw createError('payload_too_large', status === 400 ? 413 : status)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const buffer = Buffer.concat(chunks, bytes)
  try {
    return JSON.parse(buffer.toString('utf8'))
  } catch {
    throw createError('invalid_json', status)
  }
}
