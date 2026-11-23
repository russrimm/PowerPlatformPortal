import type { ReactNode } from 'react'
import UserPresence from '@/components/UserPresence'
import { cn } from '@/lib/utils'

interface UserNameWithPresenceProps {
  /** Confirmed Entra user object ID. Omit it for non-user principals so no badge is drawn. */
  userId?: string | null
  /** Use inside phrasing content (`p`, `span`, `button`, `a`) or running text; renders a `span` instead of a `div`. */
  inline?: boolean
  className?: string
  /** The name element. Secondary lines (UPN, email, actions) belong beneath this component, not inside it. */
  children: ReactNode
}

/**
 * Puts the Teams presence badge to the left of a user's name on one line. The badge comes first in the
 * DOM, so reading order matches the visual order. The name shrinks and truncates beside the badge.
 */
export default function UserNameWithPresence({ userId, inline = false, className, children }: UserNameWithPresenceProps) {
  const Tag = inline ? 'span' : 'div'
  return (
    <Tag className={cn(inline ? 'inline-flex max-w-full align-middle' : 'flex', 'min-w-0 items-center gap-1.5', className)}>
      {userId ? <UserPresence userId={userId} /> : null}
      <Tag className="min-w-0">{children}</Tag>
    </Tag>
  )
}
