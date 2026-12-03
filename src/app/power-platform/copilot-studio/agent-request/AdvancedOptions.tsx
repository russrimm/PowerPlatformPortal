'use client'

import type { ChangeEvent } from 'react'
import {
  MODERN_AGENT_LANGUAGE_OPTIONS, MODERN_AGENT_MODEL_OPTIONS, MODERN_AGENT_TONES,
  type ModernAgentDraft, type ModernAgentToneId,
} from '@/lib/copilot-studio/modern-agent-defaults'
import { MAX_DISPLAY_NAME_LENGTH } from '@/lib/copilot-studio/migration-commands'

type TextName = Exclude<keyof ModernAgentDraft, 'environmentId' | 'preset' | 'tone' | 'model' | 'language'>

interface FieldCopy {
  name: TextName
  label: string
  hint: string
  maxLength: number
  multiline?: boolean
  url?: boolean
}

const GROUPS: Array<{ title: string; description: string; fields: FieldCopy[] }> = [
  {
    title: 'Behavior',
    description: 'How the agent answers. The defaults suit most agents.',
    fields: [],
  },
  {
    title: 'Instructions and limits',
    description: 'Written for you from the name and purpose. Edit any part you want to control.',
    fields: [
      { name: 'audience', label: 'Intended users', hint: 'Who will use it, and what level of expertise to assume.', maxLength: 1000, multiline: true },
      { name: 'instructions', label: 'Working instructions', hint: 'Steps, questions to ask, tone, and answer format.', maxLength: 6000, multiline: true },
      { name: 'boundaries', label: 'Out of scope and safety rules', hint: 'What it must never do, including sensitive data and approvals.', maxLength: 2000, multiline: true },
      { name: 'escalation', label: 'Human handoff', hint: 'When it should stop and who to refer people to.', maxLength: 1000, multiline: true },
      { name: 'acceptance', label: 'Acceptance scenarios', hint: 'Example requests and expected outcomes. Saved for makers to evaluate; not run automatically.', maxLength: 3000, multiline: true },
    ],
  },
  {
    title: 'Knowledge and skills',
    description: 'Optional. Add a SharePoint folder or a reusable procedure.',
    fields: [
      { name: 'knowledgeName', label: 'Knowledge source name', hint: 'A short name for the reference material.', maxLength: 100 },
      { name: 'knowledgeUrl', label: 'SharePoint folder URL', hint: 'A direct folder URL under /sites/ or /teams/, not a sharing link. Access is confirmed after import.', maxLength: 2000, url: true },
      { name: 'procedureName', label: 'Reusable procedure name', hint: 'A focused task, such as Prepare a support summary.', maxLength: 100 },
      { name: 'procedure', label: 'Reusable procedure steps', hint: 'When to use it, inputs, ordered steps, output, and escalation.', maxLength: 4000, multiline: true },
      { name: 'integrations', label: 'Integrations to configure later', hint: 'Systems and operations to connect. Saved in request.json only; nothing is connected.', maxLength: 3000, multiline: true },
    ],
  },
  {
    title: 'Identity',
    description: 'Names and ownership. Defaults come from your name, the agent name, and the environment.',
    fields: [
      { name: 'owner', label: 'Business owner', hint: 'Person or team accountable for the agent. Saved in request.json only; it does not assign a platform role.', maxLength: 200 },
      { name: 'publisherPrefix', label: 'Publisher prefix', hint: 'The prefix of an existing publisher in the environment. Checking the environment finds the default one.', maxLength: 8 },
      { name: 'schemaName', label: 'Schema name', hint: 'The unique name. It must start with the publisher prefix and an underscore.', maxLength: 100 },
    ],
  },
]

const muted = 'text-[var(--portal-standard-muted)]'
const input = 'portal-input mt-2 min-h-11 w-full rounded-lg border px-3 py-2 text-sm'

function TextField({ field, value, placeholder, error, onChange }: {
  field: FieldCopy; value: string; placeholder?: string; error?: string; onChange: (value: string) => void
}) {
  const id = `adv-${field.name}`
  const props = {
    id, name: field.name, value, maxLength: field.maxLength,
    placeholder: placeholder ? `Default: ${placeholder.replace(/\s+/g, ' ').slice(0, 110)}${placeholder.length > 110 ? '…' : ''}` : undefined,
    'aria-invalid': Boolean(error),
    'aria-describedby': `${id}-hint${error ? ` ${id}-error` : ''}`,
    className: input,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
  }
  return (
    <div className={field.multiline ? 'sm:col-span-2' : ''}>
      <label htmlFor={id} className="text-sm font-medium">{field.label} <span className={`font-normal ${muted}`}>(optional)</span></label>
      {field.multiline ? <textarea {...props} rows={4} /> : <input {...props} type={field.url ? 'url' : 'text'} />}
      <p id={`${id}-hint`} className={`mt-1 text-xs ${muted}`}>{field.hint}</p>
      {error && <p id={`${id}-error`} className="mt-1 text-sm text-[var(--portal-standard-danger-text)]">{error}</p>}
    </div>
  )
}

