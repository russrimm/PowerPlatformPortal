'use client';

import { useApiData } from '@/lib/apiClient';
import { ArrowLeftIcon, ClockIcon, CheckCircleIcon, XCircleIcon, ExclamationTriangleIcon, FunnelIcon, TrashIcon } from '@heroicons/react/24/outline';
import { format, subDays } from 'date-fns';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import PageHeader from '@/app/components/PageHeader';
import { CardSkeleton, TableSkeleton } from '@/app/components/Skeleton';
import FlowLogDetailsModal from './components/FlowLogDetailsModal';
import FlowLogsFiltersPanel from './components/FlowLogsFiltersPanel';
import FlowLogsSummaryCards from './components/FlowLogsSummaryCards';
import { useConfirm } from '@/components/ui/use-confirm';
import { useToast } from '@/app/components/Toast';

interface Environment {
  name: string;
  properties?: {
    displayName?: string;
    linkedEnvironmentMetadata?: {
      instanceUrl?: string;
    };
  };
}

interface FlowLog {
  flowlogid: string;
  starttime: string;
  endtime?: string;
  status: string;
  type?: string | number;
  level?: number;
  workflowname?: string;
  cloudflowid?: string;
  cloudflowrunid?: string;
  desktopflowid?: string;
  flowsessionid?: string;
  flowmachineid?: string;
  flowmachinegroupid?: string;
  workqueueid?: string;
  workqueueitemid?: string;
  errormessage?: string;
  errorcode?: string;
  createdon?: string;
  data?: any;
  ttlinseconds?: number;
}

interface FlowLogsScanStats {
  sessionsProcessed?: number;
  successCount?: number;
  errorCount?: number;
  sessionsWithLogs?: number;
  sessionScanLimit?: number;
  sessionScanLimitReached?: boolean;
}

interface FlowLogsResponse {
  value: FlowLog[];
  hasMore?: boolean;
  pagingCookie?: string;
  partitionScoped?: boolean;
  fallbackUsed?: string;
  directBlocked?: boolean;
  directBlockedStep?: string | null;
  partial?: boolean;
  sessionScanLimitReached?: boolean;
  queryMethod?: string;
  stats?: FlowLogsScanStats;
}

interface FlowLogsCountResponse {
  count: number | null;
  truncated?: boolean;
  countIsLowerBound?: boolean;
  hint?: string;
}

interface FlowlogsTableSelectResponse {
  value: Array<{
    flowlogid?: string;
    partitionid?: string;
    _flowsessionid_value?: string;
    [key: string]: unknown;
  }>;
  error?: string;
  details?: string;
}

