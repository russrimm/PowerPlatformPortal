'use client'

import {
ArrowPathIcon,
BriefcaseIcon,
BuildingOfficeIcon,
CameraIcon,
CheckCircleIcon,
ExclamationTriangleIcon,
IdentificationIcon,
InformationCircleIcon,
MapPinIcon,
PencilSquareIcon,
PhoneIcon,
PlusIcon,
SparklesIcon,
UserCircleIcon,
XMarkIcon
} from '@heroicons/react/24/outline'
import { useSearchParams } from 'next/navigation'
import type { ChangeEvent,FormEvent,KeyboardEvent } from 'react'
import { useCallback,useEffect,useMemo,useRef,useState } from 'react'

// ─────────────────────────────────── Types ────────────────────────────────────

export interface ProfileData {
  id?: string
  displayName?: string | null
  givenName?: string | null
  surname?: string | null
  userPrincipalName?: string | null
  mail?: string | null
  jobTitle?: string | null
  department?: string | null
  officeLocation?: string | null
  companyName?: string | null
  employeeId?: string | null
  employeeType?: string | null
  mobilePhone?: string | null
  businessPhones?: string[] | null
  preferredLanguage?: string | null
  city?: string | null
  state?: string | null
  country?: string | null
  streetAddress?: string | null
  postalCode?: string | null
  usageLocation?: string | null
  aboutMe?: string | null
  mySite?: string | null
  preferredName?: string | null
  skills?: string[] | null
  interests?: string[] | null
  pastProjects?: string[] | null
  responsibilities?: string[] | null
  schools?: string[] | null
  birthday?: string | null
  hireDate?: string | null
}

type TabKey = 'experience' | 'about' | 'contact' | 'interests' | 'activity'

type ToastVariant = 'success' | 'error' | 'info'

interface Toast {
  id: number
  variant: ToastVariant
  message: string
}

interface FormState {
  displayName: string
  givenName: string
  surname: string
  preferredName: string
  jobTitle: string
  department: string
  officeLocation: string
  mobilePhone: string
  businessPhones: string[]
  city: string
  state: string
  country: string
  streetAddress: string
  postalCode: string
  preferredLanguage: string
  aboutMe: string
  mySite: string
  skills: string[]
  interests: string[]
  pastProjects: string[]
  responsibilities: string[]
  schools: string[]
}

const STRING_FIELDS = [
  'displayName',
  'givenName',
  'surname',
  'preferredName',
  'jobTitle',
  'department',
  'officeLocation',
  'mobilePhone',
  'city',
  'state',
  'country',
  'streetAddress',
  'postalCode',
  'preferredLanguage',
  'aboutMe',
  'mySite',
] as const

const TAG_FIELDS = [
  'businessPhones',
  'skills',
  'interests',
  'pastProjects',
  'responsibilities',
  'schools',
] as const

const TABS: { key: TabKey; label: string }[] = [
  { key: 'experience', label: 'Experience' },
  { key: 'about', label: 'About Me' },
  { key: 'contact', label: 'Contact Details' },
  { key: 'interests', label: 'Interests & Education' },
]

// ───────────────────────────── Helpers ────────────────────────────────────

function toForm(profile: ProfileData | null): FormState {
  const safe = profile ?? {}
  const stringOrEmpty = (v: unknown) => (typeof v === 'string' ? v : '')
  const arrayOrEmpty = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []

  return {
    displayName: stringOrEmpty(safe.displayName),
    givenName: stringOrEmpty(safe.givenName),
    surname: stringOrEmpty(safe.surname),
    preferredName: stringOrEmpty(safe.preferredName),
    jobTitle: stringOrEmpty(safe.jobTitle),
    department: stringOrEmpty(safe.department),
    officeLocation: stringOrEmpty(safe.officeLocation),
    mobilePhone: stringOrEmpty(safe.mobilePhone),
    businessPhones: arrayOrEmpty(safe.businessPhones),
    city: stringOrEmpty(safe.city),
    state: stringOrEmpty(safe.state),
    country: stringOrEmpty(safe.country),
    streetAddress: stringOrEmpty(safe.streetAddress),
    postalCode: stringOrEmpty(safe.postalCode),
    preferredLanguage: stringOrEmpty(safe.preferredLanguage),
    aboutMe: stringOrEmpty(safe.aboutMe),
    mySite: stringOrEmpty(safe.mySite),
    skills: arrayOrEmpty(safe.skills),
    interests: arrayOrEmpty(safe.interests),
    pastProjects: arrayOrEmpty(safe.pastProjects),
    responsibilities: arrayOrEmpty(safe.responsibilities),
    schools: arrayOrEmpty(safe.schools),
  }
}

