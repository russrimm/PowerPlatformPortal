/**
 * Conversation utilities for Power Platform Environments page
 * Handles conversation transcript processing and copying
 */

/**
 * Copies conversation transcript to clipboard
 * Formats messages with timestamps and sender labels
 */
export async function copyTranscriptToClipboard(
  conversationTitle: string,
  messages: any[],
  createdOn: string | null,
  userDisplayNames: Record<string, string>
): Promise<{ success: boolean; message: string }> {
  if (messages.length === 0) {
    return { success: false, message: 'No messages to copy' }
  }

  try {
    // Build formatted transcript
    let transcript = `Conversation: ${conversationTitle}\n`
    transcript += `Date: ${createdOn ? new Date(createdOn).toLocaleString() : 'Unknown'}\n`
    transcript += `Messages: ${messages.length}\n`
    transcript += `${'='.repeat(60)}\n\n`

    for (const msg of messages) {
      const fromId = msg.from || ''
      const isGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(fromId)
      const isUser = msg.role === 1 && isGuid
      const isAgent = msg.role === 0

      let senderLabel = 'Unknown'
      if (isUser) {
        const displayName = userDisplayNames[fromId]
        senderLabel = displayName || 'User'
      } else if (isAgent) {
        senderLabel = 'Bot'
      }

      const timestamp = msg.timestamp ? new Date(msg.timestamp).toLocaleTimeString() : ''
      transcript += `[${timestamp}] ${senderLabel}: ${msg.text}\n`
    }

    await navigator.clipboard.writeText(transcript)
    return { success: true, message: 'Copied to clipboard!' }
  } catch (err) {
    console.error('Failed to copy transcript:', err)
    return { success: false, message: 'Failed to copy' }
  }
}

/**
 * Filters conversations based on search query
 * Searches in conversation name and message content
 */
export function filterConversations(
  conversations: any[],
  searchQuery: string
): any[] {
  if (!searchQuery.trim()) {
    return conversations
  }

  const searchLower = searchQuery.toLowerCase()
  
  return conversations.filter(conv => {
    // Check conversation name
    if (conv.name && conv.name.toLowerCase().includes(searchLower)) {
      return true
    }

    // Check message content
    try {
      const parsed = JSON.parse(conv.content || '{}')
      let activities: any[] = []
      
      if (parsed.text && typeof parsed.text === 'string') {
        const textParsed = JSON.parse(parsed.text)
        activities = Array.isArray(textParsed.activities) ? textParsed.activities : []
      } else if (Array.isArray(parsed.activities)) {
        activities = parsed.activities
      }

      // Search in message text
      return activities.some(activity => 
        activity.type === 'message' && 
        activity.text && 
        activity.text.toLowerCase().includes(searchLower)
      )
    } catch {
      return false
    }
  })
}
