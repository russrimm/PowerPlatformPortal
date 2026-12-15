'use client';

import { useApiData } from '@/lib/apiClient';
import { getCsrfCookieCandidates } from '@/lib/authCookies';
import { buildNativePortalLink } from '@/lib/nativePortalLinks';
import { ChatBubbleLeftRightIcon, NoSymbolIcon, PlayIcon, PuzzlePieceIcon, ShareIcon } from '@heroicons/react/24/outline';
import { ColumnsButton } from '@/components/ui/columns-button';
import PageHeader from '@/app/components/PageHeader';
import { PowerAppCoverageNotice } from '@/components/power-platform/PowerAppCoverageNotice';
import { PowerAppKindBadge } from '@/components/power-platform/PowerAppKindBadge';
import {
  POWER_APP_KIND_INFO, emptyPowerAppKindCounts, isPowerAppKindUnavailable, parsePowerAppKindFilter,
  powerAppKindFilterOrder, taggedPowerAppKind, type PowerAppKind, type PowerAppTypeStatus,
} from '@/lib/power-platform/powerAppKinds';
import { formatCalendarDate } from '@/lib/time';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import AppDetailsModal, { App, ConnectionReference, connectorDisplayName } from './components/AppDetailsModal';
import ShareAppModal from './components/ShareAppModal';
import { useConfirm } from '@/components/ui/use-confirm';
import styles from './appsTable.module.css';

// ── helpers ──────────────────────────────────────────────────────────────────

function getCsrfToken(): string | null {
  if (typeof document === 'undefined') return null;
  const cookieNames = getCsrfCookieCandidates();
  for (const name of cookieNames) {
    const cookie = document.cookie.split('; ').find(e => e.startsWith(`${name}=`));
    if (cookie) {
      const value = decodeURIComponent(cookie.split('=')[1] ?? '');
      const token = value.split('|')[0] || null;
      if (token) return token;
    }
  }
  return null;
}

