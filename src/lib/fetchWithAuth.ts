/**
 * Utility for handling authenticated fetch requests
 * 
 * Components using this should handle 401 errors appropriately.
 * This wrapper no longer automatically signs out - that's handled by
 * individual components or apiClient.ts based on context.
 */

export async function fetchWithAuth(
  url: string | URL | Request,
  options?: RequestInit
): Promise<Response> {
  const response = await fetch(url, options)
  return response
}

/**
 * Custom error for authentication failures
 */
export class AuthenticationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AuthenticationError'
  }
}

/**
 * Helper to check if an error is an authentication error
 */
export function isAuthenticationError(error: unknown): error is AuthenticationError {
  return error instanceof AuthenticationError
}
