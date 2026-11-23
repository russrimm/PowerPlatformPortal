import { NextRequest } from "next/server"
import { timingSafeEqual } from "node:crypto"
import { getCsrfCookieCandidates } from "@/lib/authCookies"
import { getResolvedAuthUrl } from "@/lib/authConfig"

const CSRF_COOKIE_NAMES = getCsrfCookieCandidates()

function firstHeaderValue(value: string | null): string | null {
  if (!value) return null
  const first = value.split(",")[0]?.trim()
  return first || null
}

function toOrigin(value: string | null): string | null {
  if (!value) return null
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

export function getRequestOrigin(request: NextRequest): string | null {
  const host =
    firstHeaderValue(request.headers.get("x-forwarded-host")) ||
    firstHeaderValue(request.headers.get("x-original-host")) ||
    firstHeaderValue(request.headers.get("host"))

  const proto =
    firstHeaderValue(request.headers.get("x-forwarded-proto")) ||
    (request.headers.get("x-arr-ssl") ? "https" : null) ||
    request.nextUrl.protocol.replace(":", "") ||
    "http"

  if (!host) {
    return request.nextUrl.origin || null
  }

  return `${proto}://${host}`
}

function normalizeToken(token: string | null): string | null {
  if (!token) return null
  const normalized = token.trim()
  return normalized || null
}

export function isSameOriginRequest(request: NextRequest): boolean {
  const expectedOrigin = toOrigin(getResolvedAuthUrl() || request.nextUrl.origin)
  const originHeader = request.headers.get("origin") || request.headers.get("referer")
  const actualOrigin = toOrigin(originHeader)
  return !!expectedOrigin && actualOrigin === expectedOrigin
}

export function validateCsrf(request: NextRequest) {
  if (!toOrigin(request.headers.get("origin") || request.headers.get("referer"))) {
    return { ok: false, reason: "missing-origin" }
  }
  if (!isSameOriginRequest(request)) {
    return { ok: false, reason: "origin-mismatch" }
  }

  const csrfHeader = normalizeToken(request.headers.get("x-csrf-token"))
  if (!csrfHeader) {
    return { ok: false, reason: "missing-token" }
  }

  const cookieValues = CSRF_COOKIE_NAMES
    .map((name) => request.cookies.get(name)?.value)
    .filter(Boolean) as string[]

  if (!cookieValues.length) {
    return { ok: false, reason: "missing-cookie" }
  }

  const hasMatch = cookieValues.some((cookieValue) => {
    const cookieToken = normalizeToken(cookieValue.split("|")[0] || null)
    if (!cookieToken) return false
    // Constant-time compare to defeat timing oracles. Bail out cheap if lengths differ.
    const a = Buffer.from(cookieToken)
    const b = Buffer.from(csrfHeader)
    if (a.length !== b.length) return false
    try {
      return timingSafeEqual(a, b)
    } catch {
      return false
    }
  })

  if (!hasMatch) {
    return { ok: false, reason: "invalid-token" }
  }

  return { ok: true }
}
