"use client"

import { useState, useRef, useEffect } from "react"
import { XMarkIcon, PaperAirplaneIcon, ChatBubbleLeftRightIcon, ChevronDownIcon } from "@heroicons/react/24/outline"
import { formatAbsoluteDateTime, formatTimeOfDay } from "@/lib/time"

interface Message {
  role: "user" | "assistant" | "system"
  content: string
  timestamp: Date
}

interface DataAssistantProps {
  dataContext: {
    environments?: any[]
    selectedEnvironment?: any
    solutions?: any[]
    flows?: any[]
    apps?: any[]
    bots?: any[]
    connectors?: any[]
    tables?: any[]
    teams?: any[]
    users?: any[]
    auditLogs?: any[]
    conversationTranscripts?: any[]
    storageData?: any
    [key: string]: any
  }
}

export default function DataAssistant({ dataContext }: DataAssistantProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [isMinimized, setIsMinimized] = useState(false)
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "system",
      content: "I'm your Power Platform Data Assistant. I can answer questions about your environments, solutions, flows, apps, connectors, and more. What would you like to know?",
      timestamp: new Date()
    }
  ])
  const [input, setInput] = useState("")
  const [isThinking, setIsThinking] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [messages])

  // Focus input when opened
  useEffect(() => {
    if (isOpen && !isMinimized) {
      inputRef.current?.focus()
    }
  }, [isOpen, isMinimized])

  // Prepare context summary for AI
  const prepareContextSummary = () => {
    const summary: string[] = []
    
    if (dataContext.environments?.length) {
      summary.push(`${dataContext.environments.length} environments available`)
    }
    if (dataContext.selectedEnvironment) {
      summary.push(`Currently viewing: ${dataContext.selectedEnvironment.properties?.displayName || 'environment'}`)
    }
    if (dataContext.solutions?.length) {
      summary.push(`${dataContext.solutions.length} solutions`)
    }
    if (dataContext.flows?.length) {
      summary.push(`${dataContext.flows.length} flows`)
    }
    if (dataContext.apps?.length) {
      summary.push(`${dataContext.apps.length} apps`)
    }
    if (dataContext.bots?.length) {
      summary.push(`${dataContext.bots.length} bots`)
    }
    if (dataContext.connectors?.length) {
      summary.push(`${dataContext.connectors.length} connectors`)
    }
    if (dataContext.tables?.length) {
      summary.push(`${dataContext.tables.length} Dataverse tables`)
    }
    if (dataContext.teams?.length) {
      summary.push(`${dataContext.teams.length} teams`)
    }
    if (dataContext.auditLogs?.length) {
      summary.push(`${dataContext.auditLogs.length} audit log entries`)
    }
    
    return summary.join(", ")
  }

  // Generate AI response based on data context
  const generateResponse = async (userQuestion: string): Promise<string> => {
    const question = userQuestion.toLowerCase()
    
    // Environment queries
    if (question.includes("how many environment") || question.includes("number of environment")) {
      const count = dataContext.environments?.length || 0
      return `There ${count === 1 ? 'is' : 'are'} **${count} environment${count === 1 ? '' : 's'}** available in your tenant.`
    }
    
    if (question.includes("list environment") || question.includes("show environment")) {
      const envs = dataContext.environments || []
      if (envs.length === 0) return "No environments are currently loaded."
      
      const list = envs.slice(0, 10).map((env: any) => 
        `- **${env.properties?.displayName || env.name}** (${env.properties?.environmentType || 'Unknown type'})`
      ).join("\n")
      
      return `Here are the environments:\n\n${list}${envs.length > 10 ? `\n\n...and ${envs.length - 10} more` : ''}`
    }
    
    if (question.includes("current environment") || question.includes("selected environment")) {
      if (!dataContext.selectedEnvironment) {
        return "No environment is currently selected."
      }
      const env = dataContext.selectedEnvironment
      return `You're viewing **${env.properties?.displayName || env.name}**\n- Type: ${env.properties?.environmentType || 'Unknown'}\n- Region: ${env.location || 'Unknown'}\n- State: ${env.properties?.states?.runtime?.id || 'Unknown'}`
    }
    
    // Solution queries
    if (question.includes("solution")) {
      const solutions = dataContext.solutions || []
      if (solutions.length === 0) return "No solutions data is currently loaded. Click the Solutions button to view them."
      
      if (question.includes("how many") || question.includes("count")) {
        return `There ${solutions.length === 1 ? 'is' : 'are'} **${solutions.length} solution${solutions.length === 1 ? '' : 's'}** in this environment.`
      }
      
      if (question.includes("managed")) {
        const managed = solutions.filter((s: any) => s.ismanaged)
        return `There are **${managed.length} managed solutions** out of ${solutions.length} total.`
      }
      
      if (question.includes("unmanaged")) {
        const unmanaged = solutions.filter((s: any) => !s.ismanaged)
        return `There are **${unmanaged.length} unmanaged solutions** out of ${solutions.length} total.`
      }
      
      const list = solutions.slice(0, 5).map((sol: any) => 
        `- **${sol.friendlyname || sol.uniquename}** (${sol.ismanaged ? 'Managed' : 'Unmanaged'})`
      ).join("\n")
      
      return `Solutions in this environment:\n\n${list}${solutions.length > 5 ? `\n\n...and ${solutions.length - 5} more` : ''}`
    }
    
    // Flow queries
    if (question.includes("flow") || question.includes("workflow")) {
      const flows = dataContext.flows || []
      if (flows.length === 0) return "No flows data is currently loaded. Click the Flows button to view them."
      
      if (question.includes("how many") || question.includes("count")) {
        return `There ${flows.length === 1 ? 'is' : 'are'} **${flows.length} flow${flows.length === 1 ? '' : 's'}** in this environment.`
      }
      
      if (question.includes("enabled") || question.includes("active")) {
        const enabled = flows.filter((f: any) => f.properties?.state === "Started")
        return `**${enabled.length} flows** are currently enabled/active out of ${flows.length} total.`
      }
      
      if (question.includes("disabled") || question.includes("stopped")) {
        const disabled = flows.filter((f: any) => f.properties?.state !== "Started")
        return `**${disabled.length} flows** are currently disabled/stopped out of ${flows.length} total.`
      }
      
      const list = flows.slice(0, 5).map((flow: any) => 
        `- **${flow.properties?.displayName || flow.name}** (${flow.properties?.state || 'Unknown state'})`
      ).join("\n")
      
      return `Flows in this environment:\n\n${list}${flows.length > 5 ? `\n\n...and ${flows.length - 5} more` : ''}`
    }
    
    // App queries
    if (question.includes("app") && !question.includes("appmodule")) {
      const apps = dataContext.apps || []
      if (apps.length === 0) return "No apps data is currently loaded. Click the Apps button to view them."
      
      if (question.includes("how many") || question.includes("count")) {
        return `There ${apps.length === 1 ? 'is' : 'are'} **${apps.length} app${apps.length === 1 ? '' : 's'}** in this environment.`
      }
      
      if (question.includes("canvas")) {
        const canvas = apps.filter((a: any) => a.properties?.appType === "Canvas")
        return `There are **${canvas.length} canvas apps** out of ${apps.length} total.`
      }
      
      if (question.includes("model")) {
        const model = apps.filter((a: any) => a.properties?.appType === "Model")
        return `There are **${model.length} model-driven apps** out of ${apps.length} total.`
      }
      
      const list = apps.slice(0, 5).map((app: any) => 
        `- **${app.properties?.displayName || app.name}** (${app.properties?.appType || 'Unknown type'})`
      ).join("\n")
      
      return `Apps in this environment:\n\n${list}${apps.length > 5 ? `\n\n...and ${apps.length - 5} more` : ''}`
    }
    
    // Bot queries
    if (question.includes("bot") || question.includes("copilot") || question.includes("agent")) {
      const bots = dataContext.bots || []
      if (bots.length === 0) return "No bots/copilots data is currently loaded. Click the Bots button to view them."
      
      if (question.includes("how many") || question.includes("count")) {
        return `There ${bots.length === 1 ? 'is' : 'are'} **${bots.length} bot/copilot${bots.length === 1 ? '' : 's'}** in this environment.`
      }
      
      const list = bots.slice(0, 5).map((bot: any) => 
        `- **${bot.name || bot.botid}**`
      ).join("\n")
      
      return `Bots/Copilots in this environment:\n\n${list}${bots.length > 5 ? `\n\n...and ${bots.length - 5} more` : ''}`
    }
    
    // Connector queries
    if (question.includes("connector")) {
      const connectors = dataContext.connectors || []
      if (connectors.length === 0) return "No connectors data is currently loaded. Click the Connectors button to view them."
      
      if (question.includes("how many") || question.includes("count")) {
        return `There ${connectors.length === 1 ? 'is' : 'are'} **${connectors.length} connector${connectors.length === 1 ? '' : 's'}** configured in this environment.`
      }
      
      if (question.includes("custom")) {
        const custom = connectors.filter((c: any) => c.properties?.connectionParameters?.length > 0)
        return `There are approximately **${custom.length} custom connectors** out of ${connectors.length} total.`
      }
      
      const list = connectors.slice(0, 5).map((conn: any) => 
        `- **${conn.properties?.displayName || conn.name}**`
      ).join("\n")
      
      return `Connectors in this environment:\n\n${list}${connectors.length > 5 ? `\n\n...and ${connectors.length - 5} more` : ''}`
    }
    
    // Table queries
    if (question.includes("table") || question.includes("dataverse")) {
      const tables = dataContext.tables || []
      if (tables.length === 0) return "No Dataverse tables data is currently loaded. Click the Tables button to view them."
      
      if (question.includes("how many") || question.includes("count")) {
        return `There ${tables.length === 1 ? 'is' : 'are'} **${tables.length} Dataverse table${tables.length === 1 ? '' : 's'}** in this environment.`
      }
      
      if (question.includes("custom")) {
        const custom = tables.filter((t: any) => t.LogicalName?.includes("_"))
        return `There are approximately **${custom.length} custom tables** out of ${tables.length} total.`
      }
      
      const list = tables.slice(0, 5).map((table: any) => 
        `- **${table.DisplayName?.UserLocalizedLabel?.Label || table.LogicalName}**`
      ).join("\n")
      
      return `Dataverse tables:\n\n${list}${tables.length > 5 ? `\n\n...and ${tables.length - 5} more` : ''}`
    }
    
    // Audit queries
    if (question.includes("audit")) {
      const audits = dataContext.auditLogs || []
      if (audits.length === 0) return "No audit logs are currently loaded. Click the Auditing button to view them."
      
      if (question.includes("how many") || question.includes("count")) {
        return `There ${audits.length === 1 ? 'is' : 'are'} **${audits.length} audit log entr${audits.length === 1 ? 'y' : 'ies'}** loaded.`
      }
      
      if (question.includes("recent")) {
        const recent = audits.slice(0, 5).map((audit: any) => 
          `- **${audit.action || audit.operation}** on ${audit.createdon ? formatAbsoluteDateTime(audit.createdon, 'Unknown date') : 'Unknown date'}`
        ).join("\n")
        return `Recent audit entries:\n\n${recent}`
      }
      
      return `There are **${audits.length} audit log entries** currently loaded. You can view details by clicking the Auditing button.`
    }
    
    // Storage queries
    if (question.includes("storage") || question.includes("capacity")) {
      const storage = dataContext.storageData
      if (!storage) return "No storage/capacity data is currently loaded."
      
      return `Storage information is available. Check the Storage Analytics tab for detailed capacity metrics and usage trends.`
    }
    
    // Help/available data
    if (question.includes("help") || question.includes("what can you") || question.includes("available")) {
      const contextSummary = prepareContextSummary()
      return `I can help you understand your Power Platform data. Currently loaded: ${contextSummary || 'No data loaded yet'}.\n\nYou can ask me questions like:\n- "How many environments?"\n- "List all solutions"\n- "How many flows are enabled?"\n- "Show me the canvas apps"\n- "How many connectors?"\n- "What tables are available?"\n- "Show recent audit logs"`
    }
    
    // Default fallback
    const contextSummary = prepareContextSummary()
    return `I'm not sure how to answer that specific question yet. I have access to: ${contextSummary || 'No data currently loaded'}.\n\nTry asking about environments, solutions, flows, apps, bots, connectors, tables, or audit logs. For example: "How many flows are enabled?" or "List all solutions"`
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!input.trim() || isThinking) return

    const userMessage: Message = {
      role: "user",
      content: input.trim(),
      timestamp: new Date()
    }

    setMessages(prev => [...prev, userMessage])
    setInput("")
    setIsThinking(true)

    try {
      const response = await generateResponse(input.trim())
      
      const assistantMessage: Message = {
        role: "assistant",
        content: response,
        timestamp: new Date()
      }

      setMessages(prev => [...prev, assistantMessage])
    } catch {
      const errorMessage: Message = {
        role: "assistant",
        content: "Sorry, I encountered an error processing your question. Please try again.",
        timestamp: new Date()
      }
      setMessages(prev => [...prev, errorMessage])
    } finally {
      setIsThinking(false)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      handleSubmit(e as any)
    }
  }

  // Floating button when closed
  if (!isOpen) {
    return (
      <button
        onClick={() => setIsOpen(true)}
        className="fixed bottom-6 right-6 z-40 p-4 bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) text-white rounded-full shadow-lg transition-all hover:scale-110"
        aria-label="Open data assistant"
      >
        <ChatBubbleLeftRightIcon className="w-6 h-6" />
      </button>
    )
  }

  // Chat panel
  return (
    <div className="fixed bottom-6 right-6 z-40 flex flex-col bg-gray-800 rounded-lg shadow-2xl border border-gray-700 w-96 transition-all">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700 bg-gray-900 rounded-t-lg">
        <div className="flex items-center gap-2">
          <ChatBubbleLeftRightIcon className="w-5 h-5 text-(--portal-standard-info-text)" />
          <h3 className="text-sm font-semibold text-white">Data Assistant</h3>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsMinimized(!isMinimized)}
            className="text-(--portal-standard-muted) hover:text-white transition-colors"
            aria-label={isMinimized ? "Expand" : "Minimize"}
          >
            <ChevronDownIcon className={`w-5 h-5 transition-transform ${isMinimized ? "rotate-180" : ""}`} />
          </button>
          <button
            onClick={() => setIsOpen(false)}
            className="text-(--portal-standard-muted) hover:text-white transition-colors"
            aria-label="Close"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>
      </div>

      {!isMinimized && (
        <>
          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4 h-96 bg-gray-900">
            {messages.map((msg, idx) => (
              <div
                key={idx}
                className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[85%] px-4 py-2 rounded-lg ${
                    msg.role === "user"
                      ? "bg-(--portal-standard-action) text-white"
                      : msg.role === "system"
                      ? "bg-gray-800 text-gray-300 border border-gray-700"
                      : "bg-gray-800 text-gray-100 border border-gray-700"
                  }`}
                >
                  <div className="text-sm whitespace-pre-wrap break-words">
                    {msg.content.split("**").map((part, i) => 
                      i % 2 === 0 ? part : <strong key={i}>{part}</strong>
                    )}
                  </div>
                  <div className="text-xs mt-1 opacity-60">
                    {formatTimeOfDay(msg.timestamp)}
                  </div>
                </div>
              </div>
            ))}
            {isThinking && (
              <div className="flex justify-start">
                <div className="bg-gray-800 text-gray-300 px-4 py-2 rounded-lg border border-gray-700">
                  <div className="flex items-center gap-2">
                    <div className="flex gap-1">
                      <div className="w-2 h-2 bg-blue-400 rounded-full animate-bounce" style={{ animationDelay: "0ms" }}></div>
                      <div className="w-2 h-2 bg-blue-400 rounded-full animate-bounce" style={{ animationDelay: "150ms" }}></div>
                      <div className="w-2 h-2 bg-blue-400 rounded-full animate-bounce" style={{ animationDelay: "300ms" }}></div>
                    </div>
                    <span className="text-xs">Thinking...</span>
                  </div>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Input */}
          <form onSubmit={handleSubmit} className="p-4 border-t border-gray-700 bg-gray-900 rounded-b-lg">
            <div className="flex gap-2">
              <textarea
                ref={inputRef}
                aria-label="Ask about your data"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Ask about your data..."
                className="flex-1 px-3 py-2 bg-gray-900 border border-gray-700 rounded text-white placeholder-gray-500 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) resize-none"
                rows={1}
                disabled={isThinking}
              />
              <button
                type="submit"
                disabled={!input.trim() || isThinking}
                className="px-3 py-2 bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) disabled:bg-gray-700 disabled:cursor-not-allowed text-white rounded transition-colors"
                aria-label="Send message"
              >
                <PaperAirplaneIcon className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-(--portal-standard-muted) mt-2">
              Press Enter to send, Shift+Enter for new line
            </p>
          </form>
        </>
      )}
    </div>
  )
}
