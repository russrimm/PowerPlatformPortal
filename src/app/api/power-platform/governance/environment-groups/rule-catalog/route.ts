/**
 * Returns the static catalog of env-group rule definitions so client code can
 * render input controls without bundling the registry. Read-only.
 */

import { NextResponse } from 'next/server'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { ENV_GROUP_RULES } from '@/lib/envGroupRulesRegistry'

export const runtime = 'nodejs'

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  return NextResponse.json({ rules: ENV_GROUP_RULES })
}
