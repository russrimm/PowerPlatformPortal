import { PRESENCE_BATCH_SIZE, PRESENCE_REFRESH_MS, type UserPresenceData } from './presence'

export type PresenceState =
  | { label: 'Loading presence' | 'Presence unavailable' | 'Presence access denied' | 'Presence requires sign-in' | 'Presence not returned' }
  | { data: UserPresenceData; checkedAt: number }

type Listener = (state: PresenceState) => void
type Transport = (ids: string[], signal: AbortSignal) => Promise<UserPresenceData[]>
const MAX_INACTIVE_STATES = PRESENCE_BATCH_SIZE * 5

/** One scheduler per authenticated caller/tenant lifetime; no process-global user data. */
export class PresenceScheduler {
  private readonly listeners = new Map<string, Map<Listener, () => boolean>>()
  private readonly states = new Map<string, { state: PresenceState; fetchedAt: number }>()
  private timer?: ReturnType<typeof setTimeout>
  private controller?: AbortController
  private paused = false
  private disposed = false
  private cooldownUntil = 0

  constructor(private readonly transport: Transport) {}

  start(): void {
    this.disposed = false
    this.schedule(50)
  }

  subscribe(id: string, listener: Listener, isVisible: () => boolean = () => true): () => void {
    const listeners = this.listeners.get(id) ?? new Map<Listener, () => boolean>()
    listeners.set(listener, isVisible)
    this.listeners.set(id, listeners)
    const entry = this.states.get(id)
    if (entry && Date.now() - entry.fetchedAt >= PRESENCE_REFRESH_MS) this.states.delete(id)
    listener(this.states.get(id)?.state ?? { label: 'Loading presence' })
    this.schedule(50)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        this.listeners.delete(id)
        this.trimInactiveStates()
      }
      if (!this.listeners.size) {
        clearTimeout(this.timer)
        this.controller?.abort()
      }
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused
    if (paused) {
      clearTimeout(this.timer)
      this.controller?.abort()
    } else {
      this.states.forEach((entry, id) => {
        if (Date.now() - entry.fetchedAt >= PRESENCE_REFRESH_MS) {
          this.states.delete(id)
          this.listeners.get(id)?.forEach((_, listener) => listener({ label: 'Loading presence' }))
        }
      })
      this.schedule(50)
    }
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
    this.controller?.abort()
    this.listeners.clear()
    this.states.clear()
  }

  private schedule(delay: number): void {
    if (this.paused || this.disposed || this.controller || !this.listeners.size) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.flush() }, delay)
  }

  private publish(id: string, state: PresenceState): void {
    this.states.set(id, { state, fetchedAt: Date.now() })
    this.listeners.get(id)?.forEach((_, listener) => listener(state))
    this.trimInactiveStates()
  }

  private trimInactiveStates(): void {
    const now = Date.now()
    const inactive: Array<[string, number]> = []
    this.states.forEach((entry, id) => {
      if (this.listeners.has(id)) return
      if (now - entry.fetchedAt >= PRESENCE_REFRESH_MS) this.states.delete(id)
      else inactive.push([id, entry.fetchedAt])
    })
    if (inactive.length <= MAX_INACTIVE_STATES) return
    inactive.sort(([, firstFetchedAt], [, secondFetchedAt]) => firstFetchedAt - secondFetchedAt)
    inactive.slice(0, inactive.length - MAX_INACTIVE_STATES).forEach(([id]) => this.states.delete(id))
  }

  private async flush(): Promise<void> {
    if (this.paused || this.disposed || !this.listeners.size) return
    if (Date.now() < this.cooldownUntil) {
      this.schedule(this.cooldownUntil - Date.now())
      return
    }
    const ids = [...this.listeners.keys()].filter(id => {
      const subscribers = this.listeners.get(id)
      if (!subscribers || ![...subscribers.values()].some(isVisible => isVisible())) return false
      const entry = this.states.get(id)
      return !entry || Date.now() - entry.fetchedAt >= PRESENCE_REFRESH_MS
    }).slice(0, PRESENCE_BATCH_SIZE)
    if (!ids.length) {
      this.schedule(1000)
      return
    }
    const controller = new AbortController()
    this.controller = controller
    ids.forEach(id => {
      this.states.delete(id)
      this.listeners.get(id)?.forEach((_, listener) => listener({ label: 'Loading presence' }))
    })
    try {
      const result = await this.transport(ids, controller.signal)
      if (controller.signal.aborted || this.disposed) return
      const byId = new Map(result.map(item => [item.id.toLowerCase(), item]))
      ids.forEach(id => {
        const data = byId.get(id)
        this.publish(id, data ? { data, checkedAt: Date.now() } : { label: 'Presence not returned' })
      })
    } catch (error) {
      if (controller.signal.aborted || this.disposed) return
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined
      const label = status === 401 ? 'Presence requires sign-in' : status === 403 ? 'Presence access denied' : 'Presence unavailable'
      // A denied/throttled batch must not trigger a request storm from remaining rows.
      this.cooldownUntil = Date.now() + PRESENCE_REFRESH_MS
      this.listeners.forEach((_, id) => this.publish(id, { label }))
    } finally {
      this.controller = undefined
      this.schedule(100)
    }
  }
}
