'use client';

import { useApiData } from '@/lib/apiClient';
import {
  XMarkIcon,
  ClockIcon,
  CheckCircleIcon,
  XCircleIcon,
  ExclamationTriangleIcon,
  ArrowPathIcon,
} from '@heroicons/react/24/outline';
import { format, formatDistanceStrict } from 'date-fns';
import { useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

interface FlowRun {
  name: string;
  id: string;
  properties: {
    startTime: string;
    endTime?: string;
    status: string;
    code?: string;
    error?: {
      code?: string;
      message?: string;
    } | null;
    trigger?: {
      name?: string;
      code?: string;
      outputsLink?: Record<string, unknown>;
    };
  };
}

interface FlowRunsResponse {
  value: FlowRun[];
  nextLink?: string;
  message?: string;
}

interface FlowRunHistoryModalProps {
  environmentId: string;
  workflowId?: string;
  flowName?: string;
  onClose: () => void;
}

export default function FlowRunHistoryModal({
  environmentId,
  workflowId,
  flowName,
  onClose,
}: FlowRunHistoryModalProps) {
  const [selectedRun, setSelectedRun] = useState<FlowRun | null>(null);

  const endpoint =
    environmentId && workflowId
      ? `/api/power-platform/flow-runs?environmentId=${encodeURIComponent(environmentId)}&workflowId=${encodeURIComponent(workflowId)}`
      : null;

  const { data, error, isLoading, mutate } = useApiData<FlowRunsResponse>(endpoint, {
    revalidateOnFocus: false,
    dedupingInterval: 30000,
  });

  const runs = data?.value || [];

  const getStatusDisplay = (status: string) => {
    const s = status?.toLowerCase() || '';
    if (s === 'succeeded') {
      return {
        icon: <CheckCircleIcon className="h-4 w-4" />,
        color: 'text-(--portal-standard-success-text)',
        bgColor: 'bg-(--portal-standard-success-bg) border-(--portal-standard-success-text)/30',
        label: 'Succeeded',
      };
    }
    if (s === 'failed') {
      return {
        icon: <XCircleIcon className="h-4 w-4" />,
        color: 'text-(--portal-standard-danger-text)',
        bgColor: 'bg-(--portal-standard-danger-bg) border-(--portal-standard-danger-text)/30',
        label: 'Failed',
      };
    }
    if (s === 'running') {
      return {
        icon: <ClockIcon className="h-4 w-4 animate-spin" />,
        color: 'text-(--portal-standard-info-text)',
        bgColor: 'bg-(--portal-standard-info-bg) border-(--portal-standard-info-text)/30',
        label: 'Running',
      };
    }
    if (s === 'cancelled' || s === 'canceled') {
      return {
        icon: <ExclamationTriangleIcon className="h-4 w-4" />,
        color: 'text-(--portal-standard-warning-text)',
        bgColor: 'bg-(--portal-standard-warning-bg) border-(--portal-standard-warning-text)/30',
        label: 'Cancelled',
      };
    }
    return {
      icon: <ClockIcon className="h-4 w-4" />,
      color: 'text-(--portal-standard-muted)',
      bgColor: 'bg-(--portal-standard-surface) border-(--portal-standard-border)',
      label: status || 'Unknown',
    };
  };

  const getDuration = (startTime: string, endTime?: string) => {
    if (!endTime) return 'In progress…';
    try {
      return formatDistanceStrict(new Date(startTime), new Date(endTime));
    } catch {
      return 'N/A';
    }
  };

  const succeeded = runs.filter((r) => r.properties?.status?.toLowerCase() === 'succeeded').length;
  const failed = runs.filter((r) => r.properties?.status?.toLowerCase() === 'failed').length;
  const other = runs.length - succeeded - failed;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent size="full" showClose={false} unstyled aria-describedby={undefined} className="portal-modal-panel bg-(--portal-standard-panel) rounded-lg text-left overflow-hidden shadow-xl flex flex-col">
          {/* Header */}
          <div className="flex items-start justify-between px-6 py-4 border-b border-(--portal-standard-border)">
            <div className="flex items-center gap-3 pr-4">
              <ClockIcon className="h-6 w-6 text-(--portal-standard-muted) flex-shrink-0" />
              <div>
                <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">Flow Run History</DialogTitle>
                {flowName && (
                  <p className="text-sm text-(--portal-standard-muted) mt-0.5">{flowName}</p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => mutate()}
                className="rounded-md p-1.5 text-(--portal-standard-muted) hover:text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30 transition-colors"
                title="Refresh" aria-label="Refresh flow run history"
              >
                <ArrowPathIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md p-1.5 text-(--portal-standard-muted) hover:text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30 transition-colors"
                aria-label="Close"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Body */}
          <div className="px-6 py-4 overflow-y-auto flex-1">
            {!workflowId ? (
              <div className="text-center py-12 text-(--portal-standard-muted)">
                No flow selected.
              </div>
            ) : isLoading ? (
              <div className="flex flex-col items-center justify-center py-12">
                <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-(--portal-standard-info-text)" />
                <p className="mt-4 text-(--portal-standard-muted)">Loading run history…</p>
              </div>
            ) : error ? (
              <div className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-4">
                <div className="flex items-start gap-3">
                  <XCircleIcon className="h-5 w-5 text-(--portal-standard-danger-text) flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-medium text-(--portal-standard-danger-text)">
                      Failed to load run history
                    </p>
                    <p className="text-sm text-(--portal-standard-danger-text) mt-1">
                      {error.message || 'An error occurred while fetching flow runs.'}
                    </p>
                  </div>
                </div>
              </div>
            ) : runs.length === 0 ? (
              <div className="text-center py-12">
                <ClockIcon className="mx-auto h-12 w-12 text-(--portal-standard-muted)" />
                <h3 className="mt-2 text-sm font-medium text-(--portal-standard-text)">No runs found</h3>
                <p className="mt-1 text-sm text-(--portal-standard-muted)">
                  {data?.message || 'This flow has not been run yet, or no run history is available.'}
                </p>
              </div>
            ) : (
              <>
                {/* Summary */}
                <div className="grid grid-cols-3 gap-3 mb-4">
                  <div className="bg-(--portal-standard-surface) rounded-lg p-3 text-center">
                    <div className="text-2xl font-bold text-(--portal-standard-text)">{runs.length}</div>
                    <div className="text-xs text-(--portal-standard-muted) mt-0.5">Total Runs</div>
                  </div>
                  <div className="bg-(--portal-standard-success-bg) rounded-lg p-3 text-center">
                    <div className="text-2xl font-bold text-(--portal-standard-success-text)">{succeeded}</div>
                    <div className="text-xs text-(--portal-standard-success-text) mt-0.5">Succeeded</div>
                  </div>
                  <div className="bg-(--portal-standard-danger-bg) rounded-lg p-3 text-center">
                    <div className="text-2xl font-bold text-(--portal-standard-danger-text)">{failed}</div>
                    <div className="text-xs text-(--portal-standard-danger-text) mt-0.5">Failed{other > 0 ? ` / ${other} Other` : ''}</div>
                  </div>
                </div>

                {/* Run list */}
                <div className="space-y-2">
                  {runs.map((run) => {
                    const status = getStatusDisplay(run.properties?.status ?? '');
                    const isSelected = selectedRun?.name === run.name;
                    return (
                      <div key={run.name}>
                        <button
                          type="button"
                          className={`w-full text-left rounded-lg border p-3 transition-colors ${status.bgColor} hover:brightness-95 dark:hover:brightness-125`}
                          onClick={() => setSelectedRun(isSelected ? null : run)}
                        >
                          <div className="flex items-center gap-3">
                            <span className={status.color}>{status.icon}</span>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <span className={`text-sm font-medium ${status.color}`}>{status.label}</span>
                                <span className="text-xs text-(--portal-standard-muted) shrink-0">
                                  {getDuration(run.properties?.startTime ?? '', run.properties?.endTime)}
                                </span>
                              </div>
                              <div className="text-xs text-(--portal-standard-muted) mt-0.5 truncate">
                                {run.properties?.startTime
                                  ? format(new Date(run.properties.startTime), 'PPp')
                                  : 'Unknown start time'}
                                {run.properties?.endTime && (
                                  <span className="ml-2">
                                    → {format(new Date(run.properties.endTime), 'p')}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-(--portal-standard-muted) mt-0.5 font-mono truncate">
                                {run.name}
                              </div>
                            </div>
                            <span className="text-(--portal-standard-muted) text-xs shrink-0">
                              {isSelected ? '▲' : '▼'}
                            </span>
                          </div>
                        </button>

                        {/* Expanded details */}
                        {isSelected && (
                          <div className="border border-t-0 border-(--portal-standard-border) rounded-b-lg bg-(--portal-standard-panel) p-4 text-sm space-y-2">
                            {run.properties?.trigger?.name && (
                              <div>
                                <span className="font-medium text-(--portal-standard-text)">Trigger: </span>
                                <span className="text-(--portal-standard-muted)">{run.properties.trigger.name}</span>
                              </div>
                            )}
                            {run.properties?.code && (
                              <div>
                                <span className="font-medium text-(--portal-standard-text)">Code: </span>
                                <span className="text-(--portal-standard-muted)">{run.properties.code}</span>
                              </div>
                            )}
                            {run.properties?.error && (
                              <div className="mt-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3">
                                <p className="font-medium text-(--portal-standard-danger-text) text-xs">Error</p>
                                {run.properties.error.code && (
                                  <p className="text-(--portal-standard-danger-text) text-xs mt-1">
                                    Code: {run.properties.error.code}
                                  </p>
                                )}
                                {run.properties.error.message && (
                                  <p className="text-(--portal-standard-danger-text) text-xs mt-1 whitespace-pre-wrap">
                                    {run.properties.error.message}
                                  </p>
                                )}
                              </div>
                            )}
                            <div>
                              <span className="font-medium text-(--portal-standard-text)">Run ID: </span>
                              <span className="text-(--portal-standard-muted) font-mono text-xs break-all">{run.name}</span>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Footer */}
          <div className="px-6 py-4 border-t border-(--portal-standard-border) flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="portal-btn portal-btn-secondary"
            >
              Close
            </button>
          </div>
      </DialogContent>
    </Dialog>
  );
}
