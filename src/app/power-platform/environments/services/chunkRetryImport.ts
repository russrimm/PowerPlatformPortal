const hasRetriedChunks = new Set<string>()

/**
 * Wrap dynamic imports with one-time ChunkLoadError recovery.
 */
export function dynamicImportWithChunkRetry<TModule>(
  moduleKey: string,
  importer: () => Promise<TModule>
): Promise<TModule> {
  return importer().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    const isChunkLoadError = /ChunkLoadError|Loading chunk|failed/i.test(message)

    if (
      isChunkLoadError &&
      typeof window !== 'undefined' &&
      !hasRetriedChunks.has(moduleKey)
    ) {
      hasRetriedChunks.add(moduleKey)
      const retryUrl = new URL(window.location.href)
      retryUrl.searchParams.set('_chunk_retry', Date.now().toString())
      window.location.replace(retryUrl.toString())
    }

    throw error
  })
}
