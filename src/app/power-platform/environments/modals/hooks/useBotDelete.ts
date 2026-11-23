import { useState } from 'react'
import { useConfirm } from '@/components/ui/use-confirm'

interface UseBotDeleteResult {
  deleteActionLoading: string | null
  deleteError: string | null
  deleteSuccess: string | null
  deletedBotIds: Record<string, true>
  handleDeleteBot: (botId: string, botName?: string) => Promise<void>
}

/**
 * Hook that deletes a Copilot Studio agent via the Power Platform Admin API
 * (api.powerplatform.com). See `/api/power-platform/bots/admin-delete`.
 *
 * The older Dataverse PvaDeleteBot flow is still used by the standalone
 * `/power-platform/copilot-studio/[agentId]` page; do not change that.
 */
export function useBotDelete(
  environmentId: string | undefined,
  onDeleted?: (botId: string) => void,
): UseBotDeleteResult {
  const [deleteActionLoading, setDeleteActionLoading] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteSuccess, setDeleteSuccess] = useState<string | null>(null)
  const [deletedBotIds, setDeletedBotIds] = useState<Record<string, true>>({})
  const confirm = useConfirm()

  const handleDeleteBot = async (botId: string, botName?: string) => {
    if (!environmentId) {
      setDeleteError('Environment ID not available')
      return
    }

    const displayName = botName || botId
    const confirmed = await confirm({
      title: `Delete agent "${displayName}"?`,
      description: 'This deletes the agent via the Power Platform Admin API and removes the associated Microsoft Entra Agent ID where applicable. This action cannot be undone.',
      destructive: true,
      confirmText: 'Delete',
    })
    if (!confirmed) return

    setDeleteActionLoading(botId)
    setDeleteError(null)
    setDeleteSuccess(null)

    try {
      const response = await fetch('/api/power-platform/bots/admin-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botId, environmentId }),
      })

      const data = await response.json().catch(() => null)

      if (!response.ok) {
        setDeleteError(data?.error || 'Failed to delete agent')
        return
      }

      setDeletedBotIds((prev) => ({ ...prev, [botId]: true }))
      onDeleted?.(botId)
      setDeleteSuccess(`Agent "${displayName}" deleted successfully`)
      setTimeout(() => setDeleteSuccess(null), 4000)
    } catch (err) {
      setDeleteError(
        `Failed to delete agent: ${err instanceof Error ? err.message : 'Unknown error'}`,
      )
    } finally {
      setDeleteActionLoading(null)
    }
  }

  return { deleteActionLoading, deleteError, deleteSuccess, deletedBotIds, handleDeleteBot }
}
