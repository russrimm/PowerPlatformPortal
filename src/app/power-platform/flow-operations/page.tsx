'use client';

import { useApiData } from '@/lib/apiClient';
import PageHeader from '@/app/components/PageHeader';
import { csvSafeCell } from '@/lib/exportUtils';
import { useState, useMemo, useEffect, useRef } from 'react';
import { useSession } from 'next-auth/react';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import {
  MagnifyingGlassIcon,
  ArrowDownTrayIcon,
  BoltIcon,
  CubeIcon,
  TagIcon,
  ArrowPathIcon,
  BoltSlashIcon,
  CloudIcon,
  ComputerDesktopIcon,
  CircleStackIcon,
  DocumentTextIcon,
  KeyIcon,
  GlobeAltIcon,
  ServerIcon,
  WrenchScrewdriverIcon,
  ShieldCheckIcon,
  ChartBarIcon,
  CheckCircleIcon,
  CpuChipIcon,
  ArrowsRightLeftIcon,
  ListBulletIcon,
  BookOpenIcon,
  QuestionMarkCircleIcon,
  ChevronDownIcon,
} from '@heroicons/react/24/outline';

// ─── Types ────────────────────────────────────────────────────────────────────

interface Environment {
  name?: string;
  id?: string;
  properties?: {
    displayName?: string;
    [key: string]: unknown;
  };
}

interface EnvironmentsResponse {
  value?: Environment[];
}

interface OperationProperty {
  displayName?: string;
  description?: string;
  publisher?: string;
  tier?: string;           // Standard | Premium | Custom
  category?: string;
  environmentName?: string;
  iconUri?: string;
  iconBrandColor?: string;  // Hex brand color e.g. "#0078D4"
  capabilities?: string[];
  connectionParameters?: Record<string, unknown>;
  externalDocs?: { url?: string };             // Link to Microsoft Learn docs
  generalInformation?: {
    iconUrl?: string;
    displayName?: string;
    releaseTag?: string;    // "Preview", "GA", etc.
    byPublisher?: string;
  };
  apiDefinitions?: {
    originalSwaggerUrl?: string;
    modifiedSwaggerUrl?: string;
  };
  metadata?: { source?: string; brandColor?: string };
  [key: string]: unknown;
}

interface Operation {
  name?: string;
  id?: string;
  type?: string;
  properties?: OperationProperty;
}

interface FlowOperationsResponse {
  value?: Operation[];
  nextLink?: string;
  '@odata.nextLink'?: string;
  error?: string;
  requiresAuth?: boolean;
}

// The catalog is requested as a single page; a full page means more connectors may exist.
const CATALOG_PAGE_SIZE = 250;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function tierBadge(tier?: string) {
  const label = tier ?? 'Standard';
  const colorMap: Record<string, string> = {
    premium:
      'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
    custom:
      'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
    standard:
      'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)',
  };
  const cls = colorMap[label.toLowerCase()] ?? 'bg-(--portal-standard-surface) text-(--portal-standard-muted)';
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>
      {label}
    </span>
  );
}

