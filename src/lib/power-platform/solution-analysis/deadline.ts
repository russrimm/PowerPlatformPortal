import 'server-only'

/** Bound the entire phase, including token acquisition and response-body reads. */
export async function runBeforeDeadline<T>(
  deadline: number,
  timeoutError: Error,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw timeoutError

  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(timeoutError)
      reject(timeoutError)
    }, remaining)
  })

  try {
    return await Promise.race([operation(controller.signal), timeout])
  } finally {
    clearTimeout(timer)
  }
}
