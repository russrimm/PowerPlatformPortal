'use client';

import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import DateTime from '@/app/components/DateTime';
import CreateCloudFlowModal from '../../flows/components/CreateCloudFlowModal';
import { ConnectorBadgeStrip, connectorCatalogToMap, flowToConnectorBadges } from '../utils/connectorBadges';
import FlowTriggerBadge from '../../flows/components/FlowTriggerBadge';
import { summarizeFlowTriggers } from '../../flows/flowTriggerSummary';

interface Flow {
  workflowId?: string;
  id?: string;
  name?: string;
  statusCode?: string;
  stateCode?: string;
  createdOn?: string;
  modifiedOn?: string;
  [key: string]: unknown;
}

interface FlowsModalProps {
  open: boolean;
  items: Flow[];
  title: string;
  loading: boolean;
  error: string | null;
  errorDetails?: string | null;
  requiresAuth?: boolean;
  isDisabledEnvironment?: boolean;
  helpText?: string | null;
  environmentId?: string | null;
  connectors?: unknown[];
  users?: Record<string, unknown>;
  isLegacy?: boolean;
  isDesktop?: boolean;
  onRefresh?: () => void;
  searchTerm: string;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  onClose: () => void;
  onSearchChange: (value: string) => void;
  onSortChange: (sortBy: string, sortDir: 'asc' | 'desc') => void;
  onFlowClick: (flow: Flow) => void;
}

type ConnectorCatalog = ReturnType<typeof connectorCatalogToMap>;

function flowState(flow: Flow) {
  return flow.statusCode || flow.stateCode || '';
}

function buildFlowColumns(
  connectorCatalog: ConnectorCatalog,
  hasConnectors: boolean,
  onFlowClick: (flow: Flow) => void,
): DataTableColumn<Flow>[] {
  const columns: DataTableColumn<Flow>[] = [
    {
      key: 'name',
      header: 'Display Name',
      sortable: true,
      rowHeader: true,
      exportValue: (flow) => flow.name ?? '',
      cell: (flow) => (
        <button
          type="button"
          onClick={() => onFlowClick(flow)}
          className="text-left text-portal-accent-cyan-fg hover:underline wrap-anywhere"
        >
          {flow.name || '-'}
        </button>
      ),
    },
    {
      key: 'state',
      header: 'State',
      sortable: true,
      exportValue: flowState,
      cell: (flow) => (
        <span className={`inline-block px-2 py-0.5 text-xs font-medium rounded-full ${
          flow.stateCode === 'Published' || flow.statusCode === 'Published' ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)' :
          flow.stateCode === 'Draft' || flow.statusCode === 'Draft' ? 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)' :
          flow.stateCode === 'Suspended' || flow.statusCode === 'Suspended' ? 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)' :
          'bg-(--portal-standard-surface) text-(--portal-standard-text)'
        }`}>
          {flowState(flow) || '-'}
        </span>
      ),
    },
    {
      key: 'trigger',
      header: 'Trigger',
      exportable: false,
      cell: (flow) => <FlowTriggerBadge summaries={summarizeFlowTriggers(flow, connectorCatalog)} />,
    },
  ];
  if (hasConnectors) {
    columns.push({
      key: 'connectors',
      header: 'Connectors',
      exportable: false,
      cell: (flow) => {
        const flowConnectors = flowToConnectorBadges(flow, connectorCatalog);
        return flowConnectors.length > 0 ? (
          <ConnectorBadgeStrip connectors={flowConnectors} maxVisible={8} compact />
        ) : (
          <span className="text-xs text-(--portal-standard-muted)">-</span>
        );
      },
    });
  }
  columns.push(
    {
      key: 'created',
      header: 'Created',
      sortable: true,
      exportValue: (flow) => flow.createdOn ?? '',
      className: 'whitespace-nowrap text-xs',
      cell: (flow) => <DateTime value={flow.createdOn} fallback="-" />,
    },
    {
      key: 'modified',
      header: 'Modified',
      sortable: true,
      exportValue: (flow) => flow.modifiedOn ?? '',
      className: 'whitespace-nowrap text-xs',
      cell: (flow) => <DateTime value={flow.modifiedOn} fallback="-" />,
    },
  );
  return columns;
}