function buildDiff(original: FormState, current: FormState): Record<string, unknown> {
  const diff: Record<string, unknown> = {}
  for (const key of STRING_FIELDS) {
    if ((original[key] ?? '') !== (current[key] ?? '')) {
      diff[key] = current[key].trim().length === 0 ? null : current[key].trim()
    }
  }
  for (const key of TAG_FIELDS) {
    const a = original[key] ?? []
    const b = current[key] ?? []
    if (a.length !== b.length || a.some((v, i) => v !== b[i])) {
      diff[key] = b
    }
  }
  return diff
}

function initials(name?: string | null, fallback?: string | null): string {
  const source = (name ?? fallback ?? '').trim()
  if (!source) return '?'
  const parts = source.split(/\s+/).slice(0, 2)
  return parts.map((p) => p.charAt(0).toUpperCase()).join('') || '?'
}

function profileCompleteness(form: FormState): { score: number; total: number } {
  const checks: boolean[] = [
    form.displayName.trim().length > 0,
    form.jobTitle.trim().length > 0 || form.department.trim().length > 0,
    form.aboutMe.trim().length > 0,
    form.skills.length > 0,
  ]
  return { score: checks.filter(Boolean).length, total: checks.length }
}

// ───────────────────────────── Component ─────────────────────────────────

interface Props {
  initialProfile: ProfileData | null
  initialError: string | null
  embedded?: boolean
}