function normalize(op: Operation) {
  const p = op.properties ?? ({} as OperationProperty);
  const rawName = op.name ?? op.id ?? '';
  const connectorSlug = rawName.split('/').pop() ?? '';

  // Microsoft Learn connector URL: strip "shared_" prefix to get the slug
  const learnSlug = connectorSlug.replace(/^shared_/i, '');
  const learnUrl = learnSlug ? `https://learn.microsoft.com/en-us/connectors/${learnSlug}/` : '';

  // externalDocs.url from the API is the canonical Learn URL when present
  const docsUrl = p.externalDocs?.url || learnUrl;
  const makeUrl = connectorSlug ? `https://make.powerautomate.com/connectors/${connectorSlug}` : '';
  // Display-name hyperlink always points to Learn (public docs)
  const connectorUrl = docsUrl;

  // Brand color: prefer metadata.brandColor, then iconBrandColor
  const brandColor = (p.metadata?.brandColor ?? p.iconBrandColor ?? '').trim();

  // Release tag e.g. "Preview"
  const releaseTag = p.generalInformation?.releaseTag ?? '';

  // Swagger URL for devs
  const swaggerUrl = p.apiDefinitions?.modifiedSwaggerUrl ?? p.apiDefinitions?.originalSwaggerUrl ?? '';

  // Capabilities as array for badge rendering
  const capabilitiesArr = p.capabilities ?? [];

  return {
    id: op.id ?? op.name ?? '—',
    name: rawName || '—',
    displayName: (p.displayName ?? rawName) || '—',
    description: p.description ?? '',
    publisher: p.publisher ?? '',
    tier: p.tier ?? 'Standard',
    category: p.category ?? '',
    capabilities: capabilitiesArr.join(', '),
    capabilitiesArr,
    iconUri: p.iconUri ?? '',
    brandColor,
    connectorUrl,
    docsUrl,
    makeUrl,
    swaggerUrl,
    releaseTag,
  };
}

// ─── Capability icon map ─────────────────────────────────────────────────────

type CapInfo = { icon?: React.ElementType; text?: string; color: string; label: string };

const CAP_MAP: Record<string, CapInfo> = {
  // Trigger / action support
  actions:         { icon: BoltIcon,             color: 'text-(--portal-standard-info-text)',   label: 'Supports actions — can perform operations in a flow' },
  triggers:        { icon: BoltSlashIcon,         color: 'text-portal-accent-purple-fg', label: 'Supports triggers — can start a flow when an event occurs' },

  // Runtime targets
  'cloud flows':   { icon: CloudIcon,             color: 'text-(--portal-standard-info-text)',    label: 'Works with cloud flows (Power Automate online)' },
  cloudflows:      { icon: CloudIcon,             color: 'text-(--portal-standard-info-text)',    label: 'Works with cloud flows (Power Automate online)' },
  'desktop flows': { icon: ComputerDesktopIcon,   color: 'text-portal-accent-indigo-fg', label: 'Works with desktop flows (Power Automate Desktop / RPA)' },
  desktopflows:    { icon: ComputerDesktopIcon,   color: 'text-portal-accent-indigo-fg', label: 'Works with desktop flows (Power Automate Desktop / RPA)' },

  // Data & storage
  tabular:         { icon: CircleStackIcon,       color: 'text-(--portal-standard-success-text)',  label: 'Tabular connector — exposes structured table/row data' },
  blob:            { icon: DocumentTextIcon,      color: 'text-(--portal-standard-warning-text)', label: 'Blob/file connector — works with binary or file content' },

  // Auth & security
  oauth:           { icon: KeyIcon,              color: 'text-(--portal-standard-warning-text)', label: 'Uses OAuth 2.0 for authentication' },

  // Connectivity
  shared:          { icon: GlobeAltIcon,          color: 'text-portal-accent-teal-fg',   label: 'Shared connector — available across multiple environments' },
  cloud:           { icon: CloudIcon,             color: 'text-(--portal-standard-info-text)',    label: 'Cloud connector — hosted and executed in the cloud' },

  // Gateway
  gateway:         { icon: ServerIcon,            color: 'text-(--portal-standard-muted)',   label: 'Requires an on-premises data gateway' },
  'vnet gateway':  { text: 'VNET',                color: 'text-portal-accent-violet-fg', label: 'Requires a Virtual Network (VNet) gateway for private connectivity' },
  vnetgateway:     { text: 'VNET',                color: 'text-portal-accent-violet-fg', label: 'Requires a Virtual Network (VNet) gateway for private connectivity' },
  vnet:            { text: 'VNET',                color: 'text-portal-accent-violet-fg', label: 'Requires a Virtual Network (VNet) gateway for private connectivity' },
  testconnection:  { icon: WrenchScrewdriverIcon, color: 'text-pink-500',   label: 'Supports connection test validation' },
  paginatable:     { icon: ListBulletIcon,        color: 'text-(--portal-standard-info-text)',   label: 'Supports pagination for large result sets' },

  // Certification
  premium:         { icon: ShieldCheckIcon,       color: 'text-(--portal-standard-warning-text)', label: 'Premium connector — requires a premium Power Automate license' },
  custom:          { icon: CubeIcon,              color: 'text-portal-accent-purple-fg', label: 'Custom connector — built by a user or organization' },

  // AI / automation
  skill:           { icon: CpuChipIcon,           color: 'text-(--portal-standard-danger-text)',   label: 'Copilot skill — can be used as an action in Microsoft Copilot' },

  // Reporting
  analytics:       { icon: ChartBarIcon,          color: 'text-portal-accent-cyan-fg',   label: 'Provides analytics or reporting capabilities' },

  // Misc
  webdriver:       { icon: ArrowsRightLeftIcon,   color: 'text-fuchsia-500',label: 'Supports WebDriver-based UI automation' },
  documentation:   { icon: BookOpenIcon,          color: 'text-(--portal-standard-muted)',   label: 'Has additional documentation available' },
  certified:       { icon: CheckCircleIcon,       color: 'text-(--portal-standard-success-text)',label: 'Microsoft-certified connector' },
};