function normalizeEnvId(id: string): string {
  return id.replace(/^environments\//, '').replace(/^default-/i, '');
}

function isModelDrivenApp(app: App): boolean {
  const type = String(app.type || '').toLowerCase();
  const tags = (app.tags as Record<string, unknown>) || {};
  const primaryFormFactor = String(tags.primaryFormFactor || '').toLowerCase();
  return (
    app._appKind === 'ModelDriven' ||
    type.includes('modeldriven') ||
    type.includes('model-driven') ||
    type.includes('dynamics') ||
    type === 'microsoft.dynamics/apps' ||
    primaryFormFactor === 'desktop' ||
    Boolean(
      (app.appUris as Record<string, unknown> | undefined)
        ?.documentUri?.toString()
        ?.includes('dynamics.com')
    )
  );
}

/** Kind from the apps API tag, falling back to the canvas/model-driven heuristics for untagged rows. */
function kindOfApp(app: App): PowerAppKind {
  return taggedPowerAppKind(app) ?? (isModelDrivenApp(app) ? 'model-driven' : 'canvas');
}

function freshnessColor(dateStr?: string): string {
  if (!dateStr) return '';
  const monthsAgo = (Date.now() - new Date(dateStr).getTime()) / (1000 * 60 * 60 * 24 * 30);
  if (monthsAgo > 6) return 'bg-red-500 ring-2 ring-red-200 dark:ring-red-800';
  if (monthsAgo >= 3) return 'bg-yellow-500 ring-2 ring-yellow-200 dark:ring-yellow-800';
  return 'bg-green-500 ring-2 ring-green-200 dark:ring-green-800';
}

// ── types ─────────────────────────────────────────────────────────────────────

interface ProcessedEnvironment {
  id: string;
  fullName: string;
  name: string;
  type: string;
  instanceUrl: string | null;
}

interface RawEnvironment {
  name: string;
  properties?: {
    displayName?: string;
    environmentSku?: string;
    linkedEnvironmentMetadata?: { instanceApiUrl?: string; instanceUrl?: string };
  };
}

interface EnvironmentsResponse { value?: RawEnvironment[] }
interface AppsResponse { value?: App[]; typeStatus?: PowerAppTypeStatus[] }
interface ConnectorEntry {
  id?: string;
  name?: string;
  properties?: { displayName?: string; iconUri?: string; iconUrl?: string; tier?: string };
}
interface ConnectorsResponse { value?: ConnectorEntry[] }
type TypeFilter = 'all' | PowerAppKind;

// ── SortHeader ────────────────────────────────────────────────────────────────

function SortHeader({ col, label, sortBy, sortDir, onSort, className = '' }: {
  col: string; label: string; sortBy: string; sortDir: 'asc' | 'desc';
  onSort: (col: string) => void; className?: string;
}) {
  return (
    <th
      scope="col"
      className="p-0"
      aria-sort={sortBy === col ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      <button
        type="button"
        onClick={() => onSort(col)}
        className={`w-full px-4 py-3 text-left font-semibold hover:bg-(--portal-standard-border)/30 transition-colors ${className}`}
      >
        <span className="inline-flex items-center gap-1">
          {label}
          {sortBy === col && <span aria-hidden="true" className="text-xs">{sortDir === 'asc' ? '▲' : '▼'}</span>}
        </span>
      </button>
    </th>
  );
}

// ── main component ────────────────────────────────────────────────────────────

function PowerAppsContent() {
  const searchParams = useSearchParams();
  const confirm = useConfirm();
  const rawEnvId = searchParams.get('environmentId');
  const rawFilter = parsePowerAppKindFilter(searchParams.get('filter'));

  const [selectedEnvironment, setSelectedEnvironment] = useState<string>(
    rawEnvId ? normalizeEnvId(rawEnvId) : ''
  );
  const [typeFilter, setTypeFilter] = useState<TypeFilter>(rawFilter);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedApp, setSelectedApp] = useState<App | null>(null);
  const [expandedConnectors, setExpandedConnectors] = useState<Set<string>>(new Set());
  const [blockingAppId, setBlockingAppId] = useState<string | null>(null);
  const [sharingApp, setSharingApp] = useState<App | null>(null);
  const [blockedIds, setBlockedIds] = useState<Set<string>>(new Set());
  const [blockError, setBlockError] = useState<string | null>(null);
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(new Set());
  const [colPickerOpen, setColPickerOpen] = useState(false);
  const colPickerRef = useRef<HTMLDivElement>(null);
  const colButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!colPickerOpen) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (colPickerRef.current && !colPickerRef.current.contains(event.target as Node)) {
        setColPickerOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setColPickerOpen(false);
        colButtonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [colPickerOpen]);

  const { data: environmentsData } = useApiData<EnvironmentsResponse>(
    '/api/power-platform/environments',
    { dedupingInterval: 60000 }
  );

  const appsUrl = selectedEnvironment
    ? `/api/power-platform/apps?environmentId=${encodeURIComponent(selectedEnvironment)}`
    : null;
  const { data: appsData, error: fetchError, isLoading: loading } =
    useApiData<AppsResponse>(appsUrl, { dedupingInterval: 30000 });

  const environments = useMemo<ProcessedEnvironment[]>(
    () =>
      environmentsData?.value?.map((env: RawEnvironment): ProcessedEnvironment => ({
        id: env.name.split('/').pop() ?? '',
        fullName: env.name,
        name: env.properties?.displayName || 'Unknown environment',
        type: env.properties?.environmentSku || 'Unknown Type',
        instanceUrl: env.properties?.linkedEnvironmentMetadata?.instanceApiUrl
          || env.properties?.linkedEnvironmentMetadata?.instanceUrl
          || null,
      })) ?? [],
    [environmentsData]
  );

  useEffect(() => {
    if (!rawEnvId || environments.length === 0) return;
    const normalized = normalizeEnvId(rawEnvId);
    const match =
      environments.find(e => e.id === normalized) ||
      environments.find(e => e.id === rawEnvId) ||
      environments.find(e => e.fullName.endsWith(normalized));
    if (match && selectedEnvironment !== match.id) {
      setSelectedEnvironment(match.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawEnvId, environments]);

  const connectorsEnvId = useMemo(() => {
    const match = environments.find(e => e.id === selectedEnvironment);
    return match?.fullName || selectedEnvironment;
  }, [environments, selectedEnvironment]);

  const connectorsUrl = connectorsEnvId
    ? `/api/power-platform/connectors?environmentId=${encodeURIComponent(connectorsEnvId)}`
    : null;
  const { data: connectorsData } = useApiData<ConnectorsResponse>(connectorsUrl, {
    dedupingInterval: 300000,
    onError: () => {},
  });

  const connectorIconMap = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const c of connectorsData?.value ?? []) {
      const icon = c.properties?.iconUri ?? c.properties?.iconUrl;
      if (!icon) continue;
      // Index by name (e.g. 'shared_sql'), full id path, and last path segment
      if (c.name) map[c.name] = icon;
      if (c.id) {
        map[c.id] = icon;
        const seg = c.id.split('/').pop();
        if (seg && seg !== c.name) map[seg] = icon;
      }
    }
    return map;
  }, [connectorsData]);

  const connectorNameMap = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const c of connectorsData?.value ?? []) {
      const displayName = c.properties?.displayName?.trim();
      if (!displayName) continue;
      if (c.name) map[c.name] = displayName;
      if (c.id) {
        map[c.id] = displayName;
        const seg = c.id.split('/').pop();
        if (seg && seg !== c.name) map[seg] = displayName;
      }
    }
    return map;
  }, [connectorsData]);

  const connectorTierMap = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const c of connectorsData?.value ?? []) {
      const tier = c.properties?.tier;
      if (!tier) continue;
      const t = tier.toLowerCase();
      // Index by name, full id path, and last path segment (same keys as iconMap)
      if (c.name) map[c.name] = t;
      if (c.id) {
        map[c.id] = t;
        const seg = c.id.split('/').pop();
        if (seg && seg !== c.name) map[seg] = t;
      }
    }
    return map;
  }, [connectorsData]);

  const allApps = useMemo(() => appsData?.value ?? [], [appsData]);
  const typeStatus = appsData?.typeStatus;

  // Counts ignore the search box so each chip shows how many apps of that type the environment has.
  const kindCounts = useMemo(() => {
    const counts = emptyPowerAppKindCounts();
    for (const app of allApps) counts[kindOfApp(app)] += 1;
    return counts;
  }, [allApps]);
  const filterKinds = useMemo(() => powerAppKindFilterOrder(kindCounts), [kindCounts]);

  const filteredApps = useMemo(() => {
    let result = allApps;
    if (typeFilter !== 'all') {
      result = result.filter(app => kindOfApp(app) === typeFilter);
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter(app =>
        (app.properties.displayName || app.name || '').toLowerCase().includes(q) ||
        (app.name || app.id || '').toLowerCase().includes(q)
      );
    }
    return result;
  }, [allApps, typeFilter, search]);

  const sortedApps = useMemo(() => {
    return [...filteredApps].sort((a, b) => {
      const ap = a.properties;
      const bp = b.properties;
      let aVal: string | number = '';
      let bVal: string | number = '';
      if (sortBy === 'name') {
        aVal = (ap.displayName || a.name || '').toLowerCase();
        bVal = (bp.displayName || b.name || '').toLowerCase();
      } else if (sortBy === 'created') {
        const ad = ap.createdTime || ap.createdAt;
        const bd = bp.createdTime || bp.createdAt;
        aVal = ad ? new Date(ad).getTime() : 0;
        bVal = bd ? new Date(bd).getTime() : 0;
      } else if (sortBy === 'modified') {
        const am = ap.lastModifiedTime || ap.lastModifiedAt;
        const bm = bp.lastModifiedTime || bp.lastModifiedAt;
        aVal = am ? new Date(am).getTime() : 0;
        bVal = bm ? new Date(bm).getTime() : 0;
      }
      if (aVal < bVal) return sortDir === 'asc' ? -1 : 1;
      if (aVal > bVal) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
  }, [filteredApps, sortBy, sortDir]);

  const dataHasDescription = sortedApps.some(a => a.properties.description);
  const dataHasConnectors = sortedApps.some(a => {
    const cr = a.properties.connectionReferences;
    return cr && Object.keys(cr).length > 0;
  });
  const dataHasOwner = sortedApps.some(
    a => a.properties.owner || a.properties.createdBy
  );
  const dataHasSharedUsers = sortedApps.some(a => a.properties.sharedUsersCount != null);
  const dataHasSharedGroups = sortedApps.some(a => a.properties.sharedGroupsCount != null);
  const dataHasSharePoint = sortedApps.some(a => a.properties.embeddedApp?.siteUrl || a.properties.embeddedApp?.listUrl);
  const dataHasCreated = sortedApps.some(
    a => a.properties.createdTime || a.properties.createdAt
  );
  const dataHasModified = sortedApps.some(
    a => a.properties.lastModifiedTime || a.properties.lastModifiedAt
  );
  const dataHasLastModifiedBy = sortedApps.some(
    a => a.properties.lastModifiedByUser || a.properties.lastModifiedBy
  );

  // Visible = data exists AND user hasn't hidden it
  const show = (col: string, dataHas: boolean) => dataHas && !hiddenCols.has(col);
  const hasDescription = show('description', dataHasDescription);
  const hasConnectors = show('connectors', dataHasConnectors);
  const hasTier = show('tier', dataHasConnectors);
  const hasOwner = show('owner', dataHasOwner);
  const hasSharedUsers = show('sharedUsers', dataHasSharedUsers);
  const hasSharedGroups = show('sharedGroups', dataHasSharedGroups);
  const hasSharePoint = show('sharePoint', dataHasSharePoint);
  const hasCreated = show('created', dataHasCreated);
  const hasModified = show('modified', dataHasModified);
  const hasFreshness = show('freshness', dataHasModified);
  const hasLastModifiedBy = show('lastModifiedBy', dataHasLastModifiedBy);
  const hasType = !hiddenCols.has('type');
  const hasActions = !hiddenCols.has('actions');

  // Column picker options (only show options where data exists)
  const colOptions: { key: string; label: string; available: boolean }[] = [
    { key: 'description', label: 'Description', available: dataHasDescription },
    { key: 'type', label: 'Type', available: true },
    { key: 'tier', label: 'Tier', available: dataHasConnectors },
    { key: 'owner', label: 'Owner', available: dataHasOwner },
    { key: 'sharedUsers', label: 'Shared users', available: dataHasSharedUsers },
    { key: 'sharedGroups', label: 'Shared groups', available: dataHasSharedGroups },
    { key: 'connectors', label: 'Connectors', available: dataHasConnectors },
    { key: 'sharePoint', label: 'SharePoint Site/List', available: dataHasSharePoint },
    { key: 'created', label: 'Created', available: dataHasCreated },
    { key: 'modified', label: 'Modified', available: dataHasModified },
    { key: 'freshness', label: 'Freshness dot', available: dataHasModified },
    { key: 'lastModifiedBy', label: 'Modified by', available: dataHasLastModifiedBy },
    { key: 'actions', label: 'Actions', available: true },
  ];

  const toggleCol = (key: string) => setHiddenCols(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const handleSort = (col: string) => {
    if (sortBy === col) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortBy(col); setSortDir(col === 'created' || col === 'modified' ? 'desc' : 'asc'); }
  };

  const handleBlock = async (app: App, currentlyBlocked: boolean) => {
    const appId = String(app.name || app.id || '');
    const displayName = app.properties.displayName || app.name || appId;
    if (!appId || !selectedEnvironment) return;
    const verb = currentlyBlocked ? 'Unblock' : 'Block';
    if (!(await confirm({
      title: `${verb} "${displayName}"?`,
      description: currentlyBlocked ? 'Users will be able to run this app again.' : 'Users will not be able to run this app until it is unblocked.',
      destructive: !currentlyBlocked,
      confirmText: verb,
    }))) return;
    setBlockingAppId(appId);
    setBlockError(null);
    try {
      const csrf = getCsrfToken();
      const res = await fetch('/api/power-platform/apps/quarantine', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrf ? { 'x-csrf-token': csrf } : {}),
        },
        body: JSON.stringify({ appName: appId, environmentId: selectedEnvironment, block: !currentlyBlocked }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) { setBlockError(data?.error || `Failed to ${verb.toLowerCase()} app (${res.status})`); return; }
      setBlockedIds(prev => {
        const next = new Set(prev);
        if (!currentlyBlocked) next.add(appId); else next.delete(appId);
        return next;
      });
    } catch (e: unknown) {
      setBlockError(e instanceof Error ? e.message : `${verb} failed`);
    } finally {
      setBlockingAppId(null);
    }
  };

  const error = fetchError?.message ?? null;

  return (
    <div className="p-4 sm:p-6 flex flex-col min-h-0 h-full">
      <PageHeader
        eyebrow="Power Platform"
        title="Power Apps"
        description="Browse, share, and block canvas and model-driven apps in an environment."
        icon={PuzzlePieceIcon}
        accent="purple"
        actions={
          <div className="flex items-center gap-2">
            <label htmlFor="env-select" className="text-sm text-(--portal-standard-text)">Environment</label>
            <select
              id="env-select"
              value={selectedEnvironment}
              onChange={e => { setSelectedEnvironment(e.target.value); setBlockError(null); setSearch(''); }}
              className="portal-input"
            >
              <option value="">Select environment…</option>
              {environments.map(env => (
                <option key={env.id} value={env.id}>{env.name} ({env.type})</option>
              ))}
            </select>
          </div>
        }
      />

      {/* Toolbar */}
      {selectedEnvironment && (
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <input
            type="search"
            aria-label="Search apps by name or app ID"
            placeholder="Search by name or app ID…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="flex-1 min-w-[200px] px-3 py-1.5 text-sm border border-(--portal-standard-border) rounded-lg bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent"
          />
          <div role="group" aria-label="App type" className="flex flex-wrap gap-1.5 text-sm">
            {(['all', ...filterKinds] as TypeFilter[]).map(f => {
              const unavailable = f !== 'all' && isPowerAppKindUnavailable(typeStatus, f);
              const label = f === 'all' ? 'All' : POWER_APP_KIND_INFO[f].pluralLabel;
              const count = f === 'all' ? allApps.length : kindCounts[f];
              return (
                <button
                  key={f}
                  type="button"
                  aria-pressed={typeFilter === f}
                  onClick={() => setTypeFilter(f)}
                  className={`portal-btn portal-btn-sm ${typeFilter === f ? 'portal-btn-primary' : 'portal-btn-secondary'}`}
                >
                  {label}{' '}
                  <span className="tabular-nums">({unavailable ? 'Unavailable' : count.toLocaleString('en-US')})</span>
                </button>
              );
            })}
          </div>
          {!loading && !error && (
            <span role="status" className="text-sm text-(--portal-standard-muted) whitespace-nowrap">
              {sortedApps.length} app{sortedApps.length !== 1 ? 's' : ''}
            </span>
          )}
          {/* Column picker */}
          <div className="relative" ref={colPickerRef}>
            <ColumnsButton
              ref={colButtonRef}
              aria-expanded={colPickerOpen}
              onClick={() => setColPickerOpen(o => !o)}
              visibleCount={colOptions.filter(o => o.available && !hiddenCols.has(o.key)).length}
              totalCount={colOptions.filter(o => o.available).length}
            />
            {colPickerOpen && (
              <div
                role="group"
                aria-label="Visible columns"
                className="absolute right-0 top-full mt-1 z-30 w-48 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) shadow-lg py-1"
              >
                  <div className="px-3 py-1.5 text-xs font-semibold text-(--portal-standard-muted) uppercase tracking-wide border-b border-(--portal-standard-border) flex items-center justify-between">
                    <span>Columns</span>
                    {hiddenCols.size > 0 && (
                      <button onClick={() => setHiddenCols(new Set())} className="text-(--portal-standard-info-text) hover:underline normal-case font-normal">Reset</button>
                    )}
                  </div>
                  {colOptions.filter(o => o.available).map(opt => (
                    <label key={opt.key} className="flex items-center gap-2.5 px-3 py-1.5 hover:bg-(--portal-standard-border)/30 cursor-pointer text-sm text-(--portal-standard-text)">
                      <input
                        type="checkbox"
                        checked={!hiddenCols.has(opt.key)}
                        onChange={() => toggleCol(opt.key)}
                        className="w-3.5 h-3.5 rounded accent-blue-600"
                      />
                      {opt.label}
                    </label>
                  ))}
                </div>
            )}
          </div>
        </div>
      )}

      {loading && (
        <div className="flex justify-center items-center h-40" role="status" aria-live="polite">
          <span className="sr-only">Loading Power Apps…</span>
          <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-(--portal-standard-info-text)" aria-hidden="true" />
        </div>
      )}

      {error && (
        <div role="alert" className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text) text-(--portal-standard-danger-text) px-4 py-3 rounded mb-4">
          <p className="font-medium">Could not load Power Apps</p>
          <p className="text-sm mt-1 wrap-anywhere">{error}</p>
          <p className="text-sm mt-1">Select the environment again to retry, or open it in the Power Platform admin center.</p>
        </div>
      )}

      {!selectedEnvironment && !loading && (
        <div className="text-center py-12 text-(--portal-standard-muted)">
          <p className="text-lg">Select an environment to view its Power Apps.</p>
        </div>
      )}

      {blockError && (
        <div role="alert" className="mb-3 flex items-center justify-between text-sm text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3">
          <span>{blockError}</span>
          <button type="button" aria-label="Dismiss error" onClick={() => setBlockError(null)} className="ml-4 text-(--portal-standard-danger-text) hover:text-(--portal-standard-danger-text) font-bold"><span aria-hidden="true">&times;</span></button>
        </div>
      )}

      {selectedEnvironment && !loading && !error && (
        <PowerAppCoverageNotice typeStatus={typeStatus} className="mb-4" />
      )}

      {/* Table */}
      {selectedEnvironment && !loading && !error && (
        sortedApps.length === 0 ? (
          <div className="text-center py-10 text-(--portal-standard-muted)">
            {allApps.length === 0 ? 'No Power Apps found in this environment.' : 'No apps match your current filter. Clear the filters to see all apps.'}
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-auto rounded-lg border border-(--portal-standard-border)">
            <table className={`${styles.table} w-full text-sm`} aria-label="Power Apps">
              <thead className="sticky top-0 z-10 bg-(--portal-standard-surface) border-b-2 border-(--portal-standard-border)">
                <tr>
                  <th scope="col" className="px-3 py-3 w-10"><span className="sr-only">Open</span></th>
                  <SortHeader col="name" label="Name" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} />
                  {hasDescription && <th className="px-4 py-3 text-left font-semibold">Description</th>}
                  {hasType && <th className="px-4 py-3 text-center font-semibold">Type</th>}
                  {hasTier && <th className="px-4 py-3 text-left font-semibold">Tier</th>}
                  {hasOwner && <th className="px-4 py-3 text-left font-semibold">Owner</th>}
                  {hasSharedUsers && <th className="px-4 py-3 text-center font-semibold">Users</th>}
                  {hasSharedGroups && <th className="px-4 py-3 text-center font-semibold">Groups</th>}
                  {hasConnectors && <th className="px-4 py-3 text-left font-semibold">Connectors</th>}
                  {hasSharePoint && <th className="px-4 py-3 text-left font-semibold">SharePoint Site/List</th>}
                  {hasCreated && <SortHeader col="created" label="Created" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} />}
                  {hasModified && <SortHeader col="modified" label="Modified" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} />}
                  {hasFreshness && <th scope="col" className="px-2 py-3 w-8" title="Freshness: green < 3 mo, yellow 3–6 mo, red > 6 mo"><span className="sr-only">Freshness</span></th>}
                  {hasLastModifiedBy && <th className="px-4 py-3 text-left font-semibold">Modified by</th>}
                  {hasActions && <th className="px-4 py-3 text-center font-semibold">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {sortedApps.map((app, i) => {
                  const appId = String(app.name || app.id || i);
                  const props = app.properties;
                  const kind = kindOfApp(app);
                  const isCanvas = kind === 'canvas';
                  const isBlocked = blockedIds.has(appId);
                  const createdDate = props.createdTime || props.createdAt;
                  const modifiedDate = props.lastModifiedTime || props.lastModifiedAt;
                  const owner = props.owner;
                  const ownerName = owner?.displayName || owner?.id || props.createdBy || null;
                  const ownerEmail = owner?.email;
                  const connRefs = props.connectionReferences ?? {};
                  const connCount = Object.keys(connRefs).length;
                  const hasPremium = Object.entries(connRefs).some(([key, r]) => {
                    if (
                      String(r?.apiTier || '').toLowerCase() === 'premium' ||
                      String(r?.tier || '').toLowerCase() === 'premium' ||
                      String(r?.connectionType || '').toLowerCase() === 'premium'
                    ) return true;
                    // Fall back to the connectors catalog tier.
                    // Try direct key match first, then last path segment (for full-path keys).
                    const seg = key.split('/').pop() ?? key;
                    return connectorTierMap[key] === 'premium' || connectorTierMap[seg] === 'premium';
                  });
                  const isExpanded = expandedConnectors.has(appId);
                  const lastModifiedBy =
                    props.lastModifiedByUser?.displayName ||
                    props.lastModifiedByUser?.id ||
                    props.lastModifiedBy ||
                    null;
                  const bgUri = props.backgroundImageUri;
                  const appUrl = selectedEnvironment && appId
                    ? buildNativePortalLink('powerApps.appDetails', { environmentId: selectedEnvironment, appId }).href
                    : null;

                  return (
                    <tr
                      key={appId}
                      className="border-b border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30 transition-colors cursor-pointer"
                      onClick={() => setSelectedApp(app)}
                    >
                      {/* Launch */}
                      <td className="px-3 py-3 text-center">
                        {appUrl && (
                          <a
                            href={appUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center justify-center p-1.5 bg-green-600 hover:bg-green-700 text-white rounded transition-colors"
                            onClick={e => e.stopPropagation()}
                            title="Open in Power Apps"
                            aria-label={`Open ${props.displayName || appId} in Power Apps (opens in a new tab)`}
                          >
                            <PlayIcon className="w-3.5 h-3.5" aria-hidden="true" />
                          </a>
                        )}
                      </td>

                      {/* Name */}
                      <td className="px-4 py-3 min-w-32">
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setSelectedApp(app) }}
                          className="flex items-center gap-2 min-w-0 text-left"
                        >
                          {bgUri && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={bgUri}
                              alt=""
                              className="w-7 h-7 rounded object-cover shrink-0 border border-(--portal-standard-border)"
                              onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }}
                            />
                          )}
                          <span className="min-w-0 wrap-anywhere font-medium text-(--portal-standard-text)">
                            {props.displayName || app.name || '—'}
                          </span>
                        </button>
                      </td>

                      {/* Description */}
                      {hasDescription && (
                        <td className="px-4 py-3 text-xs text-(--portal-standard-muted) max-w-[280px] wrap-anywhere">
                          <div className="line-clamp-2">{props.description || '—'}</div>
                        </td>
                      )}

                      {/* Type */}
                      {hasType && (
                      <td className="px-4 py-3 text-center">
                        <PowerAppKindBadge kind={kind} label={app._kindLabel} detail={app._kindDetail} />
                      </td>
                      )}

                      {/* Tier */}
                      {hasTier && (
                        <td className="px-4 py-3">
                          {connCount > 0 ? (
                            hasPremium ? (
                              <span className="inline-flex items-center px-2 py-1 rounded-md text-xs font-medium bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)">⭐ Premium</span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-1 rounded-md text-xs font-medium bg-(--portal-standard-surface) text-(--portal-standard-text)">Standard</span>
                            )
                          ) : <span className="text-(--portal-standard-muted)">—</span>}
                        </td>
                      )}

                      {/* Owner */}
                      {hasOwner && (
                        <td className="px-4 py-3 min-w-24">
                          <div className="flex flex-col gap-1">
                            <span className="wrap-anywhere text-sm text-(--portal-standard-text)">{ownerName || '—'}</span>
                            {ownerEmail && (
                              <div className="flex gap-1.5">
                                <a
                                  href={`mailto:${ownerEmail}`}
                                  onClick={e => e.stopPropagation()}
                                  className="inline-flex items-center justify-center p-1 text-xs bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-info-text) border border-(--portal-standard-info-text)/30 rounded hover:bg-(--portal-standard-info-bg) transition-colors"
                                  title="Email owner"
                                  aria-label={`Email ${ownerName || 'owner'}`}
                                >
                                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
                                </a>
                                <a
                                  href={`https://teams.microsoft.com/l/chat/0/0?users=${ownerEmail}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={e => e.stopPropagation()}
                                  className="inline-flex items-center justify-center p-1 text-xs bg-white dark:bg-(--portal-standard-border)/60 text-portal-accent-purple-fg border border-portal-accent-purple-border rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                                  title="Chat in Teams"
                                  aria-label={`Chat with ${ownerName || 'owner'} in Teams (opens in a new tab)`}
                                >
                                  <ChatBubbleLeftRightIcon className="w-3 h-3" aria-hidden="true" />
                                </a>
                              </div>
                            )}
                          </div>
                        </td>
                      )}

                      {/* Shared Users */}
                      {hasSharedUsers && (
                        <td className="px-4 py-3 text-center text-(--portal-standard-text)">{props.sharedUsersCount ?? '—'}</td>
                      )}

                      {/* Shared Groups */}
                      {hasSharedGroups && (
                        <td className="px-4 py-3 text-center text-(--portal-standard-text)">{props.sharedGroupsCount ?? '—'}</td>
                      )}

                      {/* Connectors */}
                      {hasConnectors && (
                        <td className="px-4 py-3 min-w-36" onClick={e => e.stopPropagation()}>
                          {connCount === 0 ? <span className="text-(--portal-standard-muted)">—</span> : (
                            <div className="flex flex-wrap gap-1">
                              {(Object.entries(connRefs) as [string, ConnectionReference][])
                                .slice(0, isExpanded ? undefined : 3)
                                .map(([key, conn]) => {
                                  // Try direct key, then last path segment (full-path keys), then embedded iconUri
                                  const seg = key.split('/').pop() ?? key;
                                  const icon = connectorIconMap[key] || connectorIconMap[seg] || conn.iconUri;
                                  const name = connectorDisplayName(key, conn, connectorNameMap);
                                  return (
                                    <span
                                      key={key}
                                      className="inline-flex max-w-full items-start gap-1 px-2 py-0.5 bg-(--portal-standard-surface) rounded text-xs"
                                    >
                                      {icon ? (
                                        // eslint-disable-next-line @next/next/no-img-element
                                        <img src={icon} alt="" className="mt-px w-3.5 h-3.5 rounded shrink-0" onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                                      ) : (
                                        <PuzzlePieceIcon className="mt-px w-3.5 h-3.5 text-(--portal-standard-info-text) shrink-0" />
                                      )}
                                      <span className="min-w-0 wrap-anywhere text-(--portal-standard-text)">{name}</span>
                                    </span>
                                  );
                                })}
                              {connCount > 3 && !isExpanded && (
                                <button type="button" aria-expanded={false} className="text-xs text-(--portal-standard-info-text) hover:underline" onClick={() => setExpandedConnectors(prev => new Set(prev).add(appId))}>
                                  +{connCount - 3} more
                                </button>
                              )}
                              {isExpanded && connCount > 3 && (
                                <button type="button" aria-expanded={true} className="text-xs text-(--portal-standard-info-text) hover:underline" onClick={() => setExpandedConnectors(prev => { const n = new Set(prev); n.delete(appId); return n; })}>
                                  Show less
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      )}

                      {/* SharePoint Site/List — apps created via "Customize forms" on a SharePoint list */}
                      {hasSharePoint && (
                        <td className="px-4 py-3 text-xs" onClick={e => e.stopPropagation()}>
                          {props.embeddedApp?.siteUrl || props.embeddedApp?.listUrl ? (
                            <div className="flex flex-col gap-0.5 w-36 max-w-full">
                              {props.embeddedApp.siteUrl && (
                                <a
                                  href={props.embeddedApp.siteUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-(--portal-standard-info-text) hover:underline truncate"
                                  title={props.embeddedApp.siteUrl}
                                >
                                  {props.embeddedApp.siteUrl}
                                </a>
                              )}
                              {props.embeddedApp.listUrl && (
                                <a
                                  href={props.embeddedApp.listUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-(--portal-standard-muted) hover:underline truncate"
                                  title={props.embeddedApp.listUrl}
                                >
                                  List: {props.embeddedApp.listUrl.split('/').slice(-2, -1)[0] || props.embeddedApp.listUrl}
                                </a>
                              )}
                            </div>
                          ) : (
                            <span className="text-(--portal-standard-muted)">—</span>
                          )}
                        </td>
                      )}

                      {/* Created */}
                      {hasCreated && (
                        <td className="px-4 py-3 text-xs text-(--portal-standard-muted)">
                          {formatCalendarDate(createdDate, '—')}
                        </td>
                      )}

                      {/* Modified date */}
                      {hasModified && (
                        <td className="px-4 py-3 text-xs text-(--portal-standard-muted)">
                          {formatCalendarDate(modifiedDate, '—')}
                        </td>
                      )}

                      {/* Freshness dot */}
                      {hasFreshness && (
                        <td className="px-2 py-3 text-center">
                          {modifiedDate && (
                            <span
                              role="img"
                              aria-label={`Last modified ${formatCalendarDate(modifiedDate, 'unknown date')}`}
                              className={`inline-block w-3 h-3 rounded-full ${freshnessColor(modifiedDate)}`}
                              title={`Last modified ${formatCalendarDate(modifiedDate, 'unknown date')}`}
                            />
                          )}
                        </td>
                      )}

                      {/* Last Modified By */}
                      {hasLastModifiedBy && (
                        <td className="px-4 py-3 min-w-24 wrap-anywhere text-sm text-(--portal-standard-text)">{lastModifiedBy || '—'}</td>
                      )}

                      {/* Block action */}
                      {hasActions && (
                      <td className="px-4 py-3 text-center" onClick={e => e.stopPropagation()}>
                        {isCanvas && (
                          <div className="inline-flex flex-col items-stretch gap-1">
                          <button
                            type="button"
                            disabled={blockingAppId === appId}
                            onClick={() => handleBlock(app, isBlocked)}
                            className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${isBlocked ? 'border-(--portal-standard-success-text)/30 text-(--portal-standard-success-text) hover:bg-(--portal-standard-success-bg)' : 'border-(--portal-standard-warning-text)/30 text-(--portal-standard-warning-text) hover:bg-(--portal-standard-warning-bg)'}`}
                            title={isBlocked ? 'Unblock this app' : 'Block this app (quarantine)'}
                          >
                            <NoSymbolIcon className="w-3 h-3" />
                            {blockingAppId === appId ? (isBlocked ? 'Unblocking…' : 'Blocking…') : (isBlocked ? 'Unblock' : 'Block')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setSharingApp(app)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border border-(--portal-standard-info-text)/30 text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg)"
                            title="Share this app"
                          >
                            <ShareIcon className="w-3 h-3" />
                            Share
                          </button>
                          </div>
                        )}
                        {!isCanvas && (
                          <span className="text-(--portal-standard-muted)">
                            <span aria-hidden="true">—</span>
                            <span className="sr-only">Share and block are available for canvas apps only</span>
                          </span>
                        )}
                      </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      <AppDetailsModal
        app={selectedApp}
        isOpen={selectedApp !== null}
        onClose={() => setSelectedApp(null)}
        connectorIconMap={connectorIconMap}
        connectorNameMap={connectorNameMap}
        instanceUrl={environments.find(e => e.id === selectedEnvironment)?.instanceUrl ?? null}
      />

      <ShareAppModal
        isOpen={sharingApp !== null}
        onClose={() => setSharingApp(null)}
        environmentId={selectedEnvironment}
        appName={(sharingApp as any)?.name || (sharingApp as any)?.id || ''}
        appDisplayName={(sharingApp as any)?.properties?.displayName || (sharingApp as any)?.displayName}
      />

      <div className="mt-6">
        <Link href="/?area=Power+Platform" className="text-(--portal-standard-info-text) hover:underline text-sm">
          ← Back to Power Platform
        </Link>
      </div>
    </div>
  );
}

function PowerAppsLoading() {
  return (
    <div className="p-4 sm:p-6">
      <PageHeader
        eyebrow="Power Platform"
        title="Power Apps"
        description="Browse, share, and block canvas and model-driven apps in an environment."
        icon={PuzzlePieceIcon}
        accent="purple"
      />
      <div role="status" className="flex justify-center items-center h-40">
        <span className="sr-only">Loading Power Apps…</span>
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-(--portal-standard-info-text)" aria-hidden="true" />
      </div>
    </div>
  );
}

export default function PowerAppsPage() {
  return (
    <Suspense fallback={<PowerAppsLoading />}>
      <PowerAppsContent />
    </Suspense>
  );
}
