import { useSyncExternalStore } from 'react'

const subscribeNoop = () => () => {}

/**
 * `false` while the server renders and while the browser hydrates that markup,
 * `true` from the first render after hydration onward.
 *
 * Use it to keep anything that depends on the viewer's clock, time zone, or
 * locale out of the markup React compares during hydration. A synchronous
 * `setState` inside an effect would give the same result, but this form needs
 * no state update and is not flagged by `react-hooks/set-state-in-effect`.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribeNoop, () => true, () => false)
}
