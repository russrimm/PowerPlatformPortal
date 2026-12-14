'use client';

import React from 'react';
import { ChatBubbleLeftRightIcon, PlayIcon, NoSymbolIcon } from '@heroicons/react/24/outline';
import { getCsrfCookieCandidates } from '@/lib/authCookies';
import { buildNativePortalLink } from '@/lib/nativePortalLinks';
import { connectorIconUriFromId } from '../utils/connectorBadges';
import { useConfirm } from '@/components/ui/use-confirm';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import DateTime from '@/app/components/DateTime';
import { recoverPortalSession } from '@/lib/clientAuthRecovery';
import { PowerAppCoverageNotice } from '@/components/power-platform/PowerAppCoverageNotice';
import { PowerAppKindBadge } from '@/components/power-platform/PowerAppKindBadge';
import { POWER_APP_KIND_INFO, taggedPowerAppKind, type PowerAppKind, type PowerAppTypeStatus } from '@/lib/power-platform/powerAppKinds';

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

function isCanvasApp(app: App): boolean {
  const tagged = taggedPowerAppKind(app);
  if (tagged) return tagged === 'canvas';
  const type = String(app.type || '').toLowerCase();
  const primaryFormFactor = String((app.tags as Record<string, unknown>)?.primaryFormFactor || '').toLowerCase();
  return !(
    type.includes('modeldriven') ||
    type.includes('model-driven') ||
    type.includes('dynamics') ||
    type === 'microsoft.dynamics/apps' ||
    primaryFormFactor === 'desktop' ||
    (app.appUris as Record<string, unknown> | undefined)?.documentUri?.toString()?.includes('dynamics.com')
  );
}

interface AppOwner {
  id?: string;
  displayName?: string;
  email?: string;
  userPrincipalName?: string;
}

interface ConnectionReference {
  id?: string;
  displayName?: string;
  iconUri?: string;
  apiTier?: string;
  tier?: string;
  sharedConnectionId?: string;
  runtimePolicyName?: string;
  isCustomApiConnection?: boolean;
  isOnPremiseConnection?: boolean;
  bypassConsent?: boolean;
  dataSources?: string[];
  dependencies?: string[];
  dependents?: string[];
  executionRestrictions?: Record<string, unknown>;
}

interface AppProperties {
  displayName?: string;
  description?: string;
  createdTime?: string;
  lastModifiedTime?: string;
  lastModifiedById?: string;
  owner?: AppOwner;
  backgroundColor?: string;
  backgroundImageUri?: string;
  iconUri?: string;
  appIcon?: string;
  isFeaturedApp?: boolean;
  isHeroApp?: boolean;
  sharedUsersCount?: number;
  sharedGroupsCount?: number;
  connectionReferences?: Record<string, ConnectionReference>;
}

interface App {
  id?: string;
  name?: string;
  type?: string;
  tags?: {
    primaryFormFactor?: string;
    [key: string]: unknown;
  };
  appUris?: {
    documentUri?: {
      value?: string;
    };
  };
  properties?: AppProperties;
  [key: string]: unknown;
}

function isModelDrivenApp(app: App): boolean {
  const tagged = taggedPowerAppKind(app);
  if (tagged) return tagged === 'model-driven';
  const type = String(app.type || '').toLowerCase();
  const primaryFormFactor = String(app.tags?.primaryFormFactor || '').toLowerCase();
  return (
    type.includes('modeldriven') ||
    type.includes('model-driven') ||
    type.includes('dynamics') ||
    type === 'microsoft.dynamics/apps' ||
    primaryFormFactor === 'desktop' ||
    Boolean(app.appUris?.documentUri?.value?.includes('dynamics.com'))
  );
}

/** Kind and labels for the Type column; rows without a server tag keep the legacy canvas/model-driven split. */
function appKindLabels(app: App): { kind: PowerAppKind; label: string; detail: string } {
  const kind = taggedPowerAppKind(app) ?? (isModelDrivenApp(app) ? 'model-driven' : 'canvas');
  const label = typeof app._kindLabel === 'string' && app._kindLabel ? app._kindLabel : POWER_APP_KIND_INFO[kind].label;
  const detail = typeof app._kindDetail === 'string' ? app._kindDetail : '';
  return { kind, label, detail };
}

