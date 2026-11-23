// Identifies files transferred in a Copilot Studio conversation transcript and
// resolves one of them for download. Kept framework-free so the list shown in
// the transcript viewer and the file served by the download route come from
// the same classification, and so both can be unit tested.
//
// A Bot Framework attachment records a file either inline, as a `data:` URI in
// `contentUrl`, or by reference to where the channel stored it. Teams records
// user uploads as `application/vnd.microsoft.teams.file.download.info`, whose
// `content.downloadUrl` is a short-lived pre-authenticated link.
// https://learn.microsoft.com/azure/bot-service/rest-api/bot-framework-rest-connector-api-reference#attachment-object
// https://learn.microsoft.com/microsoftteams/platform/bots/how-to/bots-filesv4

/** Upper bound for one file served through the portal. */
export const MAX_TRANSCRIPT_FILE_BYTES = 25 * 1024 * 1024

/** Attachments examined per activity; later entries are ignored. */
export const MAX_ATTACHMENTS_PER_ACTIVITY = 50

/** Files listed per transcript, which bounds the viewer response. */
export const MAX_TRANSCRIPT_FILES = 200

/**
 * Hosts a linked file may be fetched from: Bot Framework Direct Line
 * attachment storage and SharePoint/OneDrive for work or school, where Teams
 * stores uploaded files. Fetches never carry portal or provider credentials,
 * so only capability links that embed their own authorization succeed.
 */
export const LINKED_FILE_HOST_SUFFIXES: readonly string[] = ['.directline.botframework.com', '.sharepoint.com']

export type TranscriptFileSender = 'user' | 'agent' | 'unknown'
export type TranscriptFileSource = 'embedded' | 'linked'
export type TranscriptFileUnavailableReason =
  | 'invalid-embedded-data'
  | 'too-large'
  | 'host-not-allowed'
  | 'unsupported-link'

export interface TranscriptFileAttachment {
  activityIndex: number
  attachmentIndex: number
  activityId: string | null
  sender: TranscriptFileSender
  fileName: string
  contentType: string | null
  source: TranscriptFileSource
  /** Decoded size of an embedded file; null when only the linked source knows it. */
  sizeBytes: number | null
  /** Host a linked file is fetched from. */
  host: string | null
  downloadable: boolean
  unavailableReason: TranscriptFileUnavailableReason | null
}

export type ResolvedTranscriptFile =
  | { kind: 'embedded'; file: TranscriptFileAttachment; bytes: Uint8Array<ArrayBuffer> }
  | { kind: 'linked'; file: TranscriptFileAttachment; url: URL }
  | { kind: 'unavailable'; file: TranscriptFileAttachment }

const TEAMS_FILE_DOWNLOAD_INFO = 'application/vnd.microsoft.teams.file.download.info'
/** Cards and consent prompts are message content, not transferred files. */
const NON_FILE_CONTENT_TYPE = /^application\/vnd\.microsoft\.(?:card\.|teams\.card\.|teams\.file\.consent\.card$)/i
const MEDIA_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/
const MAX_LINK_LENGTH = 8192
const MAX_FILE_NAME_LENGTH = 150

const EXTENSION_BY_TYPE: Record<string, string> = {
  'application/json': '.json',
  'application/msword': '.doc',
  'application/pdf': '.pdf',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/zip': '.zip',
  'image/gif': '.gif',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'text/csv': '.csv',
  'text/plain': '.txt',
}

type UnknownRecord = Record<string, unknown>

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as UnknownRecord) : null
}

function senderOf(activity: UnknownRecord): TranscriptFileSender {
  // Copilot Studio records roles as numbers: 0 = bot, 1 = user.
  const role = asRecord(activity.from)?.role
  if (role === 'user' || role === 1) return 'user'
  if (role === 'bot' || role === 0) return 'agent'
  return 'unknown'
}

