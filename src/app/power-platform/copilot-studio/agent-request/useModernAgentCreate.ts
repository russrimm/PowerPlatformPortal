'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  asCreateStarted, asValidateResponse, clearOperation, followModernAgentImport, loadOperation, runModernAgentChecks,
  saveOperation, startModernAgentCreate, type ApiResult, type FollowCallbacks,
} from '@/lib/copilot-studio/modern-agent-client'
import {
  OperationSchema, type ImportStatusResponse, type ModernAgentOperation, type ValidateResponse,
} from '@/lib/copilot-studio/modern-agent-create-contracts'
import type { ModernAgentRequest } from '@/lib/schemas/modern-agent-request'

export type CreatedAgent = Extract<ImportStatusResponse, { state: 'succeeded' }>['agent']
export type CreateProblem = { status: number; body: unknown } | { message: string }

export type CreateState =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'checked'; result: ValidateResponse; checkedFor: string }
  | { phase: 'creating' }
  | { phase: 'running'; operation: ModernAgentOperation; progress: number | null; resumed: boolean; auditWarning: boolean }
  | { phase: 'stalled'; operation: ModernAgentOperation }
  | { phase: 'succeeded'; agent: CreatedAgent }
  | { phase: 'failed'; message: string }
  | { phase: 'problem'; problem: CreateProblem }

const problemOf = (result: Extract<ApiResult, { ok: false }>): CreateProblem =>
  result.network ? { message: 'The portal could not reach the server. Check your connection and try again. Nothing was changed.' } : { status: result.status, body: result.body }

/**
 * State for the dry run, the create request, and the follow-up of a running
 * import. The running import's identifiers are kept in sessionStorage, so a
 * refresh or a returning visit resumes watching it and never submits again.
 */
export function useModernAgentCreate() {
  const [state, setState] = useState<CreateState>({ phase: 'idle' })
  const controller = useRef<AbortController | null>(null)
  const busy = useRef(false)

  const callbacks = useCallback((operation: ModernAgentOperation, resumed: boolean, auditWarning: boolean): FollowCallbacks => ({
    onRunning: progress => setState({ phase: 'running', operation, progress, resumed, auditWarning }),
    onSucceeded: agent => { clearOperation(); setState({ phase: 'succeeded', agent }) },
    onFailed: message => { clearOperation(); setState({ phase: 'failed', message }) },
    onProblem: result => setState({ phase: 'problem', problem: problemOf(result) }),
    onStalled: () => setState({ phase: 'stalled', operation }),
  }), [])

  const follow = useCallback((operation: ModernAgentOperation, resumed: boolean, auditWarning = false) => {
    controller.current?.abort()
    const next = new AbortController()
    controller.current = next
    saveOperation(operation)
    void followModernAgentImport(operation, callbacks(operation, resumed, auditWarning), next.signal)
  }, [callbacks])

  // A refreshed page picks up an import that was already started; it only reads its status.
  useEffect(() => {
    const stored = loadOperation()
    if (!stored) return
    const next = new AbortController()
    controller.current = next
    void followModernAgentImport(stored, callbacks(stored, true, false), next.signal)
    return () => next.abort()
  }, [callbacks])

  const check = useCallback(async (request: ModernAgentRequest): Promise<ValidateResponse | null> => {
    if (busy.current) return null
    busy.current = true
    setState({ phase: 'checking' })
    try {
      const result = await runModernAgentChecks(request)
      const parsed = result.ok ? asValidateResponse(result.body) : null
      if (parsed) {
        setState({ phase: 'checked', result: parsed, checkedFor: JSON.stringify(request) })
        return parsed
      }
      setState({ phase: 'problem', problem: result.ok ? { message: 'The environment checks returned an unexpected response. Nothing was changed. Try again.' } : problemOf(result) })
      return null
    } finally {
      busy.current = false
    }
  }, [])

  const create = useCallback(async (request: ModernAgentRequest, fingerprint: string) => {
    if (busy.current) return
    busy.current = true
    setState({ phase: 'creating' })
    try {
      const result = await startModernAgentCreate(request, fingerprint)
      if (result.ok) {
        const started = asCreateStarted(result.body)
        if (started) follow(started.operation, false, Boolean(started.auditWarning))
        else setState({ phase: 'problem', problem: { message: 'The server answered, but the import could not be confirmed. Look for the solution named in the review under Solutions in the environment before trying again.' } })
        return
      }
      const body = result.body as { code?: string; operation?: unknown } | null
      const resumed = body?.code === 'create_in_progress' ? OperationSchema.safeParse(body.operation) : null
      if (resumed?.success) follow(resumed.data, true)
      else setState({ phase: 'problem', problem: problemOf(result) })
    } finally {
      busy.current = false
    }
  }, [follow])

  const resume = useCallback((operation: ModernAgentOperation) => follow(operation, true), [follow])

  const reset = useCallback(() => {
    controller.current?.abort()
    clearOperation()
    setState({ phase: 'idle' })
  }, [])

  return { state, check, create, resume, reset }
}