function hasPremiumConnector(app: App): boolean {
  return Object.values(app.properties?.connectionReferences || {}).some(
    (ref) => ref?.apiTier?.toLowerCase() === 'premium' || ref?.tier?.toLowerCase() === 'premium',
  );
}

// Dot color is a cue only; the label is also exposed as text for assistive technology.
function staleness(app: App): { label: string; dotClass: string } | null {
  const modified = app.properties?.lastModifiedTime;
  if (!modified) return null;
  const monthsAgo = (Date.now() - new Date(modified).getTime()) / (1000 * 60 * 60 * 24 * 30);
  if (monthsAgo > 6) {
    return { label: 'Last modified more than 6 months ago', dotClass: 'bg-(--portal-standard-danger-text) border-(--portal-standard-danger-bg)' };
  }
  if (monthsAgo >= 3) {
    return { label: 'Last modified 3 to 6 months ago', dotClass: 'bg-(--portal-standard-warning-text) border-(--portal-standard-warning-bg)' };
  }
  return { label: 'Last modified less than 3 months ago', dotClass: 'bg-(--portal-standard-success-text) border-(--portal-standard-success-bg)' };
}

interface AppsModalProps {
  open: boolean;
  items: App[];
  title: string;
  loading: boolean;
  error: string | null;
  requiresAuth?: boolean;
  environmentId?: string | null;
  instanceUrl?: string | null;
  users?: Record<string, string>;
  typeStatus?: PowerAppTypeStatus[];
  searchTerm: string;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  selectedApp: App | null;
  connectorsModalItems?: unknown[];
  onClose: () => void;
  onSearchChange: (value: string) => void;
  onSortChange: (sortBy: string, sortDir: 'asc' | 'desc') => void;
  onAppSelect: (app: App | null) => void;
}