/**
 * Everything optional, collapsed by default. Each empty field shows the value
 * that will be used, so nothing is hidden: a person can accept it or replace it.
 */
export default function AdvancedOptions({ draft, defaults, errors, open, aiDrafted, onToggle, onChange }: {
  draft: ModernAgentDraft
  defaults: Partial<Record<keyof ModernAgentDraft, string>>
  errors: Record<string, string>
  open: boolean
  aiDrafted: boolean
  onToggle: (open: boolean) => void
  onChange: <K extends keyof ModernAgentDraft>(name: K, value: ModernAgentDraft[K]) => void
}) {
  return (
    <details open={open} onToggle={event => onToggle(event.currentTarget.open)} className="portal-card rounded-2xl border p-5 sm:p-6">
      <summary className="cursor-pointer text-base font-semibold">Advanced options <span className={`text-sm font-normal ${muted}`}>(everything is optional)</span></summary>
      <p className={`mt-2 text-sm ${muted}`}>Leave these alone to use the defaults shown in each field. Nothing here is required.</p>
      {aiDrafted && <p role="note" className="mt-3 rounded-lg border border-[var(--portal-standard-border)] p-3 text-sm">The instructions and limits below were drafted by AI from your name and purpose. Read them before you continue.</p>}
      <div className="mt-5 space-y-7">
        {GROUPS.map(group => (
          <fieldset key={group.title} className="min-w-0">
            <legend className="text-sm font-semibold">{group.title}</legend>
            <p className={`mt-1 text-xs ${muted}`}>{group.description}</p>
            <div className="mt-4 grid gap-5 sm:grid-cols-2">
              {group.title === 'Behavior' && (
                <>
                  <fieldset className="sm:col-span-2">
                    <legend className="text-sm font-medium">Tone</legend>
                    <div className="mt-2 flex flex-wrap gap-3">
                      {MODERN_AGENT_TONES.map(tone => (
                        <label key={tone.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-[var(--portal-standard-border)] px-3 text-sm has-[:checked]:border-[var(--portal-standard-accent)]">
                          <input type="radio" name="tone" value={tone.id} checked={draft.tone === tone.id}
                            onChange={() => onChange('tone', tone.id as ModernAgentToneId)} />
                          {tone.label}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <div>
                    <label htmlFor="adv-model" className="text-sm font-medium">Reasoning model</label>
                    <select id="adv-model" value={draft.model} onChange={event => onChange('model', event.target.value)} className={input} aria-describedby="adv-model-hint">
                      <option value="">Default ({MODERN_AGENT_MODEL_OPTIONS.find(model => model.value === defaults.model)?.label ?? 'GPT-5'})</option>
                      {MODERN_AGENT_MODEL_OPTIONS.map(model => <option key={model.value} value={model.value}>{model.label}</option>)}
                    </select>
                    <p id="adv-model-hint" className={`mt-1 text-xs ${muted}`}>Authoring identifiers, not a live availability list. Confirm region and tenant controls in Copilot Studio.</p>
                  </div>
                  <div>
                    <label htmlFor="adv-language" className="text-sm font-medium">Primary language</label>
                    <select id="adv-language" value={draft.language} onChange={event => onChange('language', event.target.value)} className={input}>
                      <option value="">Default (your browser language, otherwise English)</option>
                      {MODERN_AGENT_LANGUAGE_OPTIONS.map(language => <option key={language.value} value={language.value}>{language.label}</option>)}
                    </select>
                  </div>
                </>
              )}
              {group.fields.map(field => (
                <TextField key={field.name} field={field} value={draft[field.name]} placeholder={defaults[field.name]}
                  error={errors[field.name]} onChange={value => onChange(field.name, value)} />
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      <p className={`mt-5 text-xs ${muted}`}>The agent name is limited to {MAX_DISPLAY_NAME_LENGTH} characters. Do not enter secrets: this text becomes part of the agent.</p>
    </details>
  )
}
