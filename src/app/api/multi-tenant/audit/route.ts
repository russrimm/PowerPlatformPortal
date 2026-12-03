/**
 * GET /api/multi-tenant/audit
 *
 * Read the per-tenant RBAC audit log (App_Data/tenant-rbac-audit.jsonl).
 * Returns the most recent entries (default 200) with optional filters.
 *
 * Query params:
 *   - limit:    max rows to return (1..1000, default 200)
 *   - tenantId: filter to entries for one tenant
 *   - actor:    case-insensitive substring match on actor email
 *   - target:   case-insensitive substring match on target email
 *   - action:   `grant` | `revoke`
 */
import { promises as fs } from 'fs'
import path from 'path'
import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { hasPermission } from '@/lib/rbac'
import { resolveRoleForSession } from '@/lib/rbac/tenant-rbac'
import { toClientError } from '@/lib/api-errors'

const AUDIT_PATH = path.join(process.cwd(), 'App_Data', 'tenant-rbac-audit.jsonl')

interface AuditEntry {
  ts: string
  action: 'grant' | 'revoke' | string
  actor: string | null
  target: string
  tenantId: string
  from: string | null
  to: string | null
}

function safeParse(line: string): AuditEntry | null {
  try {
    return JSON.parse(line) as AuditEntry
  } catch {
    return null
  }
}

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const permDenied = requirePermission(session, 'audit.view')
  if (permDenied) return permDenied

  const { searchParams } = new URL(request.url)
  const limitRaw = Number.parseInt(searchParams.get('limit') ?? '200', 10)
  const limit = Math.min(Math.max(Number.isFinite(limitRaw) ? limitRaw : 200, 1), 1000)
  const tenantId = searchParams.get('tenantId')?.trim() || null
  const actor = searchParams.get('actor')?.trim().toLowerCase() || null
  const target = searchParams.get('target')?.trim().toLowerCase() || null
  const action = searchParams.get('action')?.trim().toLowerCase() || null

  let raw: string
  try {
    raw = await fs.readFile(AUDIT_PATH, 'utf-8')
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return NextResponse.json({ entries: [], total: 0 })
    }
    return toClientError(err, { fallback: "Failed to read audit log", status: 500 })
  }

  const all = raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map(safeParse)
    .filter((e): e is AuditEntry => e !== null)

  // Entries name role holders in each tenant, so show only tenants the caller may audit.
  const auditable = new Map<string, boolean>()
  for (const entryTenant of new Set(all.map((e) => String(e.tenantId).toLowerCase()))) {
    const role = await resolveRoleForSession(session, entryTenant)
    auditable.set(entryTenant, role !== null && hasPermission(role, 'audit.view'))
  }

  // Walk newest-first so filtering can short-circuit at `limit`.
  const filtered: AuditEntry[] = []
  for (let i = all.length - 1; i >= 0 && filtered.length < limit; i -= 1) {
    const entry = all[i]
    if (!auditable.get(String(entry.tenantId).toLowerCase())) continue
    if (tenantId && entry.tenantId !== tenantId) continue
    if (action && entry.action !== action) continue
    if (actor && !(entry.actor ?? '').toLowerCase().includes(actor)) continue
    if (target && !entry.target.toLowerCase().includes(target)) continue
    filtered.push(entry)
  }

  return NextResponse.json({ entries: filtered, total: all.length, returned: filtered.length })
}
