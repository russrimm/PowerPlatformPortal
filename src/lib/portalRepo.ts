/**
 * The GitHub repository that hosts this portal's own source and docs.
 *
 * The portal was extracted from a different repository. That repository is
 * provenance only (see extraction-manifest.json) and must never be the target
 * of a link or default shown to a user. Point links and defaults here instead.
 */
export const PORTAL_REPO = 'russrimm/PowerPlatformPortal'

/** The repository home page, which renders the README. */
export const PORTAL_README_URL = `https://github.com/${PORTAL_REPO}#readme`

/** The security policy: how to report a vulnerability and what is in scope. */
export const PORTAL_SECURITY_URL = `https://github.com/${PORTAL_REPO}/security/policy`

/** Absolute URL of a file under docs/ on the default branch of this repository. */
export function portalDocUrl(file: string, anchor?: string): string {
  const base = `https://github.com/${PORTAL_REPO}/blob/main/docs/${file}`
  return anchor ? `${base}#${anchor}` : base
}
