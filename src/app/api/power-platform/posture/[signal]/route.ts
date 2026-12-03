import { NextResponse } from 'next/server'

import { isPostureSignal, type PostureSignalResponse } from '@/lib/power-platform/posture'
import { loadPostureSignal } from '@/lib/power-platform/posture.server'

import { NO_STORE, handlePostureRequest } from '../_shared'

/**
 * GET /api/power-platform/posture/[signal]
 *
 * One tenant check (environments, capacity, drift, review, or activity), so the
 * home page can show each one as soon as it answers instead of waiting for the
 * slowest. A check that cannot run still answers 200 with a tile that carries its
 * own status and cause. Environments and capacity keep their five-minute cache;
 * drift reads the latest stored snapshot and never triggers a live collection.
 */

export const runtime = 'nodejs'
export const maxDuration = 30

export async function GET(_request: Request, { params }: { params: Promise<{ signal: string }> }) {
  return handlePostureRequest(async context => {
    const { signal } = await params
    if (!isPostureSignal(signal)) {
      return NextResponse.json({ error: 'Unknown tenant check.' }, { status: 404, headers: NO_STORE })
    }
    const tile = await loadPostureSignal(signal, context)
    return { signal, generatedAt: new Date().toISOString(), tile } satisfies PostureSignalResponse
  })
}
