/**
 * Names the tables that fill a Dataverse environment. Storage is attributed to tables, but people
 * act on causes ("audit logs", "system jobs"), so this maps each table to the cause an
 * administrator recognizes, explains it, and says what can be done in the Power Platform admin
 * center. Pure and client-safe: the page classifies the table list it already loads, and this
 * module reads and deletes nothing.
 *
 * The causes and the actions follow Microsoft Learn, "Free up storage space":
 * https://learn.microsoft.com/power-platform/admin/free-storage-space
 * A table that is not listed stays visible under Other with its raw name.
 */

export interface CauseDefinition {
  id: string
  label: string
  /** What the data is and why it grows. */
  summary: string
  /** What an administrator can do about it, outside this portal. */
  action: string
  /** Logical names of the tables that make up the cause. */
  tables: readonly string[]
  learnUrl: string
}

const FREE_STORAGE = 'https://learn.microsoft.com/power-platform/admin/free-storage-space'
const DELETE_BULK = 'https://learn.microsoft.com/power-platform/admin/delete-bulk-records'
const FLOW_RUN_HISTORY = 'https://learn.microsoft.com/power-automate/dataverse/cloud-flow-run-metadata'

export const OTHER_CAUSE_ID = 'other'

export const CAUSES: readonly CauseDefinition[] = [
  {
    id: 'audit-logs',
    label: 'Audit logs',
    summary:
      'Change history that Dataverse records for audited tables and for user access. It grows with every audited create, update, and delete, and it is stored as Log capacity.',
    action: 'Delete audit history you no longer have to keep, and review which tables and columns are audited so it stops growing.',
    tables: ['audit'],
    learnUrl: 'https://learn.microsoft.com/power-apps/developer/data-platform/auditing/delete-audit-data',
  },
  {
    id: 'plugin-trace-logs',
    label: 'Plug-in trace logs',
    summary: 'Diagnostic output from custom plug-ins and custom workflow activities. Trace logging is meant to be turned on while troubleshooting and then off again.',
    action: 'Delete old trace logs with a bulk deletion job, and set plug-in trace logging to Off in the environment’s system settings unless you are troubleshooting.',
    tables: ['plugintracelog'],
    learnUrl: FREE_STORAGE,
  },
  {
    id: 'system-jobs',
    label: 'System jobs',
    summary:
      'Records of background work: workflow instances, bulk emails, imports, and bulk deletes. Completed jobs are kept as history, and they accumulate quickly in busy environments.',
    action: 'Delete completed system jobs of the types that are safe to remove with a bulk deletion job, and evaluate suspended workflows before deleting them.',
    tables: ['asyncoperation'],
    learnUrl: FREE_STORAGE,
  },
  {
    id: 'workflow-logs',
    label: 'Workflow and process logs',
    summary: 'Step-by-step logs of workflow and process runs. They are stored in the database and grow with every run that records a log.',
    action: 'Delete old process logs with a bulk deletion job, and turn off logging of successful runs where you do not need it.',
    tables: ['workflowlog'],
    learnUrl: FREE_STORAGE,
  },
  {
    id: 'flow-run-history',
    label: 'Flow run history',
    summary:
      'Cloud flow run history, flow action logs, and desktop flow sessions. Flow runs and flow logs live in elastic tables, whose rows expire on their own after a configurable time to live.',
    action: 'Shorten the flow run and flow log retention for the environment instead of deleting rows.',
    tables: ['flowrun', 'flowlog', 'flowsession'],
    learnUrl: FLOW_RUN_HISTORY,
  },
  {
    id: 'bulk-delete-history',
    label: 'Bulk delete job history',
    summary: 'Records of earlier bulk delete jobs and the rows each one could not delete. Cleaning up with bulk delete jobs leaves its own history behind.',
    action: 'Delete completed bulk delete jobs you no longer need to look back at.',
    tables: ['bulkdeleteoperation', 'bulkdeletefailure'],
    learnUrl: FREE_STORAGE,
  },
  {
    id: 'import-history',
    label: 'Import and solution history',
    summary: 'Data import jobs, their logs and source files, and solution history. Large imports leave the imported file contents and a log row per record behind.',
    action: 'Delete completed import jobs after you have checked the results.',
    tables: ['importjob', 'importlog', 'importdata', 'importfile', 'msdyn_solutionhistory'],
    learnUrl: FREE_STORAGE,
  },
  {
    id: 'duplicate-detection',
    label: 'Duplicate detection jobs',
    summary: 'Every duplicate detection job stores a copy of each duplicate it found, and keeps it until the job is deleted.',
    action: 'Delete duplicate detection jobs after you have merged or dismissed the duplicates.',
    tables: ['duplicaterecord'],
    learnUrl: FREE_STORAGE,
  },
  {
    id: 'email-attachments',
    label: 'Email and attachments',
    summary: 'Email messages, their attachments, and the hashes used to match them. Attachments count as File capacity and are usually the largest part.',
    action: 'Remove old email attachments you do not need in Dataverse. Messages you saved in Outlook are not affected.',
    tables: ['email', 'activitymimeattachment', 'attachment', 'emailhash'],
    learnUrl: FREE_STORAGE,
  },
  {
    id: 'notes',
    label: 'Notes with attachments',
    summary: 'Notes that carry a file. The file content is stored as File capacity.',
    action: 'Remove old notes with attachments you no longer need, or move the files to SharePoint.',
    tables: ['annotation'],
    learnUrl: FREE_STORAGE,
  },
  {
    id: 'copilot-transcripts',
    label: 'Copilot Studio conversation transcripts',
    summary: 'Transcripts of conversations with Copilot Studio agents, kept for analytics and review.',
    action: 'Delete transcripts you are no longer required to keep, and review how long your policy says to retain them.',
    tables: ['conversationtranscript'],
    learnUrl: 'https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/conversationtranscript',
  },
  {
    id: 'activities',
    label: 'Activities',
    summary: 'Emails, appointments, tasks, phone calls, and other activities share a set of activity tables that grow with customer interaction.',
    action: 'Use a bulk deletion job on the specific activity table (for example task or appointment) with an age filter.',
    tables: [
      'activitypointer',
      'activityparty',
      'appointment',
      'task',
      'phonecall',
      'fax',
      'letter',
      'recurringappointmentmaster',
      'serviceappointment',
      'socialactivity',
      'campaignactivity',
      'campaignresponse',
    ],
    learnUrl: DELETE_BULK,
  },
  {
    id: 'activity-feeds',
    label: 'Activity feed posts',
    summary: 'Posts, comments, likes, and follows from the activity feed.',
    action: 'Remove posts you no longer need with a bulk deletion job on the post table and an age filter.',
    tables: ['post', 'postcomment', 'postfollow', 'postlike', 'postregarding', 'postrole'],
    learnUrl: FREE_STORAGE,
  },
  {
    id: 'server-side-sync',
    label: 'Server-side synchronization',
    summary:
      'Mappings between Dataverse and Exchange records, and alerts that synchronization logs for mailbox errors and warnings. The alerts are stored in the Trace table.',
    action: 'Delete old alerts and review item-level monitoring settings. The mapping rows are required for synchronization and are not meant to be deleted.',
    tables: ['exchangesyncidmapping', 'tracelog'],
    learnUrl: FREE_STORAGE,
  },
]