function FlowLogsContent() {
  const searchParams = useSearchParams();
  const confirm = useConfirm();
  const { showToast } = useToast();
  const environmentIdFromUrl = searchParams.get('environmentId');
  const instanceUrlFromUrl = searchParams.get('instanceUrl');

  const minYmd = '2000-01-01';

  const toYmdLocal = (date: Date) => {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };

  // Date inputs use the user's local calendar day, so the max must too.
  const defaultEndYmd = toYmdLocal(new Date());
  const todayYmd = defaultEndYmd;
  const defaultStartYmd = toYmdLocal(subDays(new Date(), 30));

  const [selectedEnvironment, setSelectedEnvironment] = useState(environmentIdFromUrl || '');
  const [selectedLog, setSelectedLog] = useState<FlowLog | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sessionSearch, setSessionSearch] = useState<string>('');
  const [startDate, setStartDate] = useState<string>(defaultStartYmd);
  const [endDate, setEndDate] = useState<string>(defaultEndYmd);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [selectedLogIds, setSelectedLogIds] = useState<Set<string>>(() => new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [selectingAllInRange, setSelectingAllInRange] = useState(false);
  const [bulkTtlSeconds, setBulkTtlSeconds] = useState<string>('');
  const [bulkUpdatingTtl, setBulkUpdatingTtl] = useState(false);
  const [deletingOld, setDeletingOld] = useState(false);
  const [oldRemaining, setOldRemaining] = useState<number | null | undefined>(undefined);
  const [directMode, setDirectMode] = useState(false);
  const [ttlZeroFilter, setTtlZeroFilter] = useState(false);
  const [runningFlowlogsTableQuery, setRunningFlowlogsTableQuery] = useState(false);
  const [flowlogsTableRows, setFlowlogsTableRows] = useState<FlowlogsTableSelectResponse['value']>([]);
  const [flowlogsTableQueryError, setFlowlogsTableQueryError] = useState<string | null>(null);

  // Reset selection when the data source changes
  useEffect(() => {
    setSelectedLogIds(new Set());
  }, [selectedEnvironment, instanceUrlFromUrl]);

  useEffect(() => {
    setSelectedLogIds(new Set());
  }, [startDate, endDate]);

  useEffect(() => {
    setSelectedLogIds(new Set());
  }, [directMode]);

  const toIsoRange = () => {
    if (!startDate || !endDate) return null;

    const isValidYmd = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
    const isReasonable = (value: string) => {
      if (!isValidYmd(value)) return false;
      const year = Number(value.slice(0, 4));
      return Number.isFinite(year) && year >= 2000 && year <= 2100;
    };

    if (!isReasonable(startDate) || !isReasonable(endDate)) return null;
    if (startDate > endDate) return null;

    // Use UTC to avoid locale-dependent server filtering.
    const startIso = new Date(`${startDate}T00:00:00.000Z`).toISOString();
    const endIso = new Date(`${endDate}T23:59:59.999Z`).toISOString();
    return { startIso, endIso };
  };

  // Fetch environments
  const { data: environmentsData, error: environmentsError, isLoading: environmentsLoading } = useApiData<{ value: Environment[] }>(
    '/api/power-platform/environments',
    {
      revalidateOnFocus: false,
      dedupingInterval: 10000,
    }
  );

  const environments = environmentsData?.value || [];

  const hasSelection = !!selectedEnvironment || !!instanceUrlFromUrl;

  // Get instance URL for selected environment
  const instanceUrl = (() => {
    // If the user has selected an environment in the dropdown, it wins.
    if (selectedEnvironment) {
      const env = environments.find(e => {
        const envId = e.name.split('/').pop();
        return envId === selectedEnvironment;
      });
      return env?.properties?.linkedEnvironmentMetadata?.instanceUrl || '';
    }
    // Otherwise, allow deep-linking directly by instanceUrl.
    return instanceUrlFromUrl || '';
  })();

  // Fetch flow logs
  const isoRange = toIsoRange();
  const { data: logsData, error: logsError, isLoading: logsLoading } = useApiData<FlowLogsResponse>(
    instanceUrl
      ? (() => {
          const params = new URLSearchParams();
          params.set('instanceUrl', instanceUrl);
          params.set('$top', '100');
          if (directMode) params.set('direct', '1');
          if (isoRange) {
            params.set('startDate', isoRange.startIso);
            params.set('endDate', isoRange.endIso);
          }
          return `/api/power-platform/dataverse/flowlogs?${params.toString()}`;
        })()
      : null,
    {
      revalidateOnFocus: false,
      dedupingInterval: 30000,
    }
  );

  const { data: countData } = useApiData<FlowLogsCountResponse>(
    instanceUrl && isoRange
      ? (() => {
          const params = new URLSearchParams();
          params.set('instanceUrl', instanceUrl);
          params.set('countOnly', '1');
          params.set('startDate', isoRange.startIso);
          params.set('endDate', isoRange.endIso);
          return `/api/power-platform/dataverse/flowlogs?${params.toString()}`;
        })()
      : null,
    {
      revalidateOnFocus: false,
      dedupingInterval: 30000,
    }
  );

  const allLogs = logsData?.value || [];

  // Filter logs by status, session, and TTL
  const filteredLogs = allLogs.filter(log => {
    // TTL=0 filter (orphaned/zero-TTL records)
    if (ttlZeroFilter && log.ttlinseconds !== 0) return false;

    // Status filter
    if (statusFilter !== 'all') {
      const status = log.status?.toLowerCase() || '';
      if (statusFilter === 'succeeded' && !status.includes('succeed')) return false;
      if (statusFilter === 'failed' && !status.includes('fail')) return false;
      if (statusFilter === 'running' && log.endtime) return false;
    }
    
    // Session search filter
    if (sessionSearch.trim()) {
      const searchTerm = sessionSearch.toLowerCase();
      return log.flowsessionid?.toLowerCase().includes(searchTerm) ||
             log.workflowname?.toLowerCase().includes(searchTerm);
    }
    
    return true;
  });

  // Get status icon and color
  const getStatusDisplay = (status: string) => {
    const statusLower = status?.toLowerCase() || '';
    
    if (statusLower.includes('succeeded') || statusLower.includes('success')) {
      return {
        icon: <CheckCircleIcon className="h-5 w-5" />,
        color: 'text-(--portal-standard-success-text)',
        bgColor: 'bg-(--portal-standard-success-bg)',
        label: 'Succeeded'
      };
    } else if (statusLower.includes('failed') || statusLower.includes('error')) {
      return {
        icon: <XCircleIcon className="h-5 w-5" />,
        color: 'text-(--portal-standard-danger-text)',
        bgColor: 'bg-(--portal-standard-danger-bg)',
        label: 'Failed'
      };
    } else if (statusLower.includes('running') || statusLower.includes('inprogress')) {
      return {
        icon: <ClockIcon className="h-5 w-5 animate-spin" />,
        color: 'text-(--portal-standard-info-text)',
        bgColor: 'bg-(--portal-standard-info-bg)',
        label: 'Running'
      };
    } else if (statusLower.includes('cancelled') || statusLower.includes('canceled')) {
      return {
        icon: <ExclamationTriangleIcon className="h-5 w-5" />,
        color: 'text-(--portal-standard-warning-text)',
        bgColor: 'bg-(--portal-standard-warning-bg)',
        label: 'Cancelled'
      };
    } else {
      return {
        icon: <ClockIcon className="h-5 w-5" />,
        color: 'text-(--portal-standard-muted)',
        bgColor: 'bg-(--portal-standard-surface)',
        label: status || 'Unknown'
      };
    }
  };

  // Calculate duration
  const formatStarted = (starttime: string) => {
    const date = new Date(starttime);
    return Number.isNaN(date.getTime()) ? 'Unknown' : format(date, 'MMM d, yyyy h:mm:ss a');
  };

  const getDuration = (starttime: string, endtime?: string) => {
    if (!endtime) return 'In progress...';
    
    try {
      const start = new Date(starttime);
      const end = new Date(endtime);
      const durationMs = end.getTime() - start.getTime();
      if (!Number.isFinite(durationMs)) return 'N/A';      
      if (durationMs < 1000) return `${durationMs}ms`;
      if (durationMs < 60000) return `${(durationMs / 1000).toFixed(1)}s`;
      if (durationMs < 3600000) return `${(durationMs / 60000).toFixed(1)}m`;
      return `${(durationMs / 3600000).toFixed(1)}h`;
    } catch {
      return 'N/A';
    }
  };

  const formatTopLevelValue = (value: unknown, maxLen = 260) => {
    if (value == null) return ''
    if (typeof value === 'string') return value.length > maxLen ? `${value.slice(0, maxLen)}…` : value
    try {
      const json = JSON.stringify(value)
      if (!json) return ''
      return json.length > maxLen ? `${json.slice(0, maxLen)}…` : json
    } catch {
      return String(value)
    }
  }

  const getFlowLogTopLevelFields = (log: FlowLog) => {
    const data: any = log.data
    const name = data?.name ?? data?.actionName ?? data?.stepName ?? data?.displayName
    const inputs = data?.inputs ?? data?.input ?? data?.inputParameters
    const outputs = data?.outputs ?? data?.output ?? data?.outputParameters
    return {
      name: typeof name === 'string' ? name : undefined,
      inputs,
      outputs,
    }
  }

  const handleViewDetails = (log: FlowLog) => {
    setSelectedLog(log);
    setShowDetails(true);
  };

  const handleCloseDetails = () => {
    setShowDetails(false);
    setSelectedLog(null);
  };

  const handleDelete = async (log: FlowLog, event: React.MouseEvent) => {
    event.stopPropagation(); // Prevent opening details modal
    
    if (!instanceUrl) {
      showToast('warning', 'No environment selected');
      return;
    }

    const workflowName = log.workflowname || 'this log';
    const confirmed = await confirm({
      title: `Delete log for "${workflowName}"?`,
      description: 'This action cannot be undone.',
      destructive: true,
      confirmText: 'Delete',
    });
    
    if (!confirmed) return;

    setDeletingId(log.flowlogid);

    try {
      const response = await fetch(`/api/power-platform/dataverse/flowlogs?instanceUrl=${encodeURIComponent(instanceUrl)}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          flowlogIds: [log.flowlogid]
        }),
      });

      const result = await response.json();

      if (result.success) {
        showToast('success', `Deleted log for "${workflowName}"`);
        // Refresh the logs list
        window.location.reload();
      } else if (result.partialSuccess) {
        showToast('warning', `Partially deleted: ${result.message}`);
        window.location.reload();
      } else {
        showToast('error', `Failed to delete log: ${result.error || 'Unknown error'}`);
      }
    } catch (error) {
      console.error('Delete error:', error);
      showToast('error', `Failed to delete log: ${error instanceof Error ? error.message : 'Network error'}`);
    } finally {
      setDeletingId(null);
    }
  };

  const handleBulkDelete = async () => {
    if (!instanceUrl) {
      showToast('warning', 'No environment selected');
      return;
    }

    const ids = Array.from(selectedLogIds);
    if (ids.length === 0) return;

    const confirmed = await confirm({
      title: `Delete ${ids.length} log${ids.length === 1 ? '' : 's'}?`,
      description: 'This action cannot be undone.',
      destructive: true,
      confirmText: 'Delete',
    });
    if (!confirmed) return;

    setBulkDeleting(true);
    try {
      const response = await fetch(
        `/api/power-platform/dataverse/flowlogs?instanceUrl=${encodeURIComponent(instanceUrl)}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ flowlogIds: ids }),
        }
      );

      const result = await response.json().catch(() => ({} as any));

      if (result?.success) {
        showToast('success', result.message || `Deleted ${result.deletedCount ?? ids.length} log(s)`);
        setSelectedLogIds(new Set());
        window.location.reload();
        return;
      }

      if (result?.partialSuccess) {
        showToast('warning', result.message || 'Partially deleted selected logs');
        setSelectedLogIds(new Set());
        window.location.reload();
        return;
      }

      showToast('error', `Failed to delete logs: ${result?.error || 'Unknown error'}`);
    } catch (e: any) {
      showToast('error', `Failed to delete logs: ${e?.message || 'Unknown error'}`);
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleSelectAllInRange = async () => {
    if (!instanceUrl) {
      showToast('warning', 'No environment selected');
      return;
    }

    if (!startDate || !endDate) {
      showToast('warning', 'Select a start and end date first');
      return;
    }

    const range = toIsoRange();
    if (!range) return;

    setSelectingAllInRange(true);
    try {
      const params = new URLSearchParams();
      params.set('instanceUrl', instanceUrl);
      params.set('$top', '100');
      if (directMode) params.set('direct', '1');
      params.set('startDate', range.startIso);
      params.set('endDate', range.endIso);
      params.set('idsOnly', '1');
      params.set('maxIds', '10000');
      params.set('maxSessions', '500');

      const res = await fetch(`/api/power-platform/dataverse/flowlogs?${params.toString()}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({} as any));
        throw new Error(err?.error || err?.message || `Request failed (${res.status})`);
      }

      const json = (await res.json()) as {
        ids?: string[];
        total?: number;
        truncated?: boolean;
        directBlocked?: boolean;
        partial?: boolean;
        stats?: FlowLogsScanStats;
      };
      const ids = (json.ids || []).filter(Boolean);

      if (json.directBlocked && ids.length === 0) {
        // Dataverse blocked direct idsOnly on this elastic table and no fallback ids were returned.
        const visibleIds = filteredLogs.map(l => l.flowlogid).filter(Boolean);
        setSelectedLogIds(new Set(visibleIds));
        showToast(
          'warning',
          `Dataverse blocked direct select-all for this elastic table. Selected ${visibleIds.length} currently visible record(s) instead. Delete this batch and reload to continue.`
        );
        return;
      }

      if (json.directBlocked && ids.length > 0) {
        setSelectedLogIds(new Set(ids));
        showToast(
          'warning',
          `Dataverse blocked direct flowlog query, so fallback IDs were collected via FlowSessions instead (${ids.length} selected). Orphaned rows without a parent FlowSession cannot be enumerated by this API path.`
        );
        return;
      }

      setSelectedLogIds(new Set(ids));

      if (json.partial) {
        const failed = json.stats?.errorCount ?? 0;
        showToast(
          'warning',
          `Selected ${ids.length} log(s), but ${failed} flow session(s) could not be read. The selection may be incomplete.`
        );
      } else if (json.truncated) {
        showToast(
          'warning',
          `Selected ${ids.length} log(s), but the server stopped early (limit reached). Narrow the date range and try again.`
        );
      }
    } catch (e: any) {
      showToast('error', `Failed to select logs in range: ${e?.message || 'Unknown error'}`);
    } finally {
      setSelectingAllInRange(false);
    }
  };

  const handleBulkUpdateTtl = async () => {
    if (!instanceUrl) {
      showToast('warning', 'No environment selected')
      return
    }

    const ids = Array.from(selectedLogIds)
    if (ids.length === 0) return

    const ttl = Number.parseInt(bulkTtlSeconds, 10)
    if (!Number.isFinite(ttl) || ttl < 0) {
      showToast('warning', 'Enter a valid TTL value in seconds (0 or greater)')
      return
    }

    const confirmed = await confirm({
      title: `Set TTL to ${ttl} seconds?`,
      description: `Apply to ${ids.length} selected log${ids.length === 1 ? '' : 's'}.`,
      confirmText: 'Apply',
    })
    if (!confirmed) return

    setBulkUpdatingTtl(true)
    try {
      // Dataverse elastic table TTL uses a sentinel for "never expire".
      // UI treats 0 as "Forever"; map it to the sentinel to avoid Dataverse 400s.
      const dataverseTtl = ttl === 0 ? -1 : ttl

      const response = await fetch('/api/power-platform/dataverse/elastic-table/update-multiple', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          entitySetName: 'flowlogs',
          tableLogicalName: 'flowlog',
          primaryIdAttribute: 'flowlogid',
          rows: ids.map((id) => ({
            id,
            data: { ttlinseconds: dataverseTtl },
          })),
        }),
      })

      const json = await response.json().catch(() => ({} as any))
      if (response.ok && json?.success) {
        showToast('success', `Updated TTL for ${json?.updated ?? ids.length} log(s)`)
        setSelectedLogIds(new Set())
        window.location.reload()
        return
      }

      const message = json?.error || json?.message || `Request failed (${response.status})`
      showToast('error', `Failed to update TTL: ${message}`)
    } catch (e: any) {
      showToast('error', `Failed to update TTL: ${e?.message || 'Unknown error'}`)
    } finally {
      setBulkUpdatingTtl(false)
    }
  }

  const handleDeleteOldest = async () => {
    if (!instanceUrl) {
      showToast('warning', 'No environment selected');
      return;
    }

    const confirmed = await confirm({
      title: 'Delete oldest flowlog?',
      description: 'Delete the single oldest flowlog with createdon before 2026-01-01. This cannot be undone.',
      destructive: true,
      confirmText: 'Delete oldest',
    });
    if (!confirmed) return;

    setDeletingOld(true);
    try {
      const res = await fetch(
        `/api/power-platform/dataverse/flowlogs/purge-old?instanceUrl=${encodeURIComponent(instanceUrl)}`,
        { method: 'POST' }
      );
      const json = await res.json().catch(() => ({} as any));
      if (!res.ok) {
        showToast('error', `Failed: ${json?.error || `HTTP ${res.status}`}`);
        return;
      }
      setOldRemaining(typeof json.remaining === 'number' ? json.remaining : null);
    } catch (e: any) {
      showToast('error', `Failed: ${e?.message || 'Unknown error'}`);
    } finally {
      setDeletingOld(false);
    }
  };

  const handleRunFlowlogsTableQuery = async () => {
    if (!instanceUrl) {
      showToast('warning', 'No environment selected');
      return;
    }

    setRunningFlowlogsTableQuery(true);
    setFlowlogsTableQueryError(null);
    setFlowlogsTableRows([]);

    try {
      const params = new URLSearchParams();
      params.set('instanceUrl', instanceUrl);
      params.set('tableSelect', '1');

      const res = await fetch(`/api/power-platform/dataverse/flowlogs?${params.toString()}`);
      const json = (await res.json().catch(() => ({} as FlowlogsTableSelectResponse))) as FlowlogsTableSelectResponse;

      if (!res.ok) {
        throw new Error(json?.error || json?.details || `Request failed (${res.status})`);
      }

      setFlowlogsTableRows(Array.isArray(json?.value) ? json.value : []);
    } catch (e: any) {
      setFlowlogsTableQueryError(e?.message || 'Failed to run flowlogs table query');
    } finally {
      setRunningFlowlogsTableQuery(false);
    }
  };

  return (
    <div className="container mx-auto px-4 py-6">
      <Link
        href="/power-platform/flows"
        className="mb-2 inline-flex items-center gap-1 text-sm text-(--portal-standard-info-text) hover:underline"
      >
        <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" />
        Back to flows
      </Link>
      <PageHeader
        eyebrow="Power Platform"
        title="Desktop flow run logs"
        description={
          <>
            View desktop flow run action logs (Logs V2) stored in the Dataverse Flow Logs table. To
            browse any other Dataverse elastic table, use the{' '}
            <Link
              href="/power-platform/elastic-logs"
              className="text-(--portal-standard-info-text) underline"
            >
              Elastic log viewer
            </Link>
            .
          </>
        }
        icon={ClockIcon}
        accent="purple"
        className="mb-2"
      />
      <div className="mb-6">
        {instanceUrl && isoRange && countData && typeof countData.count === 'number' && (
          <p className="mt-2 text-sm text-(--portal-standard-muted)">
            Range count:{' '}
            <span className="font-medium text-(--portal-standard-text)">
              {countData.countIsLowerBound ? `≥${countData.count}` : `${countData.count}`}
            </span>
            {countData.truncated ? (
              <span className="ml-2 text-xs text-(--portal-standard-muted)">
                (truncated)
              </span>
            ) : null}
          </p>
        )}
      </div>

      {/* Environment Selector */}
      <div className="mb-6 bg-(--portal-standard-panel) rounded-lg border border-(--portal-standard-border) p-4">
        <label htmlFor="environment" className="block text-sm font-medium text-(--portal-standard-text) mb-2">
          Select environment
        </label>
        {environmentsLoading ? (
          <div className="animate-pulse h-10 bg-(--portal-standard-border)/50 rounded"></div>
        ) : environmentsError ? (
          <div className="text-(--portal-standard-danger-text) text-sm">Failed to load environments</div>
        ) : (
          <select
            id="environment"
            value={selectedEnvironment}
            onChange={(e) => setSelectedEnvironment(e.target.value)}
            className="w-full px-3 py-2 border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          >
            <option value="">-- Select an environment --</option>
            {environments.map((env) => {
              const envId = env.name.split('/').pop();
              return (
                <option key={env.name} value={envId}>
                  {env.properties?.displayName || envId}
                </option>
              );
            })}
          </select>
        )}
      </div>

      {/* Content */}
      {!hasSelection ? (
        <div className="text-center py-12 bg-(--portal-standard-panel) rounded-lg border border-(--portal-standard-border)">
          <FunnelIcon className="mx-auto h-12 w-12 text-(--portal-standard-muted)" />
          <h3 className="mt-2 text-sm font-medium text-(--portal-standard-text)">No environment selected</h3>
          <p className="mt-1 text-sm text-(--portal-standard-muted)">
            Select an environment above to view its desktop flow run logs.
          </p>
        </div>
      ) : !instanceUrl && !environmentsLoading && !environmentsError ? (
        <div role="status" className="text-center py-12 bg-(--portal-standard-panel) rounded-lg border border-(--portal-standard-border)">
          <ExclamationTriangleIcon className="mx-auto h-12 w-12 text-(--portal-standard-muted)" aria-hidden="true" />
          <h3 className="mt-2 text-sm font-medium text-(--portal-standard-text)">No Dataverse database</h3>
          <p className="mt-1 text-sm text-(--portal-standard-muted)">
            This environment has no Dataverse database, so it has no flow logs table. Select a different environment.
          </p>
        </div>
      ) : !instanceUrl ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
          </div>
          <TableSkeleton rows={15} cols={5} />
        </div>
      ) : logsLoading ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
          </div>
          <TableSkeleton rows={15} cols={5} />
        </div>
      ) : logsError ? (
        <div className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-4 sm:p-6">
          <div className="flex items-start gap-3">
            <XCircleIcon className="h-5 w-5 text-(--portal-standard-danger-text) flex-shrink-0 mt-0.5" />
            <div>
              <h4 className="text-sm font-medium text-(--portal-standard-danger-text)">
                Failed to load flow logs
              </h4>
              <p className="text-sm text-(--portal-standard-danger-text) mt-1">
                {logsError.message || 'An error occurred while fetching flow logs'}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <>
          <FlowLogsSummaryCards allLogs={allLogs} />

          <FlowLogsFiltersPanel
            sessionSearch={sessionSearch}
            setSessionSearch={setSessionSearch}
            startDate={startDate}
            setStartDate={setStartDate}
            endDate={endDate}
            setEndDate={setEndDate}
            minYmd={minYmd}
            todayYmd={todayYmd}
            handleSelectAllInRange={handleSelectAllInRange}
            selectingAllInRange={selectingAllInRange}
            bulkDeleting={bulkDeleting}
            directMode={directMode}
            setDirectMode={setDirectMode}
            handleRunFlowlogsTableQuery={handleRunFlowlogsTableQuery}
            instanceUrl={instanceUrl}
            runningFlowlogsTableQuery={runningFlowlogsTableQuery}
            directBlocked={logsData?.directBlocked}
            statusFilter={statusFilter}
            setStatusFilter={setStatusFilter}
            allLogs={allLogs}
            ttlZeroFilter={ttlZeroFilter}
            setTtlZeroFilter={setTtlZeroFilter}
            flowlogsTableQueryError={flowlogsTableQueryError}
            flowlogsTableRows={flowlogsTableRows}
          />

          {(logsData?.partial || logsData?.sessionScanLimitReached) && (
            <div
              role="status"
              className="mb-4 flex items-start gap-2 rounded-md bg-(--portal-standard-warning-bg) border border-(--portal-standard-warning-text)/30 px-3 py-2 text-sm text-(--portal-standard-warning-text)"
            >
              <ExclamationTriangleIcon className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
              <div>
                <strong>Results may be incomplete.</strong>
                {logsData?.partial
                  ? ` ${logsData.stats?.errorCount ?? 0} of ${logsData.stats?.sessionsProcessed ?? 0} flow session(s) could not be read.`
                  : ''}
                {logsData?.sessionScanLimitReached
                  ? ` Only the ${logsData.stats?.sessionsProcessed ?? 0} most recent flow session(s) were checked. Narrow the date range to see older logs.`
                  : ''}
              </div>
            </div>
          )}

          {/* Logs List */}
          {filteredLogs.length === 0 ? (
            <div className="text-center py-12 bg-(--portal-standard-panel) rounded-lg border border-(--portal-standard-border)">
              <ClockIcon className="mx-auto h-12 w-12 text-(--portal-standard-muted)" aria-hidden="true" />
              <h3 className="mt-2 text-sm font-medium text-(--portal-standard-text)">No logs found</h3>
              {allLogs.length > 0 ? (
                <p className="mt-1 text-sm text-(--portal-standard-muted)">
                  No flow logs match the current filter.
                </p>
              ) : (
                <div className="mx-auto mt-1 max-w-xl space-y-2 text-sm text-(--portal-standard-muted)">
                  <p>
                    {typeof logsData?.stats?.sessionsProcessed === 'number'
                      ? `Checked ${logsData.stats.sessionsProcessed} flow session(s) in this date range and found no action logs.`
                      : 'No flow logs were returned for this date range.'}
                  </p>
                  <p>
                    Desktop flow action logs are written to this table only when the environment uses Logs V2.
                    With the default setting (V1), logs are kept on the flow session instead. An administrator can
                    change this in the Power Platform admin center under Environment settings → Product → Features →
                    Desktop flow run action logs.
                  </p>
                  <p>
                    <a
                      href="https://learn.microsoft.com/power-automate/desktop-flows/configure-desktop-flow-logs"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-(--portal-standard-info-text) hover:text-(--portal-standard-info-text) underline"
                    >
                      Learn how to configure desktop flow logs
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3 bg-(--portal-standard-panel) rounded-lg border border-(--portal-standard-border) p-3">
                <div className="text-sm text-(--portal-standard-muted)">
                  {selectedLogIds.size} selected
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-2">
                    <label htmlFor="bulk-ttl-seconds" className="text-xs text-(--portal-standard-muted)">TTL (seconds)</label>
                    <input
                      id="bulk-ttl-seconds"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      value={bulkTtlSeconds}
                      onChange={(e) => setBulkTtlSeconds(e.target.value)}
                      disabled={bulkDeleting || bulkUpdatingTtl}
                      className="w-32 px-3 py-1.5 border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent text-sm"
                      placeholder="e.g. 3600"
                      title="Set FlowLogs TTL in seconds"
                    />
                    <button
                      type="button"
                      onClick={handleBulkUpdateTtl}
                      disabled={selectedLogIds.size === 0 || bulkDeleting || bulkUpdatingTtl || !bulkTtlSeconds.trim()}
                      className="inline-flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      title={selectedLogIds.size === 0 ? 'Select logs (or use Select all in range) first' : 'Update TTL for selected logs'}
                    >
                      {bulkUpdatingTtl ? (
                        <div className="h-4 w-4 border-2 border-(--portal-standard-info-text) dark:border-blue-400 border-t-transparent rounded-full animate-spin" />
                      ) : null}
                      Set TTL
                    </button>
                  </div>
                  {selectedLogIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedLogIds(new Set())}
                      disabled={bulkDeleting || bulkUpdatingTtl}
                      className="px-3 py-1.5 text-sm text-(--portal-standard-muted) hover:text-(--portal-standard-text) disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleBulkDelete}
                    disabled={selectedLogIds.size === 0 || bulkDeleting || bulkUpdatingTtl}
                    className="inline-flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    title={selectedLogIds.size === 0 ? 'Select logs to delete' : 'Delete selected logs'}
                  >
                    {bulkDeleting ? (
                      <div className="h-4 w-4 border-2 border-(--portal-standard-danger-text) dark:border-red-400 border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <TrashIcon className="h-4 w-4" />
                    )}
                    Delete selected
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteOldest}
                    disabled={!instanceUrl || deletingOld || bulkDeleting || bulkUpdatingTtl}
                    className="inline-flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-(--portal-standard-warning-text) hover:bg-(--portal-standard-warning-bg) rounded-md border border-(--portal-standard-warning-text)/30 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    title="Delete the single oldest flowlog with createdon before 2026-01-01"
                  >
                    {deletingOld ? (
                      <div className="h-4 w-4 border-2 border-(--portal-standard-warning-text) dark:border-orange-400 border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <TrashIcon className="h-4 w-4" />
                    )}
                    Delete 1 pre-2026
                  </button>
                  {oldRemaining !== undefined && (
                    <span className="text-xs text-(--portal-standard-muted) whitespace-nowrap">
                      Pre-2026 remaining:{' '}
                      <span className="font-semibold text-(--portal-standard-text)">
                        {oldRemaining === null ? 'unknown' : oldRemaining.toLocaleString()}
                      </span>
                    </span>
                  )}
                </div>
              </div>

              {filteredLogs.map((log) => {
                const statusDisplay = getStatusDisplay(log.status);
                const duration = getDuration(log.starttime, log.endtime);

                const top = getFlowLogTopLevelFields(log)
                const ttlText =
                  typeof log.ttlinseconds === 'number'
                    ? log.ttlinseconds <= 0
                      ? 'Forever'
                      : `${log.ttlinseconds}s`
                    : '—'

                const isSelected = selectedLogIds.has(log.flowlogid);

                return (
                  <div
                    key={log.flowlogid}
                    className="border border-(--portal-standard-border) rounded-lg bg-(--portal-standard-panel) hover:shadow-md transition-shadow cursor-pointer"
                    onClick={() => handleViewDetails(log)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        handleViewDetails(log)
                      }
                    }}
                  >
                    <div className="p-4">
                      <div className="flex items-start justify-between gap-4">
                        {/* Status and Workflow */}
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={bulkDeleting || bulkUpdatingTtl}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const checked = e.target.checked
                              setSelectedLogIds((prev) => {
                                const next = new Set(prev)
                                if (checked) next.add(log.flowlogid)
                                else next.delete(log.flowlogid)
                                return next
                              })
                            }}
                            aria-label={isSelected ? 'Deselect log' : 'Select log'}
                            title={isSelected ? 'Deselect log' : 'Select log'}
                            className="mt-2 h-4 w-4 rounded border-(--portal-standard-border)"
                          />
                          <div className={`p-2 rounded-lg ${statusDisplay.bgColor}`}>
                            <div className={statusDisplay.color}>
                              {statusDisplay.icon}
                            </div>
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1">
                              <span className={`text-sm font-medium ${statusDisplay.color}`}>
                                {statusDisplay.label}
                              </span>
                              {log.type && (
                                <span className="text-xs px-2 py-0.5 bg-(--portal-standard-surface) text-(--portal-standard-muted) rounded">
                                  {log.type}
                                </span>
                              )}
                            </div>
                            {log.workflowname && (
                              <p className="text-sm font-medium text-(--portal-standard-text) truncate">
                                {log.workflowname}
                              </p>
                            )}

                            {top.name && (
                              <p className="text-xs text-(--portal-standard-text) mt-1 truncate">
                                Name: {top.name}
                              </p>
                            )}

                            {top.inputs != null && (
                              <p className="text-xs text-(--portal-standard-muted) mt-1 truncate">
                                Inputs: {formatTopLevelValue(top.inputs)}
                              </p>
                            )}

                            {top.outputs != null && (
                              <p className="text-xs text-(--portal-standard-muted) mt-1 truncate">
                                Outputs: {formatTopLevelValue(top.outputs)}
                              </p>
                            )}
                            {log.flowsessionid && (
                              <p className="text-xs text-(--portal-standard-muted) font-mono mt-1">
                                Session: {log.flowsessionid}
                              </p>
                            )}
                            <div className="flex items-center gap-4 mt-2 text-xs text-(--portal-standard-muted)">
                              <span>
                                Started: {formatStarted(log.starttime)}
                              </span>
                              <span>Duration: {duration}</span>
                              <span>TTL: {ttlText}</span>
                            </div>
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex-shrink-0 flex items-center gap-2">
                          {log.errormessage && (
                            <span className="text-xs px-2 py-1 bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) rounded">
                              Error
                            </span>
                          )}
                          <button
                            onClick={(e) => handleDelete(log, e)}
                            disabled={deletingId === log.flowlogid || bulkDeleting || bulkUpdatingTtl}
                            className="p-2 text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            title="Delete log"
                            aria-label={`Delete log${log.workflowname ? ` for ${log.workflowname}` : ''}`}
                          >
                            {deletingId === log.flowlogid ? (
                              <div className="h-5 w-5 border-2 border-(--portal-standard-danger-text) dark:border-red-400 border-t-transparent rounded-full animate-spin" />
                            ) : (
                              <TrashIcon className="h-5 w-5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination hint */}
          {logsData?.hasMore && (
            <div className="mt-4 text-center bg-(--portal-standard-panel) rounded-lg border border-(--portal-standard-border) p-4">
              <p className="text-sm text-(--portal-standard-muted)">
                Showing the first {allLogs.length} logs for this date range. More logs exist; narrow the date range to see them.
              </p>
            </div>
          )}
        </>
      )}

      <FlowLogDetailsModal
        showDetails={showDetails}
        selectedLog={selectedLog}
        onClose={handleCloseDetails}
        getStatusDisplay={getStatusDisplay}
        getDuration={getDuration}
      />
    </div>
  );
}

export default function FlowLogsPage() {
  return (
    <Suspense fallback={
      <div className="container mx-auto px-4 py-6">
        <div className="flex justify-center items-center h-40">
          <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-(--portal-standard-info-text)"></div>
        </div>
      </div>
    }>
      <FlowLogsContent />
    </Suspense>
  );
}
