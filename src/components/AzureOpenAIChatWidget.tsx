'use client'

import React, { useState, useRef, useEffect, Fragment } from 'react'
import { useSession } from 'next-auth/react'
import { getCsrfCookieCandidates } from '@/lib/authCookies'
import AssistantLauncher from './AssistantLauncher'
import ChatPendingActionCard, { type ChatActionItem } from './chat/ChatPendingActionCard'

function getLocalCsrfToken(): string | null {
  if (typeof document === 'undefined') return null
  const cookieNames = getCsrfCookieCandidates()
  for (const name of cookieNames) {
    const cookie = document.cookie
      .split('; ')
      .find(c => c.startsWith(`${name}=`))
    if (cookie) {
      const value = decodeURIComponent(cookie.split('=')[1] ?? '')
      const token = value.split('|')[0] || null
      if (token) return token
    }
  }
  return null
}

type ActionItem = ChatActionItem

interface Message {
  role: 'user' | 'assistant'
  content: string
  timestamp: Date
  actions?: ActionItem[]
}

/** Collect visible page data from the DOM to provide as context to the AI */
function collectPageContext(): Record<string, unknown> {
  if (typeof window === 'undefined') return {}

  // If a modal/dialog is open, prioritize its content — this prevents the agent
  // from reading background list content (e.g. all flow cards) instead of the
  // item the user has actually opened.
  //
  // Multiple dialogs can be stacked (e.g. FlowsModal behind FlowDiagram).
  // The topmost dialog is the LAST one in the DOM, so we pick the last match.
  // We look for:
  //   1. The last element with role="dialog" that isn't hidden
  //   2. As a fallback, the last fixed full-screen overlay with a high z-index
  const allDialogs = Array.from(document.querySelectorAll('[role="dialog"]:not([aria-hidden="true"])'))
  const allOverlays = Array.from(document.querySelectorAll('.fixed.inset-0.z-50:not([aria-hidden="true"])'))
  const dialog =
    (allDialogs.length > 0 ? allDialogs[allDialogs.length - 1] : null) ??
    (allOverlays.length > 0 ? allOverlays[allOverlays.length - 1] : null) ??
    null

  const contentRoot = dialog ?? document.querySelector('main') ?? document.querySelector('[role="main"]') ?? document.body

  // Extract visible table data (headers + first 20 rows per table)
  const tables: string[] = []
  contentRoot.querySelectorAll('table').forEach(table => {
    const headers = Array.from(table.querySelectorAll('th'))
      .map(th => th.textContent?.trim() ?? '')
      .filter(Boolean)
    const rows = Array.from(table.querySelectorAll('tbody tr'))
      .slice(0, 20)
      .map(tr =>
        Array.from(tr.querySelectorAll('td'))
          .map(td => td.textContent?.trim() ?? '')
          .filter(Boolean)
          .join(' | ')
      )
      .filter(Boolean)
    if (headers.length > 0 || rows.length > 0) {
      const lines: string[] = []
      if (headers.length > 0) lines.push(headers.join(' | '))
      lines.push(...rows)
      tables.push(lines.join('\n'))
    }
  })

  // When inside a dialog, use the dialog heading; otherwise use the page h1
  const heading =
    (dialog
      ? dialog.querySelector('h2, h3, [id*="modal-title"]')?.textContent?.trim() ??
        dialog.querySelector('h1')?.textContent?.trim()
      : document.querySelector('h1')?.textContent?.trim()) ?? ''

  const mainContent = (contentRoot.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 4000)

  return {
    url: window.location.href,
    title: document.title,
    pageHeading: heading,
    mainContent,
    tables,
    ...(dialog ? { viewingModal: true } : {}),
  }
}

/** Render inline markdown (bold, inline code) into React nodes — no dangerouslySetInnerHTML */
function renderInline(text: string, baseKey: string): React.ReactNode {
  const parts: React.ReactNode[] = []
  let remaining = text
  let key = 0

  while (remaining.length > 0) {
    const boldMatch = remaining.match(/^([\s\S]*?)\*\*([\s\S]+?)\*\*([\s\S]*)$/)
    if (boldMatch) {
      if (boldMatch[1]) parts.push(<Fragment key={`${baseKey}-${key++}`}>{boldMatch[1]}</Fragment>)
      parts.push(<strong key={`${baseKey}-${key++}`} className="font-semibold text-neutral-100">{boldMatch[2]}</strong>)
      remaining = boldMatch[3]
      continue
    }

    const codeMatch = remaining.match(/^([\s\S]*?)`([\s\S]+?)`([\s\S]*)$/)
    if (codeMatch) {
      if (codeMatch[1]) parts.push(<Fragment key={`${baseKey}-${key++}`}>{codeMatch[1]}</Fragment>)
      parts.push(<code key={`${baseKey}-${key++}`} className="bg-neutral-700 rounded px-1 font-mono text-xs text-portal-accent-cyan-fg-on-dark">{codeMatch[2]}</code>)
      remaining = codeMatch[3]
      continue
    }

    parts.push(<Fragment key={`${baseKey}-${key++}`}>{remaining}</Fragment>)
    break
  }

  return <>{parts}</>
}