export const OTHER_CAUSE: CauseDefinition = {
  id: OTHER_CAUSE_ID,
  label: 'Other tables',
  summary: 'Tables that are not one of the known storage causes, including your own custom tables. They are listed by their raw table name.',
  action: 'Review the largest tables. If a table holds data you no longer need, use a bulk deletion job with an age filter.',
  tables: [],
  learnUrl: DELETE_BULK,
}

const TABLE_TO_CAUSE: ReadonlyMap<string, string> = new Map(
  CAUSES.flatMap((cause) => cause.tables.map((table) => [table, cause.id] as const)),
)

const CAUSE_BY_ID: ReadonlyMap<string, CauseDefinition> = new Map(
  [...CAUSES, OTHER_CAUSE].map((cause) => [cause.id, cause] as const),
)

export function getCause(id: string): CauseDefinition | null {
  return CAUSE_BY_ID.get(id) ?? null
}

/** The cause a table belongs to. Names are compared in lowercase because licensing rows use mixed case. */
export function classifyTable(logicalName: string): string {
  return TABLE_TO_CAUSE.get(logicalName.trim().toLowerCase()) ?? OTHER_CAUSE_ID
}

export interface StorageTableRow {
  name: string
  displayName: string
  database: number
  file: number
  log: number
  total: number
  recordCount: number | null
  isCustom: boolean | null
}

export interface CauseTableShare {
  name: string
  displayName: string
  size: number
  isCustom: boolean | null
}

export interface CauseSummary {
  id: string
  label: string
  summary: string
  action: string
  learnUrl: string
  unit: 'MB' | 'records'
  /** Megabytes, or rows when only record counts are available. */
  size: number
  /** Fraction of the environment total, between 0 and 1. */
  share: number
  database: number
  file: number
  log: number
  tableCount: number
  hasCustomTables: boolean
  /** The largest member tables, so a cause can be traced to its tables. */
  topTables: CauseTableShare[]
}

const TOP_TABLES_PER_CAUSE = 5

/**
 * Group a table list into causes and rank them by size. Rows are measured in megabytes when the
 * licensing source answered, otherwise in row counts; the unit travels with every summary so the
 * page never presents rows as bytes.
 */
export function buildCauseSummaries(tables: readonly StorageTableRow[], unit: 'MB' | 'records'): CauseSummary[] {
  const sizeOf = (table: StorageTableRow) => (unit === 'MB' ? table.total : (table.recordCount ?? 0))
  const grouped = new Map<string, StorageTableRow[]>()
  let grandTotal = 0
  for (const table of tables) {
    const id = classifyTable(table.name)
    const list = grouped.get(id)
    if (list) list.push(table)
    else grouped.set(id, [table])
    grandTotal += sizeOf(table)
  }

  const summaries: CauseSummary[] = []
  for (const [id, members] of grouped) {
    const cause = getCause(id) ?? OTHER_CAUSE
    const size = members.reduce((sum, table) => sum + sizeOf(table), 0)
    const sorted = [...members].sort((a, b) => sizeOf(b) - sizeOf(a))
    summaries.push({
      id: cause.id,
      label: cause.label,
      summary: cause.summary,
      action: cause.action,
      learnUrl: cause.learnUrl,
      unit,
      size,
      share: grandTotal > 0 ? size / grandTotal : 0,
      database: members.reduce((sum, table) => sum + table.database, 0),
      file: members.reduce((sum, table) => sum + table.file, 0),
      log: members.reduce((sum, table) => sum + table.log, 0),
      tableCount: members.length,
      hasCustomTables: members.some((table) => table.isCustom === true),
      topTables: sorted.slice(0, TOP_TABLES_PER_CAUSE).map((table) => ({
        name: table.name,
        displayName: table.displayName,
        size: sizeOf(table),
        isCustom: table.isCustom,
      })),
    })
  }
  return summaries.sort((a, b) => b.size - a.size || a.label.localeCompare(b.label))
}
