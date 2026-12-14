import type { TranscriptRetention, TranscriptSampling } from '@/types/agentAnalytics'

export interface CoverageNotices {
  /** Set when the read stopped early, so every figure describes a sample. */
  sample: string | null
  /** What was read when the read was complete. */
  coverage: string | null
  retention: { tone: 'info' | 'warning'; text: string } | null
}

const REASON: Record<TranscriptSampling['stopReason'], string> = {
  exhausted: '',
  row_cap: 'The read stops at its row limit.',
  time_budget: 'The read stopped at its time limit.',
  page_cap: 'The read stopped at its page limit.',
  invalid_next_link: 'A paging link was refused for safety, so the read stopped.',
  error: 'A later page failed to load, so the read stopped.',
}

function totalLabel(sampling: TranscriptSampling): string {
  if (sampling.totalRows === null) return 'more'
  const formatted = sampling.totalRows.toLocaleString('en-US')
  return sampling.totalRowsExceedsLimit ? `${formatted}+` : formatted
}

function dayLabel(iso: string | null): string | null {
  if (!iso) return null
  const parsed = Date.parse(iso)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : null
}

function retentionNotice(
  retention: TranscriptRetention,
  windowDays: number,
): CoverageNotices['retention'] {
  if (retention.status === 'unreadable') {
    return {
      tone: 'info',
      text:
        'Retention could not be read because it needs an administrator role. Dataverse deletes transcripts older than 30 days by default, and Copilot Studio keeps its own copy for 28 days.',
    }
  }

  const failed = retention.recentRuns.failed
  const runs = retention.recentRuns.succeeded + failed + retention.recentRuns.canceled
  const failures =
    failed > 0
      ? ` ${failed} of the last ${runs} retention runs failed, so old transcripts may still be here.`
      : ''

  if (!retention.jobFound) {
    return {
      tone: 'info',
      text:
        'No transcript retention job was found, so Dataverse keeps transcripts until they are deleted. The table can grow quickly.',
    }
  }
  if (retention.retentionDays === null) {
    return {
      tone: failed > 0 ? 'warning' : 'info',
      text: `A transcript bulk delete job exists, but its age limit could not be read.${failures}`,
    }
  }

  const shortWindow = retention.retentionDays < windowDays
  const cut = shortWindow
    ? ` This ${windowDays}-day window is therefore cut to about ${retention.retentionDays} days.`
    : ''
  return {
    tone: shortWindow || failed > 0 ? 'warning' : 'info',
    text:
      `Dataverse deletes transcripts older than ${retention.retentionLabel} (about ${retention.retentionDays} days). ` +
      `Older conversations are gone from this table.${cut}${failures} ` +
      'To keep history, change the retention job or export transcripts before they expire.',
  }
}

/**
 * Plain-language statements about how much of the window the figures cover: whether they
 * describe a sample, and what the environment's retention does to older conversations.
 */
export function describeTranscriptCoverage(input: {
  sampling?: TranscriptSampling | null
  retention?: TranscriptRetention | null
  windowDays: number
  /** Older clients only know that the read was cut short. */
  legacyCapped?: boolean
}): CoverageNotices {
  const { sampling, retention, windowDays } = input
  let sample: string | null = null
  let coverage: string | null = null

  if (sampling?.truncated) {
    const oldest = dayLabel(sampling.oldestConversationStart)
    const before = oldest ? ` Conversations that started before ${oldest} (UTC) are not counted.` : ''
    sample =
      `Sampled ${sampling.rowsRead.toLocaleString('en-US')} of ${totalLabel(sampling)} transcript rows, newest first. ` +
      `${REASON[sampling.stopReason]}${before} Totals and rates describe this sample, not the full ${windowDays} days.`
  } else if (sampling) {
    coverage =
      `Read all ${sampling.rowsRead.toLocaleString('en-US')} transcript row${sampling.rowsRead === 1 ? '' : 's'} ` +
      `for conversations that started in the last ${windowDays} days (UTC).`
  } else if (input.legacyCapped) {
    sample =
      'This view covers only the most recent conversation transcripts in the window. Older sessions are not included, so totals and rates describe that sample, not the full period.'
  }

  return { sample, coverage, retention: retention ? retentionNotice(retention, windowDays) : null }
}

/** Reasons a window can hold no conversations, so a zero is never read as "measured and nobody used it". */
export function emptyWindowReasons(input: { testSessionCount: number; includesTests: boolean }): string[] {
  const reasons = [
    'Transcripts must be saved to Dataverse. The setting is "Allow conversation transcripts and their associated metadata to be saved in Dataverse" in the Power Platform admin center (Settings, Product, Features, Copilot Studio agents).',
    'Microsoft Learn says transcripts are not written for Dataverse for Teams environments or Microsoft Copilot agents, and are not stored for agents deployed in developer environments.',
    'The retention job deletes older transcripts. The default removes anything older than one month.',
  ]
  if (input.testSessionCount > 0 && !input.includesTests) {
    reasons.push(
      `${input.testSessionCount.toLocaleString('en-US')} test-pane conversation${input.testSessionCount === 1 ? ' was' : 's were'} excluded. Turn on "Include tests" to count them.`,
    )
  }
  return reasons
}