export default function ProfileEditorClient({ initialProfile, initialError, embedded = false }: Props) {
  const ProfileHeading = embedded ? 'h2' : 'h1'
  const searchParams = useSearchParams()
  const [profile, setProfile] = useState<ProfileData | null>(initialProfile)
  const [form, setForm] = useState<FormState>(() => toForm(initialProfile))
  const [original, setOriginal] = useState<FormState>(() => toForm(initialProfile))
  const [tab, setTab] = useState<TabKey>(() => {
    const requested = searchParams.get('tab')
    return TABS.some((t) => t.key === requested) ? (requested as TabKey) : 'experience'
  })
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(initialError)
  const [photoUrl, setPhotoUrl] = useState<string | null>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const photoBlobRef = useRef<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Load and cache profile photo as object URL.
  const loadPhoto = useCallback(async (cacheBust = false) => {
    try {
      const res = await fetch(`/api/graph/me/photo${cacheBust ? `?t=${Date.now()}` : ''}`)
      if (!res.ok) {
        if (photoBlobRef.current) URL.revokeObjectURL(photoBlobRef.current)
        photoBlobRef.current = null
        setPhotoUrl(null)
        return
      }
      const blob = await res.blob()
      if (photoBlobRef.current) URL.revokeObjectURL(photoBlobRef.current)
      const url = URL.createObjectURL(blob)
      photoBlobRef.current = url
      setPhotoUrl(url)
    } catch {
      /* ignore — no photo configured */
    }
  }, [])

  useEffect(() => {
    void loadPhoto()
    return () => {
      if (photoBlobRef.current) URL.revokeObjectURL(photoBlobRef.current)
    }
  }, [loadPhoto])

  // Reload profile from the server (used after save or manual refresh).
  const reloadProfile = useCallback(async () => {
    const res = await fetch('/api/graph/me?refresh=1', { cache: 'no-store' })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body?.message || body?.error || `Failed to reload profile (${res.status})`)
    }
    const fresh = (await res.json()) as ProfileData
    setProfile(fresh)
    const f = toForm(fresh)
    setForm(f)
    setOriginal(f)
  }, [])

  const pushToast = useCallback((variant: ToastVariant, message: string) => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, variant, message }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500)
  }, [])

  const diff = useMemo(() => buildDiff(original, form), [original, form])
  const pendingFieldCount = Object.keys(diff).length
  const isDirty = pendingFieldCount > 0
  const completeness = useMemo(() => profileCompleteness(form), [form])

  const handleField = (key: keyof FormState) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const value = e.target.value
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  const handleTagAdd = (key: typeof TAG_FIELDS[number], value: string) => {
    const trimmed = value.trim()
    if (!trimmed) return
    setForm((prev) => {
      const existing = prev[key] ?? []
      if (existing.some((v) => v.toLowerCase() === trimmed.toLowerCase())) return prev
      return { ...prev, [key]: [...existing, trimmed] }
    })
  }
  const handleTagRemove = (key: typeof TAG_FIELDS[number], index: number) => {
    setForm((prev) => {
      const next = [...(prev[key] ?? [])]
      next.splice(index, 1)
      return { ...prev, [key]: next }
    })
  }

  const handleSave = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!isDirty || saving) return
    setSaving(true)
    try {
      const res = await fetch('/api/graph/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(diff),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        const message = payload?.message || payload?.error || `Save failed (${res.status})`
        pushToast('error', message)
        return
      }
      if (payload?.profile) {
        setProfile(payload.profile as ProfileData)
        const fresh = toForm(payload.profile as ProfileData)
        setForm(fresh)
        setOriginal(fresh)
      } else {
        await reloadProfile()
      }
      pushToast('success', 'Profile updated')
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  const handleReset = () => {
    setForm(original)
    pushToast('info', 'Changes discarded')
  }

  const handlePhotoSelect = () => fileInputRef.current?.click()

  const handlePhotoFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) {
      pushToast('error', 'Please choose an image file')
      return
    }
    if (file.size > 4 * 1024 * 1024) {
      pushToast('error', 'Image must be 4 MB or smaller')
      return
    }
    setPhotoBusy(true)
    try {
      const res = await fetch('/api/graph/me/photo', {
        method: 'PUT',
        headers: { 'Content-Type': file.type === 'image/jpg' ? 'image/jpeg' : file.type },
        body: file,
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        pushToast('error', payload?.message || payload?.error || `Upload failed (${res.status})`)
        return
      }
      await loadPhoto(true)
      pushToast('success', 'Profile photo updated')
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setPhotoBusy(false)
    }
  }

  const displayName = form.displayName || profile?.userPrincipalName || 'Your profile'
  const subtitleParts = [form.jobTitle, form.department].filter((p) => p && p.trim().length > 0)

  return (
    <div className={embedded ? 'min-w-0' : 'min-h-screen portal-surface'}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/gif"
        className="hidden"
        onChange={handlePhotoFile}
      />

      {/* Toast region */}
      <div className="fixed top-4 right-4 z-50 space-y-2" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={
              'min-w-[260px] max-w-sm rounded-lg shadow-lg px-4 py-3 text-sm flex items-start gap-3 border ' +
              (t.variant === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-900/40 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-100'
                : t.variant === 'error'
                ? 'bg-rose-50 dark:bg-rose-900/40 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-100'
                : 'bg-sky-50 dark:bg-sky-900/40 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-100')
            }
          >
            {t.variant === 'success' ? (
              <CheckCircleIcon className="h-5 w-5 mt-0.5 shrink-0" />
            ) : t.variant === 'error' ? (
              <ExclamationTriangleIcon className="h-5 w-5 mt-0.5 shrink-0" />
            ) : (
              <InformationCircleIcon className="h-5 w-5 mt-0.5 shrink-0" />
            )}
            <span className="leading-snug">{t.message}</span>
          </div>
        ))}
      </div>

      <div className={embedded ? 'space-y-6' : 'max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8 space-y-6'}>
        {/* Hero header card */}
        <section className="portal-card rounded-2xl border overflow-hidden relative">
          {/* Decorative gradient banner */}
          {!embedded && <div className="h-32 sm:h-40 bg-gradient-to-r from-portal-accent-indigo-solid via-portal-accent-purple-solid to-pink-500" aria-hidden="true" />}
          <div className={`px-4 sm:px-8 pb-6 flex flex-col sm:flex-row gap-4 sm:gap-6 sm:items-end ${embedded ? 'pt-6' : '-mt-12 sm:-mt-16'}`}>
            <div className="relative self-start shrink-0">
              <div className="h-24 w-24 sm:h-32 sm:w-32 rounded-2xl ring-4 ring-white dark:ring-neutral-900 shadow-lg overflow-hidden bg-slate-200 dark:bg-slate-800 flex items-center justify-center">
                {photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={photoUrl} alt={displayName} className="h-full w-full object-cover" />
                ) : (
                  <span className="text-3xl sm:text-4xl font-semibold text-slate-500 dark:text-slate-300">
                    {initials(form.displayName, profile?.userPrincipalName)}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={handlePhotoSelect}
                disabled={photoBusy}
                aria-label="Change profile photo"
                className="portal-btn portal-btn-secondary portal-btn-icon absolute bottom-1 right-1 rounded-full shadow"
              >
                {photoBusy ? <ArrowPathIcon className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CameraIcon className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>

            <div className="flex-1 min-w-0 pt-2 sm:pt-0">
              <ProfileHeading className="text-xl sm:text-2xl font-semibold text-slate-900 dark:text-slate-50 break-words">{displayName}</ProfileHeading>
              {subtitleParts.length > 0 && (
                <p className="text-sm text-slate-600 dark:text-slate-300 break-words">{subtitleParts.join(' · ')}</p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400 [overflow-wrap:anywhere]">
                {profile?.mail && (
                  <span className="inline-flex items-center gap-1"><IdentificationIcon className="h-4 w-4" />{profile.mail}</span>
                )}
                {form.officeLocation && (
                  <span className="inline-flex items-center gap-1"><MapPinIcon className="h-4 w-4" />{form.officeLocation}</span>
                )}
                {profile?.companyName && (
                  <span className="inline-flex items-center gap-1"><BuildingOfficeIcon className="h-4 w-4" />{profile.companyName}</span>
                )}
              </div>
            </div>

            <div className="sm:ml-auto flex items-center gap-2 pt-2 sm:pt-0">
              <button
                type="button"
                onClick={() => void reloadProfile().catch((err) => pushToast('error', err.message))}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/60 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-900 px-3 py-1.5 text-sm transition"
              >
                <ArrowPathIcon className="h-4 w-4" /> Refresh
              </button>
            </div>
          </div>

          {/* Profile completeness strip */}
          <div className="border-t border-slate-200/70 dark:border-slate-700/60 px-4 sm:px-8 py-4 flex flex-wrap items-center gap-x-6 gap-y-3 bg-white/40 dark:bg-slate-900/20">
            <div className="flex items-center gap-2 min-w-[200px] flex-1">
              <SparklesIcon className="h-5 w-5 text-portal-accent-indigo-fg" aria-hidden="true" />
              <div className="flex-1">
                <div className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-200 mb-1">
                  <span>Profile completeness</span>
                  <span>
                    {completeness.score} / {completeness.total}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-portal-accent-indigo-solid to-portal-accent-purple-solid-hover transition-all"
                    style={{ width: `${(completeness.score / completeness.total) * 100}%` }}
                  />
                </div>
              </div>
            </div>
            {isDirty && (
              <span className="text-xs font-medium text-amber-700 dark:text-amber-300 inline-flex items-center gap-1">
                <PencilSquareIcon className="h-4 w-4" /> Unsaved changes
              </span>
            )}
          </div>
        </section>

        {loadError && (
          <div className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 p-4 text-sm flex items-start gap-2">
            <ExclamationTriangleIcon className="h-5 w-5 mt-0.5" />
            <div>
              <div className="font-medium">Couldn&apos;t load your profile</div>
              <div className="opacity-80">{loadError}</div>
            </div>
          </div>
        )}

        {/* Tabs + content */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 min-w-0 space-y-6">
            <nav
              className="portal-card rounded-xl border px-2 sm:px-4 flex flex-wrap gap-1"
              aria-label="Profile sections"
            >
              {TABS.map((t) => {
                const active = t.key === tab
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setTab(t.key)}
                    className={
                      'px-3 sm:px-4 py-3 text-sm font-medium border-b-2 -mb-px transition ' +
                      (active
                        ? 'border-portal-accent-indigo-border text-portal-accent-indigo-fg'
                        : 'border-transparent text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100')
                    }
                    aria-current={active ? 'page' : undefined}
                  >
                    {t.label}
                  </button>
                )
              })}
            </nav>

            <form onSubmit={handleSave} className="space-y-6">
              {tab === 'experience' && (
                <ExperienceSection form={form} onField={handleField} onTagAdd={handleTagAdd} onTagRemove={handleTagRemove} />
              )}
              {tab === 'about' && (
                <AboutSection form={form} onField={handleField} />
              )}
              {tab === 'contact' && (
                <ContactSection form={form} onField={handleField} onTagAdd={handleTagAdd} onTagRemove={handleTagRemove} />
              )}
              {tab === 'interests' && (
                <InterestsSection form={form} onTagAdd={handleTagAdd} onTagRemove={handleTagRemove} />
              )}

              {/* Save bar */}
              {tab !== 'activity' && (isDirty || saving) && (
              <div className="sticky bottom-0 z-10 portal-card rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 backdrop-blur">
                <div className="text-xs text-slate-600 dark:text-slate-300">
                  {saving
                    ? 'Saving changes...'
                    : `${pendingFieldCount} field${pendingFieldCount === 1 ? '' : 's'} pending`}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleReset}
                    disabled={!isDirty || saving}
                    className="rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    Discard
                  </button>
                  <button
                    type="submit"
                    disabled={!isDirty || saving}
                    className="rounded-md bg-portal-accent-indigo-solid hover:bg-portal-accent-indigo-solid-hover text-white px-4 py-1.5 text-sm font-medium shadow-sm disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    {saving && <ArrowPathIcon className="h-4 w-4 animate-spin" />}
                    {saving ? 'Saving…' : 'Save changes'}
                  </button>
                </div>
              </div>
              )}
            </form>
          </div>

          {/* Right column: organization + account context (read-only) */}
          <aside className="min-w-0 space-y-6">
            <Card title="Account" icon={<UserCircleIcon className="h-5 w-5 text-slate-500" />}>
              <ReadOnlyRow label="Username" value={profile?.userPrincipalName} />
              <ReadOnlyRow label="Primary email" value={profile?.mail} />
              <ReadOnlyRow label="Employee ID" value={profile?.employeeId} />
              <ReadOnlyRow label="Employee type" value={profile?.employeeType} />
              <ReadOnlyRow label="Usage location" value={profile?.usageLocation} />
            </Card>

            <Card title="Organization" icon={<BuildingOfficeIcon className="h-5 w-5 text-slate-500" />}>
              <ReadOnlyRow label="Company" value={profile?.companyName} />
              <ReadOnlyRow label="Department" value={form.department || profile?.department} />
              <ReadOnlyRow label="Job title" value={form.jobTitle || profile?.jobTitle} />
              <ReadOnlyRow label="Office" value={form.officeLocation || profile?.officeLocation} />
              <ReadOnlyRow label="Hire date" value={profile?.hireDate?.slice(0, 10)} />
            </Card>

            <Card title="Tips" icon={<InformationCircleIcon className="h-5 w-5 text-slate-500" />}>
              <ul className="text-xs text-slate-600 dark:text-slate-300 space-y-2 leading-relaxed">
                <li>Add skills you want to be discoverable for in your tenant.</li>
                <li>Your photo is stored in Microsoft Graph and reused across Microsoft 365.</li>
                <li>Account fields (email, employee ID) are managed by IT and read-only here.</li>
              </ul>
            </Card>
          </aside>
        </div>
      </div>
    </div>
  )
}