function capIcon(cap: string) {
  const key = cap.toLowerCase().replace(/\s+/g, ' ').trim();
  const info = CAP_MAP[key] ?? CAP_MAP[key.replace(/\s/g, '')] ?? null;
  if (info) {
    if (info.text) {
      return (
        <span key={cap} title={`${cap} — ${info.label}`} className={`cursor-help inline-flex items-center rounded px-1 py-0.5 text-xs font-bold border border-current ${info.color}`}>
          {info.text}
        </span>
      );
    }
    const Icon = info.icon!;
    return (
      <span key={cap} title={`${cap} — ${info.label}`} className="cursor-help">
        <Icon className={`h-5 w-5 ${info.color}`} />
      </span>
    );
  }
  // Fallback: question mark icon with raw name as tooltip
  return (
    <span key={cap} title={cap} className="cursor-help">
      <QuestionMarkCircleIcon className="h-5 w-5 text-(--portal-standard-muted)" />
    </span>
  );
}

// ─── Column definitions ──────────────────────────────────────────────────────

type FlowOperationRow = ReturnType<typeof normalize>;

// The internal connector name is hidden by default.
const DEFAULT_VISIBLE_COLUMNS = ['publisher', 'displayName', 'capabilities', 'tier'] as const;

const columns: DataTableColumn<FlowOperationRow>[] = [
  {
    key: 'connector',
    header: 'Connector',
    cell: (op) => (
      <div className="max-w-[14rem] truncate font-mono text-xs" title={op.description || undefined}>
        {op.name}
      </div>
    ),
    exportValue: (op) => op.name,
    sortable: true,
    sortValue: (op) => op.name,
  },
  {
    key: 'publisher',
    header: 'Publisher',
    cell: (op) => (
      <div className="max-w-[12rem] truncate text-xs" title={op.description || undefined}>
        {op.publisher || '—'}
      </div>
    ),
    exportValue: (op) => op.publisher,
    sortable: true,
    sortValue: (op) => op.publisher,
  },
  {
    key: 'displayName',
    header: 'Display name',
    cell: (op) => (
      <div className="flex max-w-sm items-center gap-2">
        {op.iconUri ? (
          <span
            className="inline-flex items-center justify-center h-6 w-6 rounded flex-shrink-0"
            style={op.brandColor ? { backgroundColor: op.brandColor } : { backgroundColor: '#e5e7eb' }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={op.iconUri} alt="" className="h-4 w-4" />
          </span>
        ) : op.brandColor ? (
          <span
            className="inline-flex h-6 w-6 rounded flex-shrink-0"
            style={{ backgroundColor: op.brandColor }}
          />
        ) : null}
        <div className="min-w-0">
          {op.connectorUrl ? (
            <a
              href={op.connectorUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="line-clamp-1 text-(--portal-standard-info-text) hover:underline block"
              title={op.description || `Open ${op.displayName}`}
            >
              {op.displayName}
            </a>
          ) : (
            <span className="line-clamp-1" title={op.description || undefined}>{op.displayName}</span>
          )}
          {op.releaseTag && (
            <span className="inline-block mt-0.5 text-xs text-(--portal-standard-warning-text) font-medium">
              {op.releaseTag}
            </span>
          )}
        </div>
      </div>
    ),
    exportValue: (op) => op.displayName,
    sortable: true,
    sortValue: (op) => op.displayName,
    rowHeader: true,
  },
  {
    key: 'capabilities',
    header: 'Capabilities',
    cell: (op) => (
      <div className="flex flex-wrap gap-1.5 items-center">
        {op.capabilitiesArr.length > 0
          ? op.capabilitiesArr.map((cap) => capIcon(cap))
          : <span className="text-(--portal-standard-muted) text-xs">—</span>}
      </div>
    ),
    exportValue: (op) => op.capabilities,
  },
  {
    key: 'tier',
    header: 'Tier',
    cell: (op) => <span className="whitespace-nowrap">{tierBadge(op.tier)}</span>,
    exportValue: (op) => op.tier,
    sortable: true,
    sortValue: (op) => op.tier,
  },
];

// ─── Component ───────────────────────────────────────────────────────────────

export default function FlowOperationsPage() {
  const { status } = useSession();
  const [search, setSearch] = useState('');
  const [visFilter, setVisFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedEnvId, setSelectedEnvId] = useState('');
  const [envOpen, setEnvOpen] = useState(false);
  const [envSearch, setEnvSearch] = useState('');
  const envPickerRef = useRef<HTMLDivElement>(null);
  const envButtonRef = useRef<HTMLButtonElement>(null);
  const envSearchRef = useRef<HTMLInputElement>(null);

  // Close the environment dropdown on outside click or Escape
  useEffect(() => {
    if (!envOpen) return;

    function closePicker(returnFocus: boolean) {
      setEnvOpen(false);
      setEnvSearch('');
      if (returnFocus) envButtonRef.current?.focus();
    }
    function handlePointerDown(e: MouseEvent) {
      if (envPickerRef.current && !envPickerRef.current.contains(e.target as Node)) {
        closePicker(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') closePicker(true);
    }
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [envOpen]);

  // Move focus into the dropdown's search field when it opens
  useEffect(() => {
    if (envOpen) envSearchRef.current?.focus();
  }, [envOpen]);

  const isAuthenticated = status === 'authenticated';

  // Load environments (same pattern as flows page)
  const { data: envsData, isLoading: envsLoading } = useApiData<EnvironmentsResponse>(
    isAuthenticated ? '/api/power-platform/environments' : null,
    { revalidateOnFocus: false, dedupingInterval: 60000 }
  );
  const environments = useMemo(() => envsData?.value ?? [], [envsData]);

  // Default to the first environment until the user picks one
  const firstEnvId = environments[0]?.name ?? environments[0]?.id ?? '';
  const activeEnvId = selectedEnvId || firstEnvId;

  const selectedEnvLabel =
    environments.find((e) => (e.name ?? e.id ?? '') === activeEnvId)?.properties?.displayName ||
    activeEnvId ||
    'Select environment…';

  const filteredEnvironments = useMemo(() => {
    const q = envSearch.trim().toLowerCase();
    if (!q) return environments;
    return environments.filter((env) => {
      const label = env.properties?.displayName ?? env.name ?? env.id ?? '';
      return label.toLowerCase().includes(q);
    });
  }, [environments, envSearch]);

  function selectEnvironment(envId: string) {
    setSelectedEnvId(envId);
    setEnvOpen(false);
    setEnvSearch('');
    envButtonRef.current?.focus();
  }

  const shouldFetch = isAuthenticated && !!activeEnvId;
  const { data, error, isLoading, isValidating, mutate } = useApiData<FlowOperationsResponse>(
    shouldFetch
      ? `/api/power-platform/flow-operations?environmentId=${encodeURIComponent(activeEnvId)}&top=${CATALOG_PAGE_SIZE}`
      : null,
    { revalidateOnFocus: false }
  );

  const raw = useMemo(() => data?.value ?? [], [data]);
  const operations = useMemo(() => raw.map(normalize), [raw]);
  const catalogTruncated = Boolean(data?.nextLink || data?.['@odata.nextLink']) || raw.length >= CATALOG_PAGE_SIZE;

  // Unique values for filters
  const tierOptions = useMemo(
    () => ['all', ...Array.from(new Set(operations.map((o) => o.tier).filter(Boolean)))],
    [operations]
  );
  const publisherOptions = useMemo(
    () => ['all', ...Array.from(new Set(operations.map((o) => o.publisher).filter(Boolean))).sort()],
    [operations]
  );

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return operations.filter((o) => {
      const matchSearch =
        !q ||
        o.displayName.toLowerCase().includes(q) ||
        o.name.toLowerCase().includes(q) ||
        o.publisher.toLowerCase().includes(q) ||
        o.description.toLowerCase().includes(q);
      const matchTier = visFilter === 'all' || o.tier.toLowerCase() === visFilter.toLowerCase();
      const matchPub = statusFilter === 'all' || o.publisher === statusFilter;
      return matchSearch && matchTier && matchPub;
    }).sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [operations, search, visFilter, statusFilter]);

  // Stats
  const totalOps = operations.length;
  const premiumCount = operations.filter((o) => o.tier?.toLowerCase() === 'premium').length;
  const customCount = operations.filter((o) => o.tier?.toLowerCase() === 'custom').length;
  const publishers = new Set(operations.map((o) => o.publisher).filter(Boolean)).size;

  // CSV export
  function exportCsv() {
    const header = ['Name', 'Display Name', 'Publisher', 'Tier', 'Description', 'Capabilities'];
    const rows = filtered.map((o) => [
      o.name,
      o.displayName,
      o.publisher,
      o.tier,
      o.description.replace(/\n/g, ' '),
      o.capabilities,
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map(csvSafeCell).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `flow-operations-${activeEnvId}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {/* Header */}
      <PageHeader
        title="Flow connectors catalog"
        description="Connectors (APIs) available in this environment via api.flow.microsoft.com … /apis"
        icon={BoltIcon}
        accent="blue"
        onRefresh={() => mutate()}
        refreshing={isLoading || isValidating}
        className="!mb-0"
        actions={
          <button
            type="button"
            onClick={exportCsv}
            disabled={filtered.length === 0}
            className="portal-btn portal-btn-primary"
          >
            <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
            Export CSV
          </button>
        }
      />

      {/* Environment selector – anchored dropdown */}
      <div className="flex flex-col items-center gap-1 py-2">
        <p className="text-xs font-semibold uppercase tracking-widest text-(--portal-standard-muted) flex items-center gap-1.5" id="env-picker-label">
          <BoltIcon className="h-3.5 w-3.5 text-(--portal-standard-info-text)" />
          Environment
        </p>
        {envsLoading ? (
          <div className="flex items-center gap-2 text-(--portal-standard-muted)">
            <ArrowPathIcon className="h-4 w-4 animate-spin" />
            <span className="text-sm">Loading environments…</span>
          </div>
        ) : (
          <div ref={envPickerRef} className="relative">
            <button
              ref={envButtonRef}
              type="button"
              onClick={() => setEnvOpen((open) => !open)}
              aria-haspopup="dialog"
              aria-expanded={envOpen}
              aria-labelledby="env-picker-label env-picker-value"
              className="group flex items-center gap-3 px-5 py-2.5 rounded-2xl border-2 border-(--portal-standard-info-text)/50 bg-gradient-to-br from-blue-50/80 to-portal-accent-indigo-bg/80 dark:from-blue-950/40 text-(--portal-standard-text) dark:text-white hover:border-(--portal-standard-info-text) hover:shadow-lg hover:shadow-blue-500/20 transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
            >
              <span className="h-7 w-7 rounded-lg bg-gradient-to-br from-blue-500 to-portal-accent-indigo-solid-hover flex items-center justify-center flex-shrink-0 shadow-sm">
                <BoltIcon className="h-4 w-4 text-white" />
              </span>
              <span id="env-picker-value" className="text-base font-semibold truncate max-w-xs">
                {selectedEnvLabel}
              </span>
              <ChevronDownIcon
                className={`h-4 w-4 text-(--portal-standard-muted) group-hover:text-(--portal-standard-info-text) transition-transform duration-200 flex-shrink-0 ${envOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {envOpen && (
              <div className="absolute left-1/2 top-full z-30 mt-2 w-[min(24rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl bg-(--portal-standard-panel) shadow-xl ring-1 ring-black/10 dark:ring-white/10 overflow-hidden">
                {/* Search input */}
                <div className="p-3">
                  <label htmlFor="env-picker-search" className="sr-only">
                    Search environments
                  </label>
                  <div className="relative">
                    <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-(--portal-standard-muted) pointer-events-none" />
                    <input
                      id="env-picker-search"
                      ref={envSearchRef}
                      type="text"
                      value={envSearch}
                      onChange={(e) => setEnvSearch(e.target.value)}
                      placeholder="Search environments…"
                      className="w-full pl-9 pr-3 py-2 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) text-sm text-(--portal-standard-text) dark:text-white placeholder:text-(--portal-standard-muted) focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) focus:border-transparent transition"
                    />
                  </div>
                </div>

                {/* Environment list */}
                <ul className="max-h-72 overflow-y-auto pb-2 border-t border-(--portal-standard-border)">
                  {filteredEnvironments.map((env) => {
                    const envId = env.name ?? env.id ?? '';
                    const label = env.properties?.displayName ?? envId;
                    const isSelected = envId === activeEnvId;
                    return (
                      <li key={envId}>
                        <button
                          type="button"
                          aria-current={isSelected ? 'true' : undefined}
                          className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--portal-standard-focus) ${
                            isSelected
                              ? 'bg-(--portal-standard-info-bg)'
                              : 'hover:bg-(--portal-standard-border)/30'
                          }`}
                          onClick={() => selectEnvironment(envId)}
                        >
                          <span className={`h-8 w-8 flex-shrink-0 rounded-lg flex items-center justify-center ${
                            isSelected ? 'bg-(--portal-standard-info-text)/20' : 'bg-(--portal-standard-surface)'
                          }`}>
                            <BoltIcon className={`h-4 w-4 ${ isSelected ? 'text-(--portal-standard-info-text)' : 'text-(--portal-standard-muted)'}`} />
                          </span>
                          <div className="flex-1 min-w-0">
                            <div className={`text-sm font-semibold truncate ${isSelected ? 'text-(--portal-standard-info-text)' : 'text-(--portal-standard-text)'}`}>
                              {label}
                            </div>
                            <div className="text-xs text-(--portal-standard-muted) font-mono truncate">{envId.split('/').pop()}</div>
                          </div>
                          {isSelected && (
                            <CheckCircleIcon className="h-5 w-5 text-(--portal-standard-info-text) flex-shrink-0" />
                          )}
                        </button>
                      </li>
                    );
                  })}
                  {filteredEnvironments.length === 0 && (
                    <li className="px-4 py-6 text-center text-sm text-(--portal-standard-muted)">
                      No environments match &ldquo;{envSearch}&rdquo;
                    </li>
                  )}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Stats cards */}
      {!isLoading && !error && totalOps > 0 && (
        <div className="relative z-0 grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { label: 'Total connectors', value: totalOps, icon: BoltIcon, color: 'text-(--portal-standard-info-text)' },
            { label: 'Premium connectors', value: premiumCount, icon: TagIcon, color: 'text-(--portal-standard-warning-text)' },
            { label: 'Custom Connectors', value: customCount, icon: CubeIcon, color: 'text-portal-accent-purple-fg' },
            { label: 'Publishers', value: publishers, icon: CubeIcon, color: 'text-(--portal-standard-success-text)' },
          ].map(({ label, value, icon: Icon, color }) => (
            <div key={label} className="portal-card p-4">
              <div className="flex items-center gap-2">
                <Icon className={`h-5 w-5 ${color}`} />
                <span className="text-sm text-(--portal-standard-muted)">{label}</span>
              </div>
              <p className="mt-1 text-2xl font-bold text-(--portal-standard-text) dark:text-white">{value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Error */}
      {error && (
        <div role="alert" className="portal-card p-4 border border-(--portal-standard-danger-text)/40">
          <p className="text-sm font-medium text-(--portal-standard-danger-text)">
            {(error as { status?: number }).status === 401
              ? 'Power Automate token not available — sign out and sign back in to re-consent.'
              : error.message || 'Failed to load connectors.'}
          </p>
          <button type="button" onClick={() => void mutate()} className="portal-btn portal-btn-secondary portal-btn-sm mt-3">
            Try again
          </button>
        </div>
      )}

      {/* Loading */}
      {isLoading && (
        <div role="status" className="portal-card p-8 flex items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-(--portal-standard-muted)">
            <ArrowPathIcon aria-hidden="true" className="h-8 w-8 animate-spin motion-reduce:animate-none" />
            <span className="text-sm">Loading connector operations…</span>
          </div>
        </div>
      )}

      {/* Table + inline filter bar */}
      {!isLoading && !error && operations.length > 0 && (
        <DataTable<FlowOperationRow>
          caption="Flow operations connectors"
          columns={columns}
          rows={filtered}
          loadedCount={totalOps}
          getRowKey={(op, idx) => op.id + idx}
          state={filtered.length === 0 ? 'empty' : 'ready'}
          emptyMessage="No operations match the current filters."
          defaultSort={{ key: 'displayName', direction: 'asc' }}
          toolbar={
            <>
              <div className="flex flex-col gap-1">
                <label htmlFor="flow-operations-tier" className="text-sm font-medium">Tier</label>
                <select
                  id="flow-operations-tier"
                  value={visFilter}
                  onChange={(e) => setVisFilter(e.target.value)}
                  className="portal-input min-h-10"
                >
                  {tierOptions.map((v) => (
                    <option key={v} value={v}>{v === 'all' ? 'All tiers' : v}</option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="flow-operations-publisher" className="text-sm font-medium">Publisher</label>
                <select
                  id="flow-operations-publisher"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="portal-input min-h-10"
                >
                  {publisherOptions.map((v) => (
                    <option key={v} value={v}>{v === 'all' ? 'All publishers' : v}</option>
                  ))}
                </select>
              </div>
              {(search || visFilter !== 'all' || statusFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => { setSearch(''); setVisFilter('all'); setStatusFilter('all'); }}
                  className="portal-btn portal-btn-ghost portal-btn-sm"
                >
                  Clear filters
                </button>
              )}
            </>
          }
          search={{
            label: 'Search flow operations',
            placeholder: 'Name, publisher, description…',
            value: search,
            onChange: setSearch,
          }}
          columnPicker={{
            storageKey: 'portal360.power-platform.flow-operations.columns',
            initiallyVisible: DEFAULT_VISIBLE_COLUMNS,
          }}
          truncation={{
            complete: !catalogTruncated,
            shownCount: operations.length,
            noun: 'connectors',
            action: 'The catalog can contain more, so counts and filters reflect only this subset.',
          }}
          scrollRegion={{ label: 'Flow operations connectors table', maxHeight: '70vh' }}
        />
      )}

      {/* Empty state */}
      {!isLoading && !error && operations.length === 0 && data !== undefined && (
        <div className="portal-card p-8 text-center text-sm text-(--portal-standard-muted)">
          No connectors were returned for environment <strong>{activeEnvId}</strong>.
        </div>
      )}
    </div>
  );
}