/** Render a markdown string into React nodes — no dangerouslySetInnerHTML */
function renderMarkdown(text: string): React.ReactNode {
  const lines = text.split('\n')
  const elements: React.ReactNode[] = []
  let listItems: { text: string; ordered: boolean }[] = []
  let listOrdered = false
  let tableRows: string[][] = []
  let tableHasHeader = false

  const isTableRow = (line: string) => /^\s*\|.+\|\s*$/.test(line)
  const parseTableCells = (line: string): string[] =>
    line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
  const isSeparatorRow = (cells: string[]) =>
    cells.length > 0 && cells.every(c => /^:?-{1,}:?$/.test(c.trim()))

  const flushTable = (key: string) => {
    if (tableRows.length === 0) return
    const headerRow = tableHasHeader ? tableRows[0] : null
    const bodyRows = tableHasHeader ? tableRows.slice(1) : tableRows
    elements.push(
      <div key={key} className="overflow-x-auto my-2 rounded-md border border-neutral-700/60 shadow-sm">
        <table aria-label="Chat response table" className="w-full text-xs border-collapse">
          {headerRow && (
            <thead>
              <tr className="bg-portal-accent-cyan-bg-on-dark border-b border-portal-accent-cyan-border-on-dark">
                {headerRow.map((h, hi) => (
                  <th scope="col" key={hi} className="px-3 py-2 text-left text-white/90 font-semibold whitespace-nowrap tracking-wide">
                    {renderInline(h, `${key}-th${hi}`)}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {bodyRows.map((row, ri) => (
              <tr
                key={ri}
                className={`border-b border-neutral-700/40 transition-colors hover:bg-neutral-700/30 ${ri % 2 === 0 ? 'bg-neutral-800/20' : 'bg-neutral-800/40'}`}
              >
                {row.map((cell, ci) => (
                  <td key={ci} className="px-3 py-1.5 text-neutral-300 whitespace-nowrap">
                    {renderInline(cell, `${key}-td${ri}-${ci}`)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
    tableRows = []
    tableHasHeader = false
  }

  const flushList = (key: string) => {
    if (listItems.length === 0) return
    const Tag = listOrdered ? 'ol' : 'ul'
    elements.push(
      <Tag
        key={key}
        className={`${listOrdered ? 'list-decimal' : 'list-disc'} list-inside space-y-0.5 my-1 pl-2`}
      >
        {listItems.map((li, i) => (
          <li key={i} className="text-sm">
            {renderInline(li.text, `${key}-li${i}`)}
          </li>
        ))}
      </Tag>
    )
    listItems = []
  }

  lines.forEach((line, i) => {
    // Handle markdown table rows (must come before list/heading checks)
    if (isTableRow(line)) {
      flushList(`pre-tbl-${i}`)
      const cells = parseTableCells(line)
      if (isSeparatorRow(cells)) {
        // Separator row means the last collected row is the header
        tableHasHeader = true
        return
      }
      tableRows.push(cells)
      return
    }

    // Flush any accumulated table before processing other content
    if (tableRows.length > 0) {
      flushTable(`tbl-${i}`)
    }

    const ulMatch = line.match(/^[-*]\s+(.+)/)
    const olMatch = line.match(/^\d+\.\s+(.+)/)
    const h1Match = line.match(/^# (.+)/)
    const h2Match = line.match(/^## (.+)/)
    const h3Match = line.match(/^### (.+)/)

    if (ulMatch) {
      if (listItems.length > 0 && listOrdered) flushList(`list-${i}`)
      listOrdered = false
      listItems.push({ text: ulMatch[1], ordered: false })
      return
    }
    if (olMatch) {
      if (listItems.length > 0 && !listOrdered) flushList(`list-${i}`)
      listOrdered = true
      listItems.push({ text: olMatch[1], ordered: true })
      return
    }

    flushList(`pre-${i}`)

    if (h1Match || h2Match || h3Match) {
      const content = (h3Match?.[1] ?? h2Match?.[1] ?? h1Match?.[1]) ?? ''
      const cn = h1Match
        ? 'text-sm font-bold text-portal-accent-cyan-fg-on-dark mt-2 mb-1'
        : 'text-sm font-semibold text-neutral-200 mt-2 mb-0.5'
      elements.push(<p key={i} className={cn}>{renderInline(content, `h-${i}`)}</p>)
    } else if (/^[-—]{3,}$/.test(line.trim())) {
      elements.push(<hr key={i} className="border-neutral-700 my-2" />)
    } else if (line.trim() === '') {
      if (elements.length > 0) elements.push(<div key={i} className="h-1" />)
    } else {
      elements.push(
        <p key={i} className="text-sm">
          {renderInline(line, `line-${i}`)}
        </p>
      )
    }
  })

  flushList('final')
  flushTable('final-tbl')
  return <>{elements}</>
}

export interface AzureOpenAIChatWidgetProps {
  initiallyExpanded?: boolean
}

export default function AzureOpenAIChatWidget({ initiallyExpanded = false }: AzureOpenAIChatWidgetProps = {}) {
  const [isExpanded, setIsExpanded] = useState(initiallyExpanded)
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const launcherRef = useRef<HTMLButtonElement>(null)
  const { status } = useSession()

  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    messagesEndRef.current?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' })
  }, [messages])

  useEffect(() => {
    if (isExpanded) inputRef.current?.focus()
    else if (initiallyExpanded) launcherRef.current?.focus()
  }, [isExpanded, initiallyExpanded])

  if (status !== 'authenticated') return null

  const sendMessage = async () => {
    if (!input.trim() || isLoading) return

    const userMessage: Message = {
      role: 'user',
      content: input.trim(),
      timestamp: new Date(),
    }

    const updatedMessages = [...messages, userMessage]
    setMessages(updatedMessages)
    setInput('')
    setIsLoading(true)

    try {
      const csrf = getLocalCsrfToken()
      const pageContext = collectPageContext()

      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrf ? { 'x-csrf-token': csrf } : {}),
        },
        body: JSON.stringify({
          messages: updatedMessages.map(m => ({ role: m.role, content: m.content })),
          pageContext,
        }),
      })

      if (!res.ok) {
        let errMsg = `Request failed (${res.status})`
        try {
          const errData = await res.json()
          if (errData?.error) errMsg = errData.error
        } catch {
          /* ignore */
        }
        throw new Error(errMsg)
      }

      const data = await res.json()
      setMessages(prev => [
        ...prev,
        {
          role: 'assistant',
          content: data.message ?? 'No response received.',
          timestamp: new Date(),
          actions: Array.isArray(data.actions) && data.actions.length > 0 ? data.actions : undefined,
        },
      ])
    } catch (error) {
      const errText =
        error instanceof Error ? error.message : 'An unexpected error occurred.'
      setMessages(prev => [
        ...prev,
        {
          role: 'assistant',
          content: `Sorry, I encountered an error: ${errText}`,
          timestamp: new Date(),
        },
      ])
    } finally {
      setIsLoading(false)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendMessage()
    }
  }

  const clearChat = () => {
    setMessages([])
  }

  // Don't render if not authenticated
  if (status !== 'authenticated') return null

  if (!isExpanded) {
    return (
      <AssistantLauncher ref={launcherRef} onOpen={() => setIsExpanded(true)} />
    )
  }

  return (
    <div className="fixed bottom-24 right-4 sm:bottom-6 sm:right-6 z-50 w-[92vw] max-w-sm sm:w-96 h-[70vh] sm:h-[600px] bg-neutral-900 border border-portal-accent-cyan-border-on-dark rounded-lg shadow-2xl flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 bg-portal-accent-cyan-bg-on-dark border-b border-portal-accent-cyan-border-on-dark">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 rounded-full bg-portal-accent-cyan-bg-on-dark flex items-center justify-center">
            <svg
              className="w-4 h-4 text-portal-accent-cyan-fg-on-dark"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M13 10V3L4 14h7v7l9-11h-7z"
              />
            </svg>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-neutral-100">Power Platform Assistant</h3>
            <p className="text-xs text-portal-accent-cyan-fg-on-dark">Tenant-aware assistant</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <button
              onClick={clearChat}
              className="text-neutral-500 hover:text-neutral-300 transition-colors p-1 rounded"
              title="Clear conversation"
              aria-label="Clear conversation"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                />
              </svg>
            </button>
          )}
          <button
            onClick={() => setIsExpanded(false)}
            className="text-neutral-400 hover:text-neutral-200 transition-colors p-1 rounded"
            aria-label="Minimize chat"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M19 9l-7 7-7-7"
              />
            </svg>
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.length === 0 && (
          <div className="text-center text-neutral-500 py-8">
            <svg
              className="w-12 h-12 mx-auto mb-3 text-portal-accent-cyan-fg-on-dark"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M13 10V3L4 14h7v7l9-11h-7z"
              />
            </svg>
            <p className="text-sm">Ask about what you&rsquo;re seeing</p>
            <p className="text-xs mt-1 opacity-70">
              or anything in the tenant — users, groups, flows, policies, Azure resources
            </p>
          </div>
        )}

        {messages.map((message, index) => (
          <div
            key={index}
            className={`flex flex-col ${message.role === 'user' ? 'items-end' : 'items-start w-full'}`}
          >
            <div
              className={`rounded-lg px-4 py-2 ${
                message.role === 'user'
                  ? 'max-w-[85%] bg-portal-accent-cyan-bg-on-dark text-white/90 border border-portal-accent-cyan-border-on-dark'
                  : 'w-full bg-neutral-800/60 text-neutral-200 border border-neutral-700'
              }`}
            >
              {message.role === 'assistant' ? (
                <div className="min-w-0">{renderMarkdown(message.content)}</div>
              ) : (
                <p className="text-sm whitespace-pre-wrap">{message.content}</p>
              )}

              {/* Action items (e.g. added user to group, reset password) */}
              {message.actions && message.actions.length > 0 && (
                <div className="mt-2 space-y-1 border-t border-neutral-700/50 pt-2">
                  {message.actions.map((action, ai) =>
                    action.status ? (
                      <ChatPendingActionCard
                        key={ai}
                        action={action}
                        onResolved={next =>
                          setMessages(prev =>
                            prev.map((m, mi) =>
                              mi === index
                                ? { ...m, actions: m.actions?.map((a, i) => (i === ai ? next : a)) }
                                : m,
                            ),
                          )
                        }
                      />
                    ) : (
                    <div
                      key={ai}
                      role="status"
                      className={`flex items-start gap-1.5 text-xs rounded px-2 py-1 ${
                        action.success
                          ? 'bg-green-900/30 text-green-400 border border-green-800/40'
                          : 'bg-red-900/30 text-red-400 border border-red-800/40'
                      }`}
                    >
                      <span className="shrink-0">{action.success ? '✓' : '✗'}</span>
                      <span className="font-medium">{action.label}</span>
                      {action.detail && <span className="opacity-70 ml-1">— {action.detail}</span>}
                    </div>
                    ),
                  )}
                  {/* Sensitive data (e.g. temporary passwords) shown in a highlighted secure box */}
                  {message.actions
                    .filter(a => a.sensitiveData)
                    .map((a, si) => (
                      <div key={`s-${si}`} className="mt-1 bg-amber-900/30 border border-amber-700/40 rounded px-2 py-1.5">
                        <p className="text-xs text-amber-400 font-medium">{a.sensitiveData!.label}</p>
                        <p className="text-sm font-mono text-amber-200 mt-0.5 select-all">{a.sensitiveData!.value}</p>
                      </div>
                    ))}
                </div>
              )}

              <p className="text-xs mt-1 opacity-50">
                {message.timestamp.toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </p>
            </div>
          </div>
        ))}

        {isLoading && (
          <div className="flex justify-start">
            <div className="bg-neutral-800/60 border border-neutral-700 rounded-lg px-4 py-2">
              <div className="flex items-center gap-2">
                <div className="flex gap-1">
                  <span
                    className="w-2 h-2 bg-portal-accent-cyan-chart-on-dark rounded-full animate-bounce"
                    style={{ animationDelay: '0ms' }}
                  />
                  <span
                    className="w-2 h-2 bg-portal-accent-cyan-chart-on-dark rounded-full animate-bounce"
                    style={{ animationDelay: '150ms' }}
                  />
                  <span
                    className="w-2 h-2 bg-portal-accent-cyan-chart-on-dark rounded-full animate-bounce"
                    style={{ animationDelay: '300ms' }}
                  />
                </div>
                <span className="text-xs text-neutral-400">Thinking…</span>
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="p-4 bg-neutral-900/80 border-t border-portal-accent-cyan-border-on-dark">
        <div className="flex gap-2">
          <textarea
            ref={inputRef}
            aria-label="Message Power Platform Assistant"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask about what you're seeing or anything in the tenant…"
            rows={2}
            className="flex-1 px-3 py-2 bg-neutral-800/60 border border-neutral-700 rounded-lg text-neutral-100 placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-[color:var(--portal-standard-focus)] focus:border-[color:var(--portal-standard-focus)] text-sm resize-none"
            style={{ minHeight: '3.75rem', maxHeight: '8rem', overflowY: 'auto' }}
            disabled={isLoading}
          />
          <button
            onClick={sendMessage}
            disabled={isLoading || !input.trim()}
            className="px-3 py-2 bg-portal-accent-cyan-solid hover:bg-portal-accent-cyan-solid-hover disabled:bg-neutral-700 disabled:text-neutral-500 text-white rounded-lg transition-colors disabled:cursor-not-allowed self-end"
            aria-label="Send message"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M3 12l18-9-5.5 18-3.5-7-9-2z"
              />
            </svg>
          </button>
        </div>
        <p className="text-xs text-neutral-400 mt-2">Enter to send · Shift+Enter for new line</p>
      </div>
    </div>
  )
}
