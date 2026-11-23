import {
  buildNativePortalLink,
  type NativePortalLink,
  type NativePortalTargetId,
} from '@/lib/nativePortalLinks'

/**
 * Shorthand keys for linking to a portal's front door.
 *
 * These are kept for the common "we cannot do this here, go to that portal"
 * case. To send an admin to a *specific object* instead, build a link with
 * `buildNativePortalLink` and pass it as `link` -- that is almost always the
 * better experience, because it saves the admin from navigating to the object
 * a second time by hand.
 */
const PORTAL_SHORTHAND = {
  azure: 'azure.home',
  entra: 'entra.home',
  exchange: 'exchange.home',
  microsoft365: 'microsoft365.home',
  powerPlatform: 'powerPlatform.home',
  powerPlatformSupport: 'powerPlatform.support',
  purview: 'purview.home',
  security: 'security.home',
  teams: 'teams.home',
} as const satisfies Record<string, NativePortalTargetId>

export type NativePortal = keyof typeof PORTAL_SHORTHAND

interface NativePortalFallbackBaseProps {
  title?: string
  description: string
  className?: string
  /** Heading level for the title; choose the level that fits the page outline. */
  headingLevel?: 2 | 3
}

type NativePortalFallbackProps = NativePortalFallbackBaseProps &
  (
    | {
        /** Link to a portal's front door. */
        portal: NativePortal
        link?: never
        /** Domain hint used to open the portal in a specific tenant. */
        tenantDomain?: string
      }
    | {
        /** A deep link built with `buildNativePortalLink`. */
        link: NativePortalLink
        portal?: never
        tenantDomain?: never
      }
  )

export default function NativePortalFallback(props: NativePortalFallbackProps) {
  const { title = 'Continue in the native admin center', description, className = '', headingLevel = 3 } = props
  const Heading = headingLevel === 2 ? 'h2' : 'h3'

  // `link` is required in one branch of the union and forbidden in the other,
  // so testing it narrows `props` and makes `props.portal` safe to read.
  const destination = props.link
    ? props.link
    : buildNativePortalLink(PORTAL_SHORTHAND[props.portal], {
        tenantDomain: props.tenantDomain,
      })

  return (
    <aside className={`portal-card p-4 ${className}`} aria-label={title}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Heading className="font-semibold text-[color:var(--portal-standard-text)]">{title}</Heading>
          <p className="portal-standard-muted mt-1 text-sm">{description}</p>
        </div>
        <a
          href={destination.href}
          target="_blank"
          rel="noopener noreferrer"
          className="portal-btn portal-btn-secondary portal-btn-sm shrink-0"
        >
          {destination.linkText}
          <span className="sr-only"> in a new tab</span>
        </a>
      </div>
    </aside>
  )
}
