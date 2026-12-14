'use client'

import { SeverityBadge } from '../../readiness/components/Severity'
import { READINESS_STATUS_LABEL, type ReadinessStatus } from '@/lib/power-platform/flow-migration-readiness'
import { STATUS_SEVERITY } from './helpers'

export default function ReadinessStatusBadge({ status }: { status: ReadinessStatus }) {
  return <SeverityBadge severity={STATUS_SEVERITY[status]} label={READINESS_STATUS_LABEL[status]} />
}
