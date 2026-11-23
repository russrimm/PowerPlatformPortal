'use client'
import { usePathname } from 'next/navigation'
import { useEffect } from 'react'
import { buildDocumentTitle } from '@/lib/route-registry'

/**
 * Gives every route a distinct document title (WCAG 2.4.2). Client pages cannot
 * export `metadata`, and the App Router announcer only announces navigations when
 * `document.title` changes, so a shared title left screen-reader users without a
 * page-change announcement. Streamed root metadata can rewrite the <title> after
 * this effect runs, so the title is reapplied when the head changes.
 */
export default function DocumentTitle() {
  const pathname = usePathname()
  const title = buildDocumentTitle(pathname ?? '/')

  useEffect(() => {
    const apply = () => {
      if (document.title !== title) document.title = title
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [title])

  return null
}
