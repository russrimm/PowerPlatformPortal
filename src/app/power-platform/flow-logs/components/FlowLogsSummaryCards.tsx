interface FlowLog {
  status: string
  endtime?: string
}

type FlowLogsSummaryCardsProps = {
  allLogs: FlowLog[]
}

export default function FlowLogsSummaryCards({ allLogs }: FlowLogsSummaryCardsProps) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
      <div className="bg-(--portal-standard-info-bg) rounded-lg p-4 border border-(--portal-standard-info-text)/30">
        <div className="text-2xl font-bold text-(--portal-standard-info-text)">{allLogs.length}</div>
        <div className="text-sm text-(--portal-standard-muted)">Logs loaded</div>
      </div>
      <div className="bg-(--portal-standard-success-bg) rounded-lg p-4 border border-(--portal-standard-success-text)/30">
        <div className="text-2xl font-bold text-(--portal-standard-success-text)">
          {allLogs.filter((log) => log.status?.toLowerCase().includes('succeed')).length}
        </div>
        <div className="text-sm text-(--portal-standard-muted)">Succeeded</div>
      </div>
      <div className="bg-(--portal-standard-danger-bg) rounded-lg p-4 border border-(--portal-standard-danger-text)/30">
        <div className="text-2xl font-bold text-(--portal-standard-danger-text)">
          {allLogs.filter((log) => log.status?.toLowerCase().includes('fail')).length}
        </div>
        <div className="text-sm text-(--portal-standard-muted)">Failed</div>
      </div>
      <div className="bg-(--portal-standard-surface) rounded-lg p-4 border border-(--portal-standard-border)">
        <div className="text-2xl font-bold text-(--portal-standard-muted)">{allLogs.filter((log) => !log.endtime).length}</div>
        <div className="text-sm text-(--portal-standard-muted)">Running</div>
      </div>
    </div>
  )
}