export default function AppsModal({
  open,
  items,
  title,
  loading,
  error,
  requiresAuth,
  environmentId,
  instanceUrl,
  users = {},
  typeStatus,
  searchTerm,
  sortBy,
  sortDir,
  selectedApp,
  onClose,
  onSearchChange,
  onSortChange,
  onAppSelect,
}: AppsModalProps) {
  const [expandedConnectors, setExpandedConnectors] = React.useState<Set<string>>(new Set());
  const [deletingAppId, setDeletingAppId] = React.useState<string | null>(null);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const [deletedIds, setDeletedIds] = React.useState<Set<string>>(new Set());
  const [blockingAppId, setBlockingAppId] = React.useState<string | null>(null);
  const [blockedIds, setBlockedIds] = React.useState<Set<string>>(new Set());
  const [blockError, setBlockError] = React.useState<string | null>(null);
  const confirm = useConfirm();

  const handleDelete = async (app: App) => {
    const appId = String(app.name || app.id || '')
    const displayName = app.properties?.displayName || app.name || appId
    if (!appId || !instanceUrl) return
    if (!(await confirm({ title: `Permanently delete "${displayName}"?`, description: 'This cannot be undone.', destructive: true, confirmText: 'Delete' }))) return
    setDeletingAppId(appId)
    setDeleteError(null)
    try {
      const res = await fetch('/api/power-platform/dataverse/model-driven-apps/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl, appId, appName: displayName }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setDeleteError(data?.error || `Failed to delete app (${res.status})`)
        return
      }
      setDeletedIds(prev => new Set(prev).add(appId))
    } catch (e: any) {
      setDeleteError(e?.message || 'Delete failed')
    } finally {
      setDeletingAppId(null)
    }
  }

  const handleBlock = async (app: App, currentlyBlocked: boolean) => {
    const appId = String(app.name || app.id || '')
    const displayName = app.properties?.displayName || app.name || appId
    if (!appId || !environmentId) return
    const action = currentlyBlocked ? 'unblock' : 'block'
    if (!(await confirm({
      title: `${currentlyBlocked ? 'Unblock' : 'Block'} "${displayName}"?`,
      description: currentlyBlocked ? 'Users will be able to run this app again.' : 'Users will not be able to run this app until it is unblocked.',
      destructive: !currentlyBlocked,
      confirmText: currentlyBlocked ? 'Unblock' : 'Block',
    }))) return
    setBlockingAppId(appId)
    setBlockError(null)
    try {
      const csrf = getCsrfToken()
      const res = await fetch('/api/power-platform/apps/quarantine', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrf ? { 'x-csrf-token': csrf } : {}),
        },
        body: JSON.stringify({ appName: appId, environmentId, block: !currentlyBlocked }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setBlockError(data?.error || `Failed to ${action} app (${res.status})`)
        return
      }
      setBlockedIds(prev => {
        const next = new Set(prev)
        if (!currentlyBlocked) {
          next.add(appId)
        } else {
          next.delete(appId)
        }
        return next
      })
    } catch (e: any) {
      setBlockError(e?.message || `${action} failed`)
    } finally {
      setBlockingAppId(null)
    }
  }

  if (!open) return null;

  // Determine which columns have data — hide columns that would be empty for every row
  const visibleItems = items.filter(app => !deletedIds.has(String(app.name || app.id || '')))
  const canDelete = Boolean(instanceUrl)
  const canBlock = Boolean(environmentId)
  const hasActions = canDelete || canBlock
  const hasDescription = visibleItems.some(app => app.properties?.description)
  const hasConnectors = visibleItems.some(app => app.properties?.connectionReferences && Object.keys(app.properties.connectionReferences).length > 0)
  const hasOwner = visibleItems.some(app => app.properties?.owner)
  const hasSharedUsers = visibleItems.some(app => app.properties?.sharedUsersCount !== undefined)
  const hasSharedGroups = visibleItems.some(app => app.properties?.sharedGroupsCount !== undefined)
  const hasCreated = visibleItems.some(app => app.properties?.createdTime)
  const hasModified = visibleItems.some(app => app.properties?.lastModifiedTime)
  const hasLastModifiedBy = visibleItems.some(app => app.properties?.lastModifiedById)

  // Filter apps by search term
  const filteredApps = visibleItems.filter(app => {
    if (!searchTerm) return true;
    const searchLower = searchTerm.toLowerCase();
    const appName = (app.properties?.displayName || app.name || '').toLowerCase();
    const appId = (app.name || app.id || '').toLowerCase();
    return appName.includes(searchLower) || appId.includes(searchLower);
  });

  // Sort apps based on current sort settings
  const sortedApps = [...filteredApps].sort((a, b) => {
    let aVal: string | number;
    let bVal: string | number;

    switch (sortBy) {
      case 'name':
        aVal = (a.properties?.displayName || a.name || '').toLowerCase();
        bVal = (b.properties?.displayName || b.name || '').toLowerCase();
        break;
      case 'created':
        aVal = a.properties?.createdTime ? new Date(a.properties.createdTime).getTime() : 0;
        bVal = b.properties?.createdTime ? new Date(b.properties.createdTime).getTime() : 0;
        break;
      case 'modified':
        aVal = a.properties?.lastModifiedTime ? new Date(a.properties.lastModifiedTime).getTime() : 0;
        bVal = b.properties?.lastModifiedTime ? new Date(b.properties.lastModifiedTime).getTime() : 0;
        break;
      default:
        return 0;
    }

    if (aVal < bVal) return sortDir === 'asc' ? -1 : 1;
    if (aVal > bVal) return sortDir === 'asc' ? 1 : -1;
    return 0;
  });

  // Parent owns search and sort state (and the sorting itself), so DataTable runs controlled.
  const appIdOf = (app: App, index: number) => String(app.name || app.id || index);
  const columns: DataTableColumn<App>[] = [
    {
      key: 'launch',
      header: 'Launch app',
      headerVisuallyHidden: true,
      exportable: false,
      width: '80px',
      className: 'text-center',
      cell: (app, i) => {
        const appId = appIdOf(app, i);
        const appUrl = environmentId && appId
          ? buildNativePortalLink('powerApps.appDetails', { environmentId, appId }).href
          : null;
        return appUrl ? (
          <a
            href={appUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center p-1.5 bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) text-white rounded transition-colors"
            title="Launch app in Power Apps"
            aria-label={`Launch ${app.properties?.displayName || app.name || 'app'} in Power Apps`}
          >
            <PlayIcon className="w-4 h-4" />
          </a>
        ) : null;
      },
    },
    {
      key: 'name',
      header: 'Display Name',
      sortable: true,
      rowHeader: true,
      width: '280px',
      exportValue: (app) => app.properties?.displayName || app.name || '',
      cell: (app) => (
        <button
          type="button"
          onClick={() => onAppSelect(app)}
          className="flex items-start gap-2 text-left"
        >
          <div className="w-8 h-8 flex-shrink-0">
            {app.properties?.backgroundImageUri && (
              <img
                src={app.properties.backgroundImageUri}
                alt=""
                className="w-8 h-8 rounded object-cover bg-(--portal-standard-surface) border border-(--portal-standard-border)"
                onError={(e) => {
                  (e.target as HTMLImageElement).style.display = 'none';
                }}
              />
            )}
          </div>
          <span className="font-medium text-(--portal-standard-text) wrap-anywhere">{app.properties?.displayName || app.name || '-'}</span>
        </button>
      ),
    },
  ];
  if (hasDescription) {
    columns.push({
      key: 'description',
      header: 'Description',
      width: '320px',
      className: 'text-sm text-(--portal-standard-muted)',
      exportValue: (app) => app.properties?.description ?? '',
      cell: (app) => <div className="line-clamp-2" title={app.properties?.description || ''}>{app.properties?.description || '-'}</div>,
    });
  }
  columns.push({
    key: 'type',
    header: 'Type',
    width: '150px',
    className: 'text-sm text-center',
    exportValue: (app) => {
      const { label, detail } = appKindLabels(app);
      return detail ? `${label} (${detail})` : label;
    },
    cell: (app) => {
      const { kind, label, detail } = appKindLabels(app);
      return <PowerAppKindBadge kind={kind} label={label} detail={detail} />;
    },
  });
  if (hasConnectors) {
    columns.push({
      key: 'tier',
      header: 'Tier',
      width: '100px',
      className: 'text-sm',
      exportValue: (app) => (hasPremiumConnector(app) ? 'Premium' : 'Standard'),
      cell: (app) => hasPremiumConnector(app)
        ? <span className="inline-flex items-center px-2 py-1 rounded-md bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text) text-xs font-medium">⭐ Premium</span>
        : <span className="inline-flex items-center px-2 py-1 rounded-md bg-(--portal-standard-surface) text-(--portal-standard-text) text-xs font-medium">Standard</span>,
    });
  }
  if (hasOwner) {
    columns.push({
      key: 'owner',
      header: 'Owner',
      width: '180px',
      className: 'text-sm text-(--portal-standard-text)',
      exportValue: (app) => {
        const ownerProp = app.properties?.owner;
        if (!ownerProp) return '';
        if (typeof ownerProp === 'string') return users[ownerProp] || ownerProp;
        return (ownerProp.id && users[ownerProp.id]) || ownerProp.id || '';
      },
      cell: (app) => {
        const ownerProp = app.properties?.owner;
        if (!ownerProp) return '-';

        let displayName = '-';
        let email = '';

        if (typeof ownerProp === 'string') {
          displayName = users[ownerProp] || ownerProp;
        } else {
          const ownerId = ownerProp.id;
          displayName = ownerId && users[ownerId] ? users[ownerId] : (ownerId || '-');
          email = ownerProp.email || ownerProp.userPrincipalName || '';
        }

        return (
          <div className="flex flex-col gap-2">
            <div className="wrap-anywhere">{displayName}</div>
            {email && (
              <div className="flex flex-wrap gap-1.5">
                <a
                  href={`mailto:${email}`}
                  className="inline-flex items-center justify-center p-1.5 text-xs font-medium bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-info-text) border border-(--portal-standard-info-text)/30 rounded hover:bg-(--portal-standard-info-bg) transition-colors"
                  title="Send Email"
                  aria-label={`Send email to ${displayName}`}
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  </svg>
                </a>
                <a
                  href={`https://teams.microsoft.com/l/chat/0/0?users=${email}`}
                  className="inline-flex items-center justify-center p-1.5 text-xs font-medium bg-white dark:bg-(--portal-standard-border)/60 text-portal-accent-purple-fg border border-portal-accent-purple-border rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Chat in Teams"
                  aria-label={`Chat with ${displayName} in Teams (opens in a new tab)`}
                >
                  <ChatBubbleLeftRightIcon className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              </div>
            )}
          </div>
        );
      },
    });
  }
  if (hasSharedUsers) {
    columns.push({
      key: 'sharedUsers',
      header: 'Shared Users',
      width: '90px',
      numeric: true,
      className: 'text-sm text-(--portal-standard-text)',
      exportValue: (app) => app.properties?.sharedUsersCount ?? '',
      cell: (app) => (app.properties?.sharedUsersCount !== undefined ? app.properties.sharedUsersCount : '-'),
    });
  }
  if (hasSharedGroups) {
    columns.push({
      key: 'sharedGroups',
      header: 'Shared Groups',
      width: '100px',
      numeric: true,
      className: 'text-sm text-(--portal-standard-text)',
      exportValue: (app) => app.properties?.sharedGroupsCount ?? '',
      cell: (app) => (app.properties?.sharedGroupsCount !== undefined ? app.properties.sharedGroupsCount : '-'),
    });
  }
  if (hasConnectors) {
    columns.push({
      key: 'connectors',
      header: 'Connectors',
      width: '220px',
      exportValue: (app) => Object.values(app.properties?.connectionReferences ?? {}).map((conn) => conn.displayName || conn.id || '').filter(Boolean).join('; '),
      cell: (app, i) => {
        const appId = appIdOf(app, i);
        const connectionReferences = app.properties?.connectionReferences;
        if (!connectionReferences || Object.keys(connectionReferences).length === 0) {
          return <span className="text-(--portal-standard-muted) text-sm">-</span>;
        }
        return (
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(connectionReferences)
              .slice(0, expandedConnectors.has(appId) ? undefined : 3)
              .map(([key, conn]: [string, any]) => {
                const iconUri = connectorIconUriFromId(conn.id || conn.connectorId || conn.api?.name || key, conn.iconUri || conn.iconUrl)
                return (
                  <div
                    key={key}
                    className="inline-flex items-center gap-1.5 px-2 py-1 bg-(--portal-standard-surface) rounded text-xs"
                    title={`${conn.displayName || conn.id || key}${conn.apiTier || conn.tier ? ` (${conn.apiTier || conn.tier})` : ''}`}
                  >
                    {iconUri && (
                      <img
                        src={iconUri}
                        alt=""
                        className="w-4 h-4 flex-shrink-0 rounded object-contain bg-white/80 dark:bg-(--portal-standard-panel)/40"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.display = 'none';
                        }}
                      />
                    )}
                    <span className="text-(--portal-standard-text) wrap-anywhere">
                      {conn.displayName || conn.id || key}
                    </span>
                    {(conn.apiTier || conn.tier) && (
                      <span className={`px-1.5 py-0.5 text-[10px] font-medium rounded ${
                        (conn.apiTier || conn.tier)?.toLowerCase() === 'premium'
                          ? 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
                          : 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
                      }`}>
                        {conn.apiTier || conn.tier}
                      </span>
                    )}
                  </div>
                )
              })}
            {Object.keys(connectionReferences).length > 3 && !expandedConnectors.has(appId) && (
              <button
                type="button"
                onClick={() => setExpandedConnectors(prev => new Set(prev).add(appId))}
                className="inline-flex items-center px-2 py-1 text-xs text-(--portal-standard-info-text) hover:underline cursor-pointer"
              >
                +{Object.keys(connectionReferences).length - 3} more
              </button>
            )}
            {expandedConnectors.has(appId) && Object.keys(connectionReferences).length > 3 && (
              <button
                type="button"
                onClick={() => setExpandedConnectors(prev => {
                  const next = new Set(prev);
                  next.delete(appId);
                  return next;
                })}
                className="inline-flex items-center px-2 py-1 text-xs text-(--portal-standard-info-text) hover:underline cursor-pointer"
              >
                Show less
              </button>
            )}
          </div>
        );
      },
    });
  }
  if (hasCreated) {
    columns.push({
      key: 'created',
      header: 'Created',
      sortable: true,
      width: '160px',
      className: 'text-sm text-(--portal-standard-muted) whitespace-nowrap',
      exportValue: (app) => app.properties?.createdTime ?? '',
      cell: (app) => <DateTime value={app.properties?.createdTime} fallback="-" />,
    });
  }
  if (hasModified) {
    columns.push(
      {
        key: 'modified',
        header: 'Modified',
        sortable: true,
        width: '160px',
        className: 'text-sm text-(--portal-standard-muted) whitespace-nowrap',
        exportValue: (app) => app.properties?.lastModifiedTime ?? '',
        cell: (app) => <DateTime value={app.properties?.lastModifiedTime} fallback="-" />,
      },
      {
        key: 'status',
        header: 'Status',
        width: '80px',
        className: 'text-center',
        exportValue: (app) => staleness(app)?.label ?? '',
        cell: (app) => {
          const info = staleness(app);
          if (!info) return <span className="text-(--portal-standard-muted)">-</span>;
          return (
            <span className="inline-flex items-center justify-center" title={info.label}>
              <span aria-hidden="true" className={`inline-block w-4 h-4 rounded-full border-2 ${info.dotClass}`}></span>
              <span className="sr-only">{info.label}</span>
            </span>
          );
        },
      },
    );
  }
  if (hasLastModifiedBy) {
    columns.push({
      key: 'lastModifiedBy',
      header: 'Last Modified By',
      width: '180px',
      className: 'text-sm text-(--portal-standard-text) wrap-anywhere',
      exportValue: (app) => (app.properties?.lastModifiedById ? (users[app.properties.lastModifiedById] || app.properties.lastModifiedById) : ''),
      cell: (app) => (app.properties?.lastModifiedById
        ? (users[app.properties.lastModifiedById] || app.properties.lastModifiedById)
        : '-'),
    });
  }
  if (hasActions) {
    columns.push({
      key: 'actions',
      header: 'Actions',
      exportable: false,
      width: '140px',
      className: 'text-center',
      cell: (app, i) => {
        const appId = appIdOf(app, i);
        const isBlocked = blockedIds.has(appId);
        const isProcessing = blockingAppId === appId;
        return (
          <div className="flex flex-col gap-1.5 items-center">
            {canDelete && (
              <button
                type="button"
                onClick={() => handleDelete(app)}
                disabled={deletingAppId === appId}
                className="inline-flex items-center px-2 py-1 text-xs font-medium rounded border border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {deletingAppId === appId ? 'Deleting…' : 'Delete'}
                <span className="sr-only"> {app.properties?.displayName || app.name || 'app'}</span>
              </button>
            )}
            {canBlock && isCanvasApp(app) && (
              <button
                type="button"
                onClick={() => handleBlock(app, isBlocked)}
                disabled={isProcessing}
                className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                  isBlocked
                    ? 'border-(--portal-standard-success-text)/30 text-(--portal-standard-success-text) hover:bg-(--portal-standard-success-bg)'
                    : 'border-(--portal-standard-warning-text)/30 text-(--portal-standard-warning-text) hover:bg-(--portal-standard-warning-bg)'
                }`}
                title={isBlocked ? 'Unblock this app (remove quarantine)' : 'Block this app (quarantine — users cannot run it)'}
              >
                <NoSymbolIcon className="w-3 h-3" aria-hidden="true" />
                {isProcessing ? (isBlocked ? 'Unblocking…' : 'Blocking…') : (isBlocked ? 'Unblock' : 'Block')}
                <span className="sr-only"> {app.properties?.displayName || app.name || 'app'}</span>
              </button>
            )}
          </div>
        );
      },
    });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="w-[calc(100vw-0.5rem)] sm:w-[calc(100vw-1rem)] h-[96vh] flex flex-col rounded-lg bg-(--portal-standard-panel) shadow-xl"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-(--portal-standard-border)">
          <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
            {title}
          </DialogTitle>
          <button
            type="button"
            className="px-2 py-1 text-sm rounded border"
            onClick={onClose}
            aria-label="Close"
          >
            Close
          </button>
        </div>
        <div className="p-4 flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center gap-3">
              <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-(--portal-standard-info-text)"></div>
              <span className="text-(--portal-standard-muted)">Loading Power Apps...</span>
            </div>
          ) : error ? (
            <div className="text-sm text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3">
              <div className="font-medium mb-1">Error loading Power Apps</div>
              <div className="mb-1">{error}</div>
              {requiresAuth ? (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={recoverPortalSession}
                    className="inline-block px-4 py-2 bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) text-white rounded text-sm font-medium"
                  >
                    Sign in to Microsoft
                  </button>
                  <div className="text-xs opacity-80 mt-2">You need to sign in with your Microsoft account to access Power Apps.</div>
                </div>
              ) : (
                <div className="text-xs opacity-80">Tip: Ensure you have permission to view Power Apps in this environment.</div>
              )}
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col gap-3">
              <PowerAppCoverageNotice typeStatus={typeStatus} />
              <div className="text-sm text-(--portal-standard-muted)">No Power Apps found in this environment.</div>
            </div>
          ) : (
            <div className="flex flex-col h-full">
              <PowerAppCoverageNotice typeStatus={typeStatus} className="mb-3 flex-shrink-0" />
              {deleteError && (
                <div role="alert" className="mb-3 flex-shrink-0 text-sm text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3 flex items-center justify-between">
                  <span>{deleteError}</span>
                  <button type="button" aria-label="Dismiss error" onClick={() => setDeleteError(null)} className="ml-4 text-(--portal-standard-danger-text) hover:text-(--portal-standard-danger-text) font-bold">&times;</button>
                </div>
              )}
              {blockError && (
                <div role="alert" className="mb-3 flex-shrink-0 text-sm text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3 flex items-center justify-between">
                  <span>{blockError}</span>
                  <button type="button" aria-label="Dismiss error" onClick={() => setBlockError(null)} className="ml-4 text-(--portal-standard-danger-text) hover:text-(--portal-standard-danger-text) font-bold">&times;</button>
                </div>
              )}
              <DataTable<App>
                caption="Power Apps"
                columns={columns}
                rows={sortedApps}
                loadedCount={visibleItems.length}
                getRowKey={(app, i) => String(app.name || app.id || i)}
                search={{
                  value: searchTerm,
                  onChange: onSearchChange,
                  label: 'Search apps',
                  labelVisuallyHidden: true,
                  placeholder: 'Search by display name or app ID...',
                }}
                sort={{ key: sortBy, direction: sortDir }}
                onSortChange={(next) => onSortChange(next.key, next.direction)}
                exportFileName="power-apps"
                emptyMessage="No apps match your search."
                onRowClick={(app) => onAppSelect(app)}
              />
            </div>
          )}
        </div>
      
      {/* App Details Panel */}
      {selectedApp && (
        <Dialog open={selectedApp !== null} onOpenChange={(next) => { if (!next) onAppSelect(null) }}>
          <DialogContent
            unstyled
            showClose={false}
            aria-describedby={undefined}
            className="w-[calc(100vw-0.5rem)] sm:w-[calc(100vw-1rem)] h-[96vh] flex flex-col rounded-lg bg-(--portal-standard-panel) shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-(--portal-standard-border)">
              <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
                {selectedApp.properties?.displayName || selectedApp.name || 'App Details'}
              </DialogTitle>
              <button
                type="button"
                className="px-3 py-1 text-sm rounded border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30"
                onClick={() => onAppSelect(null)}
                aria-label="Close"
              >
                Close
              </button>
            </div>
            <div className="p-6 overflow-y-auto flex-1">
              {(() => {
                // Helper function to render any value
                const renderValue = (value: any, depth = 0): React.JSX.Element => {
                  if (value === null || value === undefined) {
                    return <span className="text-(--portal-standard-muted) italic">null</span>;
                  }
                  
                  if (typeof value === 'boolean') {
                    return <span className={value ? 'text-(--portal-standard-success-text)' : 'text-(--portal-standard-danger-text)'}>{String(value)}</span>;
                  }
                  
                  if (typeof value === 'string') {
                    // Check if it's a URL
                    if (value.startsWith('http://') || value.startsWith('https://')) {
                      return (
                        <a href={value} target="_blank" rel="noopener noreferrer" className="text-(--portal-standard-info-text) hover:underline break-all">
                          {value}
                        </a>
                      );
                    }
                    // Check if it's a date string
                    if (value.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)) {
                      return <span className="text-(--portal-standard-text)"><DateTime value={value} /></span>;
                    }
                    return <span className="text-(--portal-standard-text) break-words">{value}</span>;
                  }
                  
                  if (typeof value === 'number') {
                    return <span className="text-portal-accent-purple-fg">{value}</span>;
                  }
                  
                  if (Array.isArray(value)) {
                    if (value.length === 0) {
                      return <span className="text-(--portal-standard-muted) italic">[]</span>;
                    }
                    return (
                      <div className="space-y-1">
                        {value.map((item, idx) => (
                          <div key={idx} className="pl-4 border-l-2 border-(--portal-standard-border)">
                            <span className="text-(--portal-standard-muted) text-xs mr-2">[{idx}]</span>
                            {renderValue(item, depth + 1)}
                          </div>
                        ))}
                      </div>
                    );
                  }
                  
                  if (typeof value === 'object') {
                    const entries = Object.entries(value);
                    if (entries.length === 0) {
                      return <span className="text-(--portal-standard-muted) italic">{'{}'}</span>;
                    }
                    
                    if (depth > 2) {
                      return <span className="text-(--portal-standard-muted) italic">{`{${entries.length} properties}`}</span>;
                    }
                    
                    return (
                      <div className="space-y-2 pl-4 border-l-2 border-(--portal-standard-border)">
                        {entries.map(([key, val]) => (
                          <div key={key}>
                            <span className="font-mono text-xs text-(--portal-standard-muted)">{key}:</span>
                            <div className="ml-4">{renderValue(val, depth + 1)}</div>
                          </div>
                        ))}
                      </div>
                    );
                  }
                  
                  return <span className="text-(--portal-standard-muted)">{String(value)}</span>;
                };
                
                return (
                  <div className="space-y-6">
                    {/* App ID Section */}
                    <div className="bg-(--portal-standard-info-bg) rounded-lg p-4 border border-(--portal-standard-info-text)/30">
                      <div className="text-xs font-medium text-(--portal-standard-muted) mb-1">App ID</div>
                      <div className="font-mono text-sm text-(--portal-standard-text) break-all">
                        {selectedApp.name || selectedApp.id || 'N/A'}
                      </div>
                    </div>
                    
                    {/* All Properties Section */}
                    <div>
                      <h5 className="text-lg font-semibold text-(--portal-standard-text) mb-4">All Properties</h5>
                      <div className="space-y-4">
                        {Object.entries(selectedApp).map(([key, value]) => (
                          <div key={key} className="bg-(--portal-standard-surface) rounded-lg p-4 border border-(--portal-standard-border)">
                            <div className="flex items-start justify-between mb-2">
                              <h6 className="font-mono text-sm font-semibold text-(--portal-standard-text)">{key}</h6>
                              <span className="text-xs text-(--portal-standard-muted) px-2 py-1 bg-(--portal-standard-border)/50 rounded">
                                {typeof value === 'object' && value !== null ? (Array.isArray(value) ? 'array' : 'object') : typeof value}
                              </span>
                            </div>
                            <div className="text-sm">
                              {renderValue(value)}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    
                    {/* Raw JSON Section (Collapsible) */}
                    <details className="bg-(--portal-standard-surface) rounded-lg border border-(--portal-standard-border)">
                      <summary className="cursor-pointer p-4 font-semibold text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30">
                        View Raw JSON
                      </summary>
                      <div className="p-4 border-t border-(--portal-standard-border)">
                        <pre className="text-xs font-mono text-(--portal-standard-text) overflow-x-auto bg-(--portal-standard-panel) p-4 rounded border border-(--portal-standard-border)">
                          {JSON.stringify(selectedApp, null, 2)}
                        </pre>
                      </div>
                    </details>
                  </div>
                );
              })()}
            </div>
          </DialogContent>
        </Dialog>
      )}
      </DialogContent>
    </Dialog>
  );
}