// ───────────────────────────── Subcomponents ──────────────────────────────

function Card({ title, icon, children }: { title: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="portal-card rounded-xl border p-5">
      <div className="flex items-center gap-2 mb-3">
        {icon}
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 uppercase tracking-wide">{title}</h2>
      </div>
      <div className="space-y-3">{children}</div>
    </section>
  )
}

function ReadOnlyRow({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="flex flex-col">
      <span className="text-[11px] uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</span>
      <span className="text-sm text-slate-800 dark:text-slate-100 break-words">
        {value && value.length > 0 ? value : <span className="text-slate-400 dark:text-slate-500">—</span>}
      </span>
    </div>
  )
}

function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-slate-700 dark:text-slate-300">{label}</span>
      {hint && <span className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">{hint}</span>}
      <div className="mt-1">{children}</div>
    </label>
  )
}

const inputClass =
  'w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm px-3 py-2 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-[color:var(--portal-standard-focus)] focus:border-[color:var(--portal-standard-focus)] transition'

function ExperienceSection({
  form,
  onField,
  onTagAdd,
  onTagRemove,
}: {
  form: FormState
  onField: (key: keyof FormState) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void
  onTagAdd: (key: typeof TAG_FIELDS[number], value: string) => void
  onTagRemove: (key: typeof TAG_FIELDS[number], index: number) => void
}) {
  return (
    <div className="space-y-6">
      <Card title="Role" icon={<BriefcaseIcon className="h-5 w-5 text-slate-500" />}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Job title">
            <input className={inputClass} value={form.jobTitle} onChange={onField('jobTitle')} maxLength={128} />
          </Field>
          <Field label="Department">
            <input className={inputClass} value={form.department} onChange={onField('department')} maxLength={128} />
          </Field>
          <Field label="Office location">
            <input className={inputClass} value={form.officeLocation} onChange={onField('officeLocation')} maxLength={128} />
          </Field>
          <Field label="Preferred name">
            <input className={inputClass} value={form.preferredName} onChange={onField('preferredName')} maxLength={64} />
          </Field>
        </div>
      </Card>

      <Card title="Skills" icon={<SparklesIcon className="h-5 w-5 text-slate-500" />}>
        <TagEditor
          values={form.skills}
          label="Add skill"
          placeholder="Add a skill and press Enter"
          onAdd={(v) => onTagAdd('skills', v)}
          onRemove={(i) => onTagRemove('skills', i)}
        />
        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2">
          Skills appear on your Microsoft 365 profile and help colleagues find expertise.
        </p>
      </Card>

      <Card title="Responsibilities">
        <TagEditor
          values={form.responsibilities}
          label="Add responsibility"
          placeholder="e.g. Budget planning, Hiring"
          onAdd={(v) => onTagAdd('responsibilities', v)}
          onRemove={(i) => onTagRemove('responsibilities', i)}
        />
      </Card>

      <Card title="Past projects">
        <TagEditor
          values={form.pastProjects}
          label="Add past project"
          placeholder="e.g. Identity migration 2024"
          onAdd={(v) => onTagAdd('pastProjects', v)}
          onRemove={(i) => onTagRemove('pastProjects', i)}
        />
      </Card>
    </div>
  )
}

