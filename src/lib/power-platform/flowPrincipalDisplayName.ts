import type { FlowRunOnlyUsersResponse } from '@/lib/schemas/flow-run-only-users'

type Principal = FlowRunOnlyUsersResponse['value'][number]['properties']['principal']

export function flowPrincipalDisplayName(principal: Principal): string | null {
  const name = principal.displayName?.trim()
  return name && name.toLowerCase() !== principal.id.toLowerCase() ? name : null
}