function mediaType(value: unknown): string | null {
  return typeof value === 'string' && MEDIA_TYPE_RE.test(value.trim()) ? value.trim().toLowerCase() : null
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/** Replaces unpaired UTF-16 surrogates, which `encodeURIComponent` rejects. */
function toWellFormed(value: string): string {
  return value.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
}

/**
 * Reduces an untrusted name to a single path segment without control,
 * bidirectional-override, reserved filename, or unpaired surrogate characters.
 */
export function sanitizeFileName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const segment = raw.split(/[\\/]/).pop() ?? ''
  // Array.from iterates code points, so truncation below never splits a pair.
  let chars = Array.from(
    toWellFormed(segment).normalize('NFC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ''),
    (char) => {
      const code = char.charCodeAt(0)
      return code < 0x20 || code === 0x7f || '<>:"|?*'.includes(char) ? '_' : char
    },
  )
  const trimmed = chars.join('').replace(/^[\s.]+|[\s.]+$/g, '')
  if (!trimmed) return null
  chars = Array.from(trimmed)
  if (chars.length > MAX_FILE_NAME_LENGTH) {
    const dot = chars.lastIndexOf('.')
    const extension = dot > 0 && chars.length - dot <= 16 ? chars.slice(dot) : []
    chars = [...chars.slice(0, MAX_FILE_NAME_LENGTH - extension.length), ...extension]
  }
  return chars.join('')
}

interface ParsedDataUri {
  mediaType: string | null
  name: string | null
  base64: boolean
  payload: string
}

function parseDataUri(uri: string): ParsedDataUri | null {
  const comma = uri.indexOf(',')
  if (!/^data:/i.test(uri) || comma < 0) return null
  const parameters = uri.slice(5, comma).split(';').map((part) => part.trim())
  const base64 = parameters.length > 1 && parameters[parameters.length - 1].toLowerCase() === 'base64'
  let name: string | null = null
  for (const parameter of parameters.slice(1)) {
    const match = /^(?:name|filename)=(.*)$/i.exec(parameter)
    if (match) name = safeDecode(match[1].replace(/^"|"$/g, ''))
  }
  return { mediaType: mediaType(parameters[0]), name, base64, payload: uri.slice(comma + 1) }
}

function normalizedBase64(payload: string): string | null {
  const compact = payload.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  if (!BASE64_RE.test(compact) || compact.length % 4 === 1) return null
  return compact
}

function base64DecodedLength(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.floor((base64.length * 3) / 4) - padding
}

function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
  return Uint8Array.from(Buffer.from(padded, 'base64'))
}

type LinkCheck = { ok: true; url: URL } | { ok: false; reason: 'host-not-allowed' | 'unsupported-link'; host: string | null }

/**
 * Accepts only credential-free HTTPS URLs on the default port whose host is an
 * approved attachment host. Used for the recorded link and for every redirect.
 */
export function checkLinkedFileUrl(raw: string): LinkCheck {
  if (raw.length > MAX_LINK_LENGTH) return { ok: false, reason: 'unsupported-link', host: null }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: 'unsupported-link', host: null }
  }
  const host = url.hostname.toLowerCase()
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    return { ok: false, reason: 'unsupported-link', host: host || null }
  }
  const allowed = LINKED_FILE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) || host === suffix.slice(1))
  return allowed ? { ok: true, url } : { ok: false, reason: 'host-not-allowed', host }
}

function fallbackName(activityIndex: number, attachmentIndex: number, contentType: string | null): string {
  const extension = (contentType && EXTENSION_BY_TYPE[contentType]) ?? ''
  return `conversation-file-${activityIndex + 1}-${attachmentIndex + 1}${extension}`
}

interface Classified {
  file: TranscriptFileAttachment
  embedded?: string
  embeddedBase64?: boolean
  url?: URL
}