function AboutSection({
  form,
  onField,
}: {
  form: FormState
  onField: (key: keyof FormState) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void
}) {
  return (
    <div className="space-y-6">
      <Card title="About me">
        <Field label="Bio" hint="Visible on your Microsoft 365 profile">
          <textarea
            className={inputClass + ' min-h-[160px] resize-y'}
            value={form.aboutMe}
            onChange={onField('aboutMe')}
            maxLength={2000}
            placeholder="Tell colleagues about your background, what you work on, and how you can help."
          />
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 text-right">
            {form.aboutMe.length} / 2000
          </div>
        </Field>
      </Card>

      <Card title="Identity">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Display name">
            <input className={inputClass} value={form.displayName} onChange={onField('displayName')} maxLength={256} />
          </Field>
          <Field label="Preferred language" hint="IETF language tag, e.g. en-US">
            <input className={inputClass} value={form.preferredLanguage} onChange={onField('preferredLanguage')} maxLength={16} />
          </Field>
          <Field label="First name">
            <input className={inputClass} value={form.givenName} onChange={onField('givenName')} maxLength={64} />
          </Field>
          <Field label="Last name">
            <input className={inputClass} value={form.surname} onChange={onField('surname')} maxLength={64} />
          </Field>
        </div>
      </Card>

      <Card title="Personal site">
        <Field label="My Site URL" hint="Link to a personal page (intranet, portfolio, etc.)">
          <input
            className={inputClass}
            value={form.mySite}
            onChange={onField('mySite')}
            placeholder="https://"
            maxLength={512}
          />
        </Field>
      </Card>
    </div>
  )
}

