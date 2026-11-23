'use client';

import { useState, useEffect, useRef } from 'react';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface FlowAiChatPanelProps {
  flow: Record<string, unknown> | null;
  isOpen: boolean;
  onClose: () => void;
}

export default function FlowAiChatPanel({ flow, isOpen, onClose }: FlowAiChatPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Auto-scroll to bottom when messages change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    if (isOpen && flow) {
      inputRef.current?.focus();
    }
    if (!isOpen) {
      setMessages([]);
      setError(null);
      setInput('');
    }
  }, [isOpen, flow]);

  const sendMessage = async () => {
    const trimmed = input.trim();
    if (!trimmed || loading || !flow) return;

    const newUserMessage: ChatMessage = { role: 'user', content: trimmed };
    const updatedMessages = [...messages, newUserMessage];
    setMessages(updatedMessages);
    setInput('');
    setLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/power-platform/flows/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flowDefinition: flow,
          flowName: (flow as { name?: string; properties?: { displayName?: string } })?.properties?.displayName
            || (flow as { name?: string })?.name
            || 'Unnamed Flow',
          modelName: 'gpt-4o',
          // Pass history (excluding the latest user msg) + new message separately
          messages: updatedMessages.slice(0, -1),
          userMessage: trimmed,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Request failed');
      }
      setMessages(prev => [...prev, { role: 'assistant', content: data.analysis }]);
    } catch (err) {
      setError((err as Error).message || 'Failed to get response');
      // Remove the optimistic user message on error
      setMessages(prev => prev.slice(0, -1));
      setInput(trimmed);
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const suggestedPrompts = [
    'Explain this flow',
    'How can I modify this flow to',
    'What could go wrong with this flow?',
    'How do I add error handling?',
    'How do I add an approval step?',
  ];

  if (!isOpen) return null;

  return (
    <div className="fixed inset-y-0 right-0 z-[60] flex flex-col w-full max-w-lg bg-(--portal-standard-panel) shadow-2xl border-l border-(--portal-standard-border)">
      {/* Header */}
      <div className="portal-header flex items-center justify-between px-4 py-3 border-b border-(--portal-standard-border) flex-shrink-0">
        <div className="flex items-center gap-2">
          <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 text-(--portal-standard-info-text)" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
          </svg>
          <span className="font-semibold text-(--portal-standard-text) text-sm">Flow AI Assistant</span>
        </div>
        <button
          onClick={onClose}
          className="rounded-md p-1 text-(--portal-standard-muted) hover:text-(--portal-standard-muted) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          aria-label="Close AI panel"
        >
          <svg className="h-5 w-5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Messages area */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 && loading && (
          <div className="flex items-center gap-3 text-(--portal-standard-muted) text-sm">
            <svg className="animate-spin h-5 w-5 text-(--portal-standard-info-text)" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            Analyzing flow…
          </div>
        )}

        {messages.map((msg, i) => (
          <div
            key={i}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-(--portal-standard-action) text-white'
                  : 'portal-card border border-(--portal-standard-border) text-(--portal-standard-text)'
              }`}
            >
              {msg.content}
            </div>
          </div>
        ))}

        {/* Typing indicator while waiting for assistant reply */}
        {loading && messages.length > 0 && (
          <div className="flex justify-start">
            <div className="portal-card border border-(--portal-standard-border) rounded-lg px-3 py-2">
              <div className="flex gap-1 items-center h-4">
                <span className="w-2 h-2 bg-(--portal-standard-muted) rounded-full animate-bounce [animation-delay:0ms]"></span>
                <span className="w-2 h-2 bg-(--portal-standard-muted) rounded-full animate-bounce [animation-delay:150ms]"></span>
                <span className="w-2 h-2 bg-(--portal-standard-muted) rounded-full animate-bounce [animation-delay:300ms]"></span>
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-lg bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 text-sm text-(--portal-standard-danger-text)">
            <strong>Error:</strong> {error}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Suggested prompts — shown only before user sends anything */}
      {messages.length === 0 && !loading && (
        <div className="px-4 pb-2 flex-shrink-0">
          <p className="text-xs text-(--portal-standard-muted) mb-2">Suggested questions:</p>
          <div className="flex flex-wrap gap-1.5">
            {suggestedPrompts.map((prompt) => (
              <button
                key={prompt}
                onClick={() => {
                  setInput(prompt);
                  inputRef.current?.focus();
                }}
                className="text-xs px-2 py-1 rounded-full border border-(--portal-standard-border) text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30 transition-colors"
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Input area */}
      <div className="px-4 py-3 border-t border-(--portal-standard-border) flex-shrink-0">
        <div className="flex items-end gap-2">
          <textarea
            aria-label="Ask about this flow"
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask about this flow… (Enter to send, Shift+Enter for newline)"
            disabled={loading}
            rows={2}
            className="flex-1 resize-none rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-(--portal-standard-info-text) disabled:opacity-60"
          />
          <button
            onClick={sendMessage}
            disabled={!input.trim() || loading}
            className="flex-shrink-0 rounded-lg bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) disabled:opacity-50 disabled:cursor-not-allowed text-white p-2 focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) transition-colors"
            aria-label="Send message"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 20l18-8L3 4v6l13 2-13 2v6z" />
            </svg>
          </button>
        </div>
        <p className="mt-1 text-xs text-(--portal-standard-muted)">Powered by Azure OpenAI · Flow definition is sent server-side only</p>
      </div>
    </div>
  );
}
