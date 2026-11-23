import { NextRequest } from 'next/server'
import { checkRateLimit, RateLimitBucket } from '@/lib/rateLimiter'

export interface ValidationRule {
  required?: boolean
  type?: 'string' | 'number' | 'email' | 'url' | 'boolean'
  minLength?: number
  maxLength?: number
  min?: number
  max?: number
  pattern?: RegExp
  custom?: (value: unknown) => string | null
}

export interface ValidationSchema {
  [key: string]: ValidationRule
}

export interface ValidationResult {
  isValid: boolean
  errors: Record<string, string>
  values: Record<string, unknown>
}

/**
 * Validates and sanitizes input data according to schema
 */
export function validateInput(data: Record<string, unknown>, schema: ValidationSchema): ValidationResult {
  const errors: Record<string, string> = {}
  const values: Record<string, unknown> = {}

  for (const [field, rule] of Object.entries(schema)) {
  const value = data[field]

    // Check required fields
    if (rule.required && (value === undefined || value === null || value === '')) {
      errors[field] = `${field} is required`
      continue
    }

    // Skip validation for non-required empty fields
    if (!rule.required && (value === undefined || value === null || value === '')) {
      values[field] = value
      continue
    }

    // Type validation
    if (rule.type) {
      switch (rule.type) {
        case 'string':
          if (typeof value !== 'string') {
            errors[field] = `${field} must be a string`
            continue
          }
          break
        case 'number':
          const num = Number(value)
          if (isNaN(num)) {
            errors[field] = `${field} must be a number`
            continue
          }
          values[field] = num
          break
        case 'email':
          if (typeof value !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
            errors[field] = `${field} must be a valid email address`
            continue
          }
          break
        case 'url':
          if (typeof value !== 'string') {
            errors[field] = `${field} must be a valid URL`
            continue
          }
          try {
            new URL(value)
          } catch {
            errors[field] = `${field} must be a valid URL`
            continue
          }
          break
        case 'boolean':
          if (typeof value !== 'boolean' && value !== 'true' && value !== 'false') {
            errors[field] = `${field} must be a boolean`
            continue
          }
          values[field] = value === true || value === 'true'
          break
      }
    }

    // String length validation
    if (rule.type === 'string' || typeof value === 'string') {
      const s = String(value)
      if (rule.minLength && s.length < rule.minLength) {
        errors[field] = `${field} must be at least ${rule.minLength} characters`
        continue
      }
      if (rule.maxLength && s.length > rule.maxLength) {
        errors[field] = `${field} must be no more than ${rule.maxLength} characters`
        continue
      }
    }

    // Number range validation
    if (rule.type === 'number' || typeof value === 'number') {
      const numValue = Number(value)
      if (rule.min !== undefined && numValue < rule.min) {
        errors[field] = `${field} must be at least ${rule.min}`
        continue
      }
      if (rule.max !== undefined && numValue > rule.max) {
        errors[field] = `${field} must be no more than ${rule.max}`
        continue
      }
    }

    // Pattern validation
    if (rule.pattern && typeof value === 'string') {
      if (!rule.pattern.test(String(value))) {
        errors[field] = `${field} format is invalid`
        continue
      }
    }

    // Custom validation
    if (rule.custom) {
  const customError = rule.custom(value)
      if (customError) {
        errors[field] = customError
        continue
      }
    }

    // If we get here, validation passed
    values[field] = value
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    values
  }
}

/**
 * Sanitizes string input to prevent XSS
 */
export function sanitizeString(input: string): string {
  return input
    .replace(/[<>]/g, '') // Remove < and > characters
    .replace(/javascript:/gi, '') // Remove javascript: protocol
    .replace(/on\w+\s*=/gi, '') // Remove event handlers
    .trim()
}

/**
 * Validates and extracts query parameters from NextRequest
 */
export function validateQueryParams(
  request: NextRequest, 
  schema: ValidationSchema
): ValidationResult {
  const { searchParams } = new URL(request.url)
  const params: Record<string, unknown> = {}
  
  // Convert URLSearchParams to object
  for (const [key, value] of searchParams.entries()) {
    params[key] = value
  }
  
  return validateInput(params, schema)
}

/**
 * Common validation schemas for Microsoft Graph API parameters
 */
export const GraphApiSchemas = {
  pagination: {
    $top: {
      type: 'number' as const,
      min: 1,
      max: 999
    },
    $skip: {
      type: 'number' as const,
      min: 0
    },
    $filter: {
      type: 'string' as const,
      maxLength: 1000,
      custom: (value: unknown) => {
        if (typeof value !== 'string') {
          return 'Invalid filter expression'
        }
        // Basic validation for OData filter syntax
        if (value.includes('<script>') || value.includes('javascript:')) {
          return 'Invalid filter expression'
        }
        return null
      }
    },
    $orderby: {
      type: 'string' as const,
      maxLength: 500
    },
    $select: {
      type: 'string' as const,
      maxLength: 1000
    }
  },
  
  userQuery: {
    id: {
      type: 'string' as const,
      pattern: /^[a-f0-9-]{36}$/i // GUID pattern
    },
    userPrincipalName: {
      type: 'email' as const
    }
  },
  
  dateRange: {
    startDate: {
      type: 'string' as const,
      custom: (value: unknown) => {
        if (typeof value !== 'string') return 'Invalid start date'
        const date = new Date(value)
        return isNaN(date.getTime()) ? 'Invalid start date' : null
      }
    },
    endDate: {
      type: 'string' as const,
      custom: (value: unknown) => {
        if (typeof value !== 'string') return 'Invalid end date'
        const date = new Date(value)
        return isNaN(date.getTime()) ? 'Invalid end date' : null
      }
    }
  }
}

/**
 * Rate limiting helper — delegates to the distributed Redis-backed limiter
 * in `src/lib/rateLimiter.ts`. The previous in-process Map implementation was
 * bypassable across App Service / Functions replicas.
 *
 * The class API is async; legacy call sites that pass only an identifier
 * (typically a client IP) continue to work — the identifier is used as both
 * the `ip` and `user` dimensions and the route is bucketed by the optional
 * scope argument.
 */
export class RateLimiter {
  constructor(
    private windowMs: number = 60_000,
    private maxRequests: number = 100,
    private scope: string = 'api',
    private bucket: RateLimitBucket = 'read',
  ) {
    // windowMs/maxRequests are honored by the shared limiter via env overrides;
    // they are retained here for backwards compatibility with existing callers
    // but no longer drive per-instance behavior.
    void this.windowMs
    void this.maxRequests
  }

  async isAllowed(identifier: string): Promise<boolean> {
    const result = await checkRateLimit({
      ip: identifier,
      user: identifier,
      route: this.scope,
      bucket: this.bucket,
      authenticated: true,
    })
    this.lastRetryAfterMs = result.retryAfterSeconds * 1000
    return result.allowed
  }

  private lastRetryAfterMs = 0

  /**
   * Returns the milliseconds until the limiter resets enough to allow the
   * next request. Reflects the most recent `isAllowed()` call for the same
   * identifier; callers should invoke `isAllowed()` first.
   */
  getTimeUntilReset(_identifier: string): number {
    return this.lastRetryAfterMs
  }
}

// Global rate limiter instance (delegates to the Redis-backed limiter)
export const globalRateLimiter = new RateLimiter()

/**
 * Get client IP address from request
 */
export function getClientIP(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for')
  const realIP = request.headers.get('x-real-ip')
  
  if (forwarded) {
    return forwarded.split(',')[0].trim()
  }
  
  if (realIP) {
    return realIP
  }
  
  return 'unknown'
}