function ContactSection({
  form,
  onField,
  onTagAdd,
  onTagRemove,
}: {
  form: FormState
  onField: (key: keyof FormState) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void
  onTagAdd: (key: typeof TAG_FIELDS[number], value: string) => void
  onTagRemove: (key: typeof TAG_FIELDS[number], index: number) => void
}) {
  return (
    <div className="space-y-6">
      <Card title="Phone" icon={<PhoneIcon className="h-5 w-5 text-slate-500" />}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Mobile">
            <input className={inputClass} value={form.mobilePhone} onChange={onField('mobilePhone')} maxLength={64} />
          </Field>
          <div>
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Business phones</span>
            <div className="mt-1">
              <TagEditor
                values={form.businessPhones}
                label="Add business phone"
                placeholder="Add a phone and press Enter"
                onAdd={(v) => onTagAdd('businessPhones', v)}
                onRemove={(i) => onTagRemove('businessPhones', i)}
              />
            </div>
          </div>
        </div>
      </Card>

      <Card title="Address" icon={<MapPinIcon className="h-5 w-5 text-slate-500" />}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Street address">
            <input className={inputClass} value={form.streetAddress} onChange={onField('streetAddress')} maxLength={256} />
          </Field>
          <Field label="City">
            <input className={inputClass} value={form.city} onChange={onField('city')} maxLength={128} />
          </Field>
          <Field label="State / Province">
            <input className={inputClass} value={form.state} onChange={onField('state')} maxLength={128} />
          </Field>
          <Field label="Postal code">
            <input className={inputClass} value={form.postalCode} onChange={onField('postalCode')} maxLength={32} />
          </Field>
          <Field label="Country / Region">
            <input className={inputClass} value={form.country} onChange={onField('country')} maxLength={128} />
          </Field>
        </div>
      </Card>
    </div>
  )
}

