/**
 * An in-process stand-in for a Redis client, at the same boundary the portal's
 * stores call (`get`, `set`, `setEx`, `del`, `exists`, `ping`).
 *
 * It is a FAKE, not a Redis server: it proves the portal's own Redis code paths
 * (key names, TTLs, fail-closed behavior, restart behavior against a store that
 * outlives the process) but nothing about the Redis wire protocol. The real
 * protocol is exercised by tests/unit/redis-integration.test.ts against a
 * service container in CI.
 */

interface Entry {
  value: string
  expiresAt: number | null
}

export class FakeRedisServer {
  readonly data = new Map<string, Entry>()

  /** Keys currently stored, as a real server's KEYS would show them. */
  keys(): string[] {
    this.sweep()
    return [...this.data.keys()]
  }

  sweep(now = Date.now()): void {
    for (const [key, entry] of this.data) if (entry.expiresAt !== null && entry.expiresAt <= now) this.data.delete(key)
  }
}

export interface FakeRedisFaults {
  /** Thrown by every command while set. */
  all?: unknown
  /** Thrown by commands that write. */
  write?: unknown
  /** Thrown by commands that read. */
  read?: unknown
  /** Added to every command's duration. */
  delayMs?: number
}

/** A client bound to a server. Create a new client over the same server to simulate a process restart. */
export class FakeRedisClient {
  isReady = true
  isOpen = true
  faults: FakeRedisFaults = {}
  readonly commands: string[] = []

  constructor(readonly server: FakeRedisServer = new FakeRedisServer()) {}

  private async run<T>(name: string, kind: 'read' | 'write', body: () => T): Promise<T> {
    this.commands.push(name)
    if (this.faults.delayMs) await new Promise(resolve => setTimeout(resolve, this.faults.delayMs))
    if (this.faults.all) throw this.faults.all
    if (kind === 'write' && this.faults.write) throw this.faults.write
    if (kind === 'read' && this.faults.read) throw this.faults.read
    this.server.sweep()
    return body()
  }

  ping() {
    return this.run('PING', 'read', () => 'PONG')
  }

  get(key: string) {
    return this.run('GET', 'read', () => this.server.data.get(key)?.value ?? null)
  }

  exists(key: string) {
    return this.run('EXISTS', 'read', () => (this.server.data.has(key) ? 1 : 0))
  }

  set(key: string, value: string, options?: { expiration?: { type: 'EX'; value: number } }) {
    return this.run('SET', 'write', () => {
      const seconds = options?.expiration?.value
      this.server.data.set(key, { value, expiresAt: seconds ? Date.now() + seconds * 1000 : null })
      return 'OK'
    })
  }

  setEx(key: string, seconds: number, value: string) {
    return this.run('SETEX', 'write', () => {
      this.server.data.set(key, { value, expiresAt: Date.now() + seconds * 1000 })
      return 'OK'
    })
  }

  del(key: string) {
    return this.run('DEL', 'write', () => (this.server.data.delete(key) ? 1 : 0))
  }
}
