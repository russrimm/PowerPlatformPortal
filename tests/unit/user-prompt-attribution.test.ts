import { describe, expect, it } from 'vitest'

import { accumulatePrompts, createPromptAccumulation } from '@/lib/power-platform/agentUserPrompts'

const NOW = Date.now()
const options = {
  environmentId: '00000000-0000-4000-8000-000000000001',
  environmentName: 'Fabrikam Dev',
  environmentInstanceUrl: 'https://fabrikam-dev.crm.dynamics.com',
}

const userMessage = (text: string, aadObjectId?: string) => ({
  type: 'message',
  from: { role: 1, id: 'hashed', ...(aadObjectId ? { aadObjectId } : {}) },
  text,
  timestamp: Math.floor(NOW / 1000),
})

describe('user prompt attribution', () => {
  it('counts prompts without an Entra object ID instead of dropping them silently', () => {
    const state = createPromptAccumulation()

    const result = accumulatePrompts(state, [{
      conversationtranscriptid: '1',
      name: 'conversation-1',
      conversationstarttime: new Date(NOW).toISOString(),
      _bot_conversationtranscriptid_value: '00000000-0000-4000-8000-0000000000b1',
      content: JSON.stringify([
        userMessage('Hello from a signed-in user', '00000000-0000-4000-8000-0000000000a1'),
        userMessage('Hello from an anonymous user'),
        userMessage('   '),
      ]),
    }], options)

    expect(result).toEqual({ promptsFound: 1, unattributedPrompts: 1 })
    expect(state.unattributedPrompts).toBe(1)
  })
})