function InterestsSection({
  form,
  onTagAdd,
  onTagRemove,
}: {
  form: FormState
  onTagAdd: (key: typeof TAG_FIELDS[number], value: string) => void
  onTagRemove: (key: typeof TAG_FIELDS[number], index: number) => void
}) {
  return (
    <div className="space-y-6">
      <Card title="Interests">
        <TagEditor
          values={form.interests}
          label="Add interest"
          placeholder="e.g. Cloud security, Machine learning"
          onAdd={(v) => onTagAdd('interests', v)}
          onRemove={(i) => onTagRemove('interests', i)}
        />
      </Card>

      <Card title="Schools">
        <TagEditor
          values={form.schools}
          label="Add school"
          placeholder="e.g. University of Washington"
          onAdd={(v) => onTagAdd('schools', v)}
          onRemove={(i) => onTagRemove('schools', i)}
        />
      </Card>
    </div>
  )
}

function TagEditor({
  values,
  label,
  placeholder,
  onAdd,
  onRemove,
}: {
  values: string[]
  label: string
  placeholder?: string
  onAdd: (v: string) => void
  onRemove: (i: number) => void
}) {
  const [draft, setDraft] = useState('')

  const commit = () => {
    if (draft.trim()) {
      onAdd(draft)
      setDraft('')
    }
  }

  const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      commit()
    } else if (e.key === 'Backspace' && draft === '' && values.length > 0) {
      onRemove(values.length - 1)
    }
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-2">
        {values.length === 0 && (
          <span className="text-xs text-slate-400 dark:text-slate-500 italic">Nothing added yet</span>
        )}
        {values.map((value, idx) => (
          <span
            key={`${value}-${idx}`}
            className="inline-flex items-center gap-1 rounded-full bg-portal-accent-indigo-bg text-portal-accent-indigo-fg border border-portal-accent-indigo-border px-2.5 py-1 text-xs"
          >
            {value}
            <button
              type="button"
              aria-label={`Remove ${value}`}
              onClick={() => onRemove(idx)}
              className="rounded-full hover:bg-black/5 dark:hover:bg-portal-accent-indigo-solid-hover p-0.5"
            >
              <XMarkIcon className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
      </div>
      <div className="flex items-stretch gap-2">
        <input
          className={inputClass + ' flex-1'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKey}
          placeholder={placeholder}
          aria-label={label}
          maxLength={128}
        />
        <button
          type="button"
          onClick={commit}
          disabled={!draft.trim()}
          className="rounded-md border border-slate-300 dark:border-slate-700 px-3 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 inline-flex items-center gap-1"
        >
          <PlusIcon className="h-4 w-4" />
          Add
        </button>
      </div>
    </div>
  )
}
