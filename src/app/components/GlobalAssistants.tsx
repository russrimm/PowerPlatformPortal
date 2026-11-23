'use client'

import { useSession } from 'next-auth/react'
import { useRef, useState, type ComponentType } from 'react'
import AssistantLauncher from '@/components/AssistantLauncher'
import type { AzureOpenAIChatWidgetProps } from '@/components/AzureOpenAIChatWidget'

export default function GlobalAssistants() {
  const { status, data: session } = useSession()
  const [Widget, setWidget] = useState<ComponentType<AzureOpenAIChatWidgetProps> | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const loadingRef = useRef(false)

  async function openAssistant() {
    if (loadingRef.current || status !== 'authenticated' || session?.error) return
    loadingRef.current = true
    setLoading(true)
    setLoadError(false)
    try {
      const widgetModule = await import('@/components/AzureOpenAIChatWidget')
      setWidget(() => widgetModule.default)
    } catch {
      setLoadError(true)
    } finally {
      loadingRef.current = false
      setLoading(false)
    }
  }

  if (status !== 'authenticated' || session?.error) return null

  // Keep the widget mounted after first use so minimizing never loses a conversation.
  if (Widget) return <Widget initiallyExpanded />

  return (
    <>
      <AssistantLauncher onOpen={openAssistant} loading={loading} />
      <div className={loading || loadError
        ? 'portal-card fixed bottom-40 right-4 sm:bottom-20 sm:right-6 z-50 max-w-[min(24rem,calc(100vw-2rem))] rounded-lg border p-3 text-sm'
        : 'sr-only'}>
        <p role="status" aria-label="Assistant status">
          {loading ? 'Loading Power Platform Assistant…' : loadError ? 'Unable to load the assistant. Reload the page to try again.' : ''}
        </p>
        {loadError && (
          <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm mt-2" onClick={() => window.location.reload()}>
            Reload page
          </button>
        )}
      </div>
    </>
  )
}