export default function FlowsModal({
  open,
  items,
  title,
  loading,
  error,
  errorDetails,
  requiresAuth,
  isDisabledEnvironment,
  helpText,
  environmentId,
  connectors,
  isLegacy,
  isDesktop,
  onRefresh,
  searchTerm,
  sortBy,
  sortDir,
  onClose,
  onSearchChange,
  onSortChange,
  onFlowClick,
}: FlowsModalProps) {
  const [showCreateCloudFlow, setShowCreateCloudFlow] = useState(false);
  // Auto sign out when authentication is required
  // Must be called before any conditional returns (Rules of Hooks)
  useEffect(() => {
    if (open && requiresAuth) {
      console.log('[FlowsModal] Authentication required, automatically signing out...')
      window.location.href = '/api/auth/signout?callbackUrl=' + encodeURIComponent(window.location.pathname)
    }
  }, [open, requiresAuth])

  // Must be called before the conditional return below (Rules of Hooks)
  const connectorCatalog = React.useMemo(() => connectorCatalogToMap(connectors), [connectors]);
  const hasConnectors = React.useMemo(
    () => items.some((flow) => flowToConnectorBadges(flow, connectorCatalog).length > 0),
    [items, connectorCatalog],
  );
  const columns = React.useMemo(
    () => buildFlowColumns(connectorCatalog, hasConnectors, onFlowClick),
    [connectorCatalog, hasConnectors, onFlowClick],
  );

  // Don't render if modal is not open
  if (!open) return null

  // Filter flows by search term
  const filteredFlows = items.filter(flow => {
    if (!searchTerm) return true;
    const searchLower = searchTerm.toLowerCase();
    const flowName = (flow.name || '').toLowerCase();
    const flowId = (flow.workflowId || flow.id || '').toLowerCase();
    return flowName.includes(searchLower) || flowId.includes(searchLower);
  });

  // Sort flows based on current sort settings
  const sortedFlows = [...filteredFlows].sort((a, b) => {
    let aVal: string | number;
    let bVal: string | number;

    switch (sortBy) {
      case 'name':
        aVal = (a.name || '').toLowerCase();
        bVal = (b.name || '').toLowerCase();
        break;
      case 'state':
        aVal = (a.statusCode || a.stateCode || '').toLowerCase();
        bVal = (b.statusCode || b.stateCode || '').toLowerCase();
        break;
      case 'created':
        aVal = a.createdOn ? new Date(a.createdOn).getTime() : 0;
        bVal = b.createdOn ? new Date(b.createdOn).getTime() : 0;
        break;
      case 'modified':
        aVal = a.modifiedOn ? new Date(a.modifiedOn).getTime() : 0;
        bVal = b.modifiedOn ? new Date(b.modifiedOn).getTime() : 0;
        break;
      default:
        return 0;
    }

    if (aVal < bVal) return sortDir === 'asc' ? -1 : 1;
    if (aVal > bVal) return sortDir === 'asc' ? 1 : -1;
    return 0;
  });

  const modalContent = (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        size="full" unstyled
        showClose={false}
        aria-describedby={undefined}
        className="rounded-lg bg-(--portal-standard-panel) shadow-xl flex flex-col"
      >
        <div className="flex-shrink-0 border-b border-(--portal-standard-border)">
          <div className="flex items-center justify-between px-4 py-3">
            <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
              {title}
            </DialogTitle>
            <div className="flex items-center gap-2">
              {!isLegacy && !isDesktop && environmentId && (
                <button
                  type="button"
                  className="px-3 py-1.5 text-sm font-semibold rounded bg-(--portal-standard-action) text-white hover:bg-(--portal-standard-action-hover)"
                  onClick={() => setShowCreateCloudFlow(true)}
                >
                  Create Cloud Flow
                </button>
              )}
              <button
                type="button"
                className="px-2 py-1 text-sm rounded border"
                onClick={onClose}
                aria-label="Close"
              >
                Close
              </button>
            </div>
          </div>
        </div>
        <div className="p-4 flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center gap-3">
              <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-(--portal-standard-info-text)"></div>
              <span className="text-(--portal-standard-muted)">Loading flows...</span>
            </div>
          ) : error ? (
            <div className="text-sm text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3">
              <div className="font-medium mb-1">Error loading flows</div>
              <div className="mb-1">{error}</div>
              {errorDetails && (
                <div className="text-xs opacity-80 mt-2 mb-2">{errorDetails}</div>
              )}
              {isDisabledEnvironment && helpText ? (
                <div className="mt-3 text-xs bg-(--portal-standard-warning-bg) border border-(--portal-standard-warning-text)/30 rounded p-2">
                  <div className="font-medium mb-1 text-(--portal-standard-warning-text)">How to enable this environment:</div>
                  <pre className="whitespace-pre-wrap font-mono text-xs text-(--portal-standard-warning-text)">{helpText}</pre>
                </div>
              ) : requiresAuth ? (
                <div className="mt-3">
                  <a
                    href="/api/auth/signin"
                    className="inline-block px-4 py-2 bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) text-white rounded text-sm font-medium"
                  >
                    Sign in to Microsoft
                  </a>
                  <div className="text-xs opacity-80 mt-2">You need to sign in with your Microsoft account to access Power Automate flows.</div>
                </div>
              ) : (
                <div className="text-xs opacity-80">Tip: Ensure you have permission to view flows in this environment.</div>
              )}
            </div>
          ) : items.length === 0 ? (
            <div className="text-sm text-(--portal-standard-muted)">No flows found in this environment.</div>
          ) : (
            <DataTable<Flow>
              caption="Flows"
              columns={columns}
              rows={sortedFlows}
              loadedCount={items.length}
              getRowKey={(flow, i) => `${flow.workflowId || ''}-${flow.id || ''}-${flow.name || ''}-${i}`}
              search={{
                value: searchTerm,
                onChange: onSearchChange,
                label: 'Search flows',
                labelVisuallyHidden: true,
                placeholder: 'Search by display name or flow ID...',
              }}
              sort={{ key: sortBy, direction: sortDir }}
              onSortChange={(next) => onSortChange(next.key, next.direction)}
              exportFileName="flows"
              emptyMessage="No flows match your search."
              onRowClick={onFlowClick}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );

  return (
    <>
      {modalContent}
      <CreateCloudFlowModal
        open={showCreateCloudFlow}
        environmentId={environmentId || null}
        onClose={() => setShowCreateCloudFlow(false)}
        onCreated={() => {
          setShowCreateCloudFlow(false)
          onRefresh?.()
        }}
      />
    </>
  );

  return (
    <>
      {modalContent}
      <CreateCloudFlowModal
        open={showCreateCloudFlow}
        environmentId={environmentId || null}
        onClose={() => setShowCreateCloudFlow(false)}
        onCreated={() => {
          setShowCreateCloudFlow(false)
          onRefresh?.()
        }}
      />
    </>
  );
}
