import { makeFinding } from './rules'
import type { AnalysisFinding, ComponentTimestamp, LiveMetadata, PublishInfo } from './types'

/**
 * Published versus modified timestamps.
 *
 * A "published" time is only reported where Dataverse documents one:
 * `canvasapp.lastpublishtime`, `appmodule.publishedon` and `bot.publishedon`.
 * Cloud flows and web resources have only a modified time (flows have a state),
 * so no publish comparison is made for them.
 */

/** Publishing sets both timestamps within moments of each other. */
export const PUBLISH_TOLERANCE_MS = 60_000

function toTime(value: string | undefined): number | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : null
}

export function describePublish(input: {
  lastPublished?: string
  lastModified?: string
  publishedSource?: string
  modifiedSource?: string
}): PublishInfo {
  const published = toTime(input.lastPublished)
  const modified = toTime(input.lastModified)
  const info: PublishInfo = {
    lastPublished: published === null ? undefined : input.lastPublished,
    lastModified: modified === null ? undefined : input.lastModified,
    publishedSource: input.publishedSource,
    modifiedSource: input.modifiedSource,
  }
  if (published !== null && modified !== null) {
    info.modifiedAfterPublish = modified - published > PUBLISH_TOLERANCE_MS
  } else if (modified !== null && published === null && input.publishedSource) {
    info.note = 'No published time is recorded.'
  } else if (published === null && modified === null) {
    info.note = 'No timestamps were returned.'
  }
  return info
}

const KIND_RULES: Partial<Record<ComponentTimestamp['kind'], string>> = {
  'canvas-app': 'PUB-001',
  'model-driven-app': 'PUB-002',
  agent: 'PUB-003',
}

/** Findings for components modified after publish, never published, or flows that are off. */
export function publishFindings(live: LiveMetadata): AnalysisFinding[] {
  const findings: AnalysisFinding[] = []
  for (const item of live.timestamps) {
    const ruleId = KIND_RULES[item.kind]
    if (ruleId) {
      if (item.publish.modifiedAfterPublish === true) {
        findings.push(makeFinding(ruleId, { component: item.name }, {
          evidence: `modified ${item.publish.lastModified}, last published ${item.publish.lastPublished}`,
        }))
      } else if (item.publish.lastModified && !item.publish.lastPublished && item.publish.publishedSource) {
        findings.push(makeFinding('PUB-004', { component: item.name }, { evidence: `modified ${item.publish.lastModified}, never published` }))
      }
    }
    if (item.kind === 'cloud-flow' && item.state && item.state !== 'Activated') {
      findings.push(makeFinding('FLW-STATE-001', { component: item.name }, { evidence: `state is ${item.state}` }))
    }
  }
  return findings
}
