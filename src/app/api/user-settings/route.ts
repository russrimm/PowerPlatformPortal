import { NextRequest, NextResponse } from "next/server"

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from "@/lib/csrf"
import { getUserSettings, upsertUserSettings } from "@/lib/dal/userSettings"
import { createLogger } from "@/lib/logger"
import { UserSettingsSchema } from "@/lib/schemas/user-settings"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const log = createLogger("[user-settings]")

export async function GET(_request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const result = await getUserSettings()
    return NextResponse.json(result)
  } catch (error) {
    log.error("Failed to read settings:", error)
    return NextResponse.json({ error: "Failed to read user settings" }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: "CSRF validation failed" }, { status: 403 })
  }

  const body = await request.json().catch(() => null)
  const parsed = UserSettingsSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  try {
    const result = await upsertUserSettings(parsed.data)
    if (!result.ok) {
      return NextResponse.json(
        { error: "Validation failed", details: result.error },
        { status: 400 }
      )
    }
    return NextResponse.json(result)
  } catch (error) {
    log.error("Failed to save settings:", error)
    return NextResponse.json({ error: "Failed to save user settings" }, { status: 500 })
  }
}