function classify(
  activity: UnknownRecord,
  activityIndex: number,
  attachment: UnknownRecord,
  attachmentIndex: number,
): Classified | null {
  const declaredType = typeof attachment.contentType === 'string' ? attachment.contentType.trim() : ''
  let link: string | null = null
  if (declaredType.toLowerCase() === TEAMS_FILE_DOWNLOAD_INFO) {
    const downloadUrl = asRecord(attachment.content)?.downloadUrl
    link = typeof downloadUrl === 'string' ? downloadUrl.trim() : null
  } else if (!NON_FILE_CONTENT_TYPE.test(declaredType) && typeof attachment.contentUrl === 'string') {
    link = attachment.contentUrl.trim()
  }
  if (!link) return null

  const base = {
    activityIndex,
    attachmentIndex,
    activityId: typeof activity.id === 'string' ? activity.id : null,
    sender: senderOf(activity),
  }

  if (/^data:/i.test(link)) {
    const parsed = parseDataUri(link)
    const contentType = mediaType(declaredType) ?? parsed?.mediaType ?? null
    const fileName = sanitizeFileName(attachment.name) ?? sanitizeFileName(parsed?.name)
      ?? fallbackName(activityIndex, attachmentIndex, contentType)
    const embedded = { ...base, fileName, contentType, source: 'embedded' as const, host: null }
    const payload = parsed ? (parsed.base64 ? normalizedBase64(parsed.payload) : parsed.payload) : null
    const decodedText = parsed && !parsed.base64 && payload !== null ? safeDecode(payload) : null
    const sizeBytes = parsed?.base64
      ? payload === null ? null : base64DecodedLength(payload)
      : decodedText === null ? null : new TextEncoder().encode(decodedText).byteLength
    if (sizeBytes === null) {
      return { file: { ...embedded, sizeBytes: null, downloadable: false, unavailableReason: 'invalid-embedded-data' } }
    }
    if (sizeBytes > MAX_TRANSCRIPT_FILE_BYTES) {
      return { file: { ...embedded, sizeBytes, downloadable: false, unavailableReason: 'too-large' } }
    }
    return {
      file: { ...embedded, sizeBytes, downloadable: true, unavailableReason: null },
      embedded: parsed?.base64 ? (payload as string) : (decodedText as string),
      embeddedBase64: parsed?.base64 === true,
    }
  }

  const contentType = declaredType.toLowerCase() === TEAMS_FILE_DOWNLOAD_INFO ? null : mediaType(declaredType)
  const fileName = sanitizeFileName(attachment.name) ?? fallbackName(activityIndex, attachmentIndex, contentType)
  const linked = { ...base, fileName, contentType, source: 'linked' as const, sizeBytes: null }
  const check = checkLinkedFileUrl(link)
  if (!check.ok) {
    return { file: { ...linked, host: check.host, downloadable: false, unavailableReason: check.reason } }
  }
  return {
    file: { ...linked, host: check.url.hostname.toLowerCase(), downloadable: true, unavailableReason: null },
    url: check.url,
  }
}

function attachmentsOf(activity: UnknownRecord): UnknownRecord[] {
  const attachments = Array.isArray(activity.attachments) ? activity.attachments : []
  return attachments.slice(0, MAX_ATTACHMENTS_PER_ACTIVITY).map((item) => asRecord(item) ?? {})
}

/** Lists the files transferred in a transcript, in conversation order. */
export function describeTranscriptFiles(activities: readonly unknown[]): TranscriptFileAttachment[] {
  const files: TranscriptFileAttachment[] = []
  for (let activityIndex = 0; activityIndex < activities.length; activityIndex += 1) {
    const activity = asRecord(activities[activityIndex])
    if (!activity) continue
    const attachments = attachmentsOf(activity)
    for (let attachmentIndex = 0; attachmentIndex < attachments.length; attachmentIndex += 1) {
      const classified = classify(activity, activityIndex, attachments[attachmentIndex], attachmentIndex)
      if (!classified) continue
      files.push(classified.file)
      if (files.length >= MAX_TRANSCRIPT_FILES) return files
    }
  }
  return files
}

/**
 * Resolves one file by its position in the transcript. Returns null when the
 * position does not hold a transferred file.
 */
export function resolveTranscriptFile(
  activities: readonly unknown[],
  activityIndex: number,
  attachmentIndex: number,
): ResolvedTranscriptFile | null {
  const activity = asRecord(activities[activityIndex])
  if (!activity) return null
  const attachment = attachmentsOf(activity)[attachmentIndex]
  if (!attachment) return null
  const classified = classify(activity, activityIndex, attachment, attachmentIndex)
  if (!classified) return null
  if (!classified.file.downloadable) return { kind: 'unavailable', file: classified.file }
  if (classified.url) return { kind: 'linked', file: classified.file, url: classified.url }
  const content = classified.embedded ?? ''
  const bytes = classified.embeddedBase64 ? decodeBase64(content) : new TextEncoder().encode(content)
  return { kind: 'embedded', file: classified.file, bytes }
}

/** RFC 6266 `Content-Disposition` with an ASCII fallback and a UTF-8 name. */
export function attachmentContentDisposition(fileName: string): string {
  const safe = toWellFormed(fileName)
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\%]/g, '_')
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

/** Plain-language reason a recorded file cannot be downloaded. */
export function unavailableFileMessage(reason: TranscriptFileUnavailableReason): string {
  switch (reason) {
    case 'invalid-embedded-data':
      return 'The file data recorded in the transcript is incomplete or malformed.'
    case 'too-large':
      return 'The file is larger than the 25 MB the portal can download.'
    case 'host-not-allowed':
      return 'The file is stored on a host the portal does not download from. Review it in the original channel.'
    case 'unsupported-link':
      return 'The transcript records a link the portal cannot download, such as a non-HTTPS or local link.'
  }
}
