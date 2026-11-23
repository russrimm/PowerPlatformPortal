'use client';

import { useApiData } from '@/lib/apiClient';
import { XMarkIcon, ClockIcon, CheckCircleIcon, XCircleIcon, ExclamationTriangleIcon, TrashIcon } from '@heroicons/react/24/outline';
import { format } from 'date-fns';
import { useState } from 'react';
import { useConfirm } from '@/components/ui/use-confirm';
import { useToast } from '@/app/components/Toast';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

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
  data?: any; // Nested data property in V2
  ttlinseconds?: number;
}

interface FlowLogsResponse {
  value: FlowLog[];
  hasMore?: boolean;
  pagingCookie?: string;
  partitionScoped?: boolean;
  fallbackUsed?: string;
}

interface FlowLogsModalProps {
  instanceUrl: string;
  workflowId?: string;
  workflowName?: string;
  onClose: () => void;
}

export default function FlowLogsModal({ instanceUrl, workflowId, workflowName, onClose }: FlowLogsModalProps) {
  const confirm = useConfirm();
  const { showToast } = useToast();
  const [selectedLog, setSelectedLog] = useState<FlowLog | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Fetch flow logs data
  const { data, error, isLoading, mutate } = useApiData<FlowLogsResponse>(
    instanceUrl ? `/api/power-platform/dataverse/flowlogs?instanceUrl=${encodeURIComponent(instanceUrl)}&$top=100` : null,
    {
      revalidateOnFocus: false,
      dedupingInterval: 30000, // Cache for 30 seconds
    }
  );

  const flowLogs = data?.value || [];

  // Filter logs by workflow ID if provided
  const filteredLogs = workflowId 
    ? flowLogs.filter(log => log.cloudflowid === workflowId)
    : flowLogs;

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
  const getDuration = (starttime: string, endtime?: string) => {
    if (!endtime) return 'In progress...';
    
    const durationMs = new Date(endtime).getTime() - new Date(starttime).getTime();
    if (!Number.isFinite(durationMs) || durationMs < 0) return 'N/A';
    if (durationMs < 1000) return `${durationMs}ms`;
    if (durationMs < 60000) return `${(durationMs / 1000).toFixed(1)}s`;
    if (durationMs < 3600000) return `${(durationMs / 60000).toFixed(1)}m`;
    return `${(durationMs / 3600000).toFixed(1)}h`;
  };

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
    
    const workflowDisplayName = log.workflowname || workflowName || 'this log';
    const confirmed = await confirm({
      title: `Delete log for "${workflowDisplayName}"?`,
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
        showToast('success', `Successfully deleted log for "${workflowDisplayName}"`);
        await mutate();
      } else if (result.partialSuccess) {
        showToast('warning', `Partially deleted: ${result.message}`);
        await mutate();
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

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
        <DialogContent size="2xl" showClose={false} className="bg-(--portal-standard-panel) text-left">
          {/* Header */}
          <div className="bg-(--portal-standard-action) px-6 py-4">
            <div className="flex justify-between items-start">
              <div>
                <DialogTitle className="!text-xl !text-white">
                  Elastic Log Viewer
                </DialogTitle>
                {workflowName && (
                  <p className="text-sm text-white/85 mt-1">
                    {workflowName}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Close log viewer"
                onClick={onClose}
                className="rounded-md p-1 text-white/85 hover:text-white hover:bg-(--portal-standard-action-hover) transition-colors"
              >
                <XMarkIcon className="h-6 w-6" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Content */}
          <div className="px-6 py-4 max-h-[calc(100vh-200px)] overflow-y-auto">
            {/* Desktop Flow Logs V2 Info */}
            <div className="mb-4 bg-(--portal-standard-info-bg) border border-(--portal-standard-info-text)/30 rounded-lg p-3">
              <p className="text-sm text-(--portal-standard-info-text)">
                <strong>Desktop Flow Logs V2:</strong> These logs are stored in the FlowLogs elastic table as child records of FlowSession. 
                Logs must be enabled in Power Platform Admin Center under Environment Settings → Features → Desktop flow run action logs configuration.
              </p>
            </div>

            {isLoading ? (
              <div className="flex flex-col items-center justify-center py-12" role="status">
                <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-(--portal-standard-info-text)" aria-hidden="true"></div>
                <p className="mt-4 text-(--portal-standard-muted)">Loading flow logs...</p>
              </div>
            ) : error ? (
              <div role="alert" className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-4">
                <div className="flex items-start gap-3">
                  <XCircleIcon className="h-5 w-5 text-(--portal-standard-danger-text) flex-shrink-0 mt-0.5" />
                  <div>
                    <h4 className="text-sm font-medium text-(--portal-standard-danger-text)">
                      Failed to load flow logs
                    </h4>
                    <p className="text-sm text-(--portal-standard-danger-text) mt-1">
                      {error.message || 'An error occurred while fetching flow logs'}
                    </p>
                    <p className="text-xs text-(--portal-standard-danger-text) mt-2">
                      💡 Make sure Desktop Flow Logs V2 is enabled in Power Platform Admin Center and flows have been executed to generate logs.
                    </p>
                  </div>
                </div>
              </div>
            ) : filteredLogs.length === 0 ? (
              <div className="text-center py-12">
                <ClockIcon className="mx-auto h-12 w-12 text-(--portal-standard-muted)" />
                <h3 className="mt-2 text-sm font-medium text-(--portal-standard-text)">No logs found</h3>
                <p className="mt-1 text-sm text-(--portal-standard-muted)">
                  {workflowId 
                    ? 'No execution logs found for this flow.'
                    : 'No flow logs available in this environment.'}
                </p>
                <p className="mt-2 text-xs text-(--portal-standard-muted)">
                  Desktop Flow Logs V2 must be enabled in Power Platform Admin Center, and flows must be executed from a cloud flow to generate logs.
                </p>
              </div>
            ) : (
              <>
                {/* Summary Stats */}
                <div className="grid grid-cols-4 gap-4 mb-6">
                  <div className="bg-(--portal-standard-info-bg) rounded-lg p-4 border border-(--portal-standard-info-text)/30">
                    <div className="text-2xl font-bold text-(--portal-standard-info-text)">
                      {filteredLogs.length}
                    </div>
                    <div className="text-sm text-(--portal-standard-muted)">Total Runs</div>
                  </div>
                  <div className="bg-(--portal-standard-success-bg) rounded-lg p-4 border border-(--portal-standard-success-text)/30">
                    <div className="text-2xl font-bold text-(--portal-standard-success-text)">
                      {filteredLogs.filter(log => log.status?.toLowerCase().includes('succeed')).length}
                    </div>
                    <div className="text-sm text-(--portal-standard-muted)">Succeeded</div>
                  </div>
                  <div className="bg-(--portal-standard-danger-bg) rounded-lg p-4 border border-(--portal-standard-danger-text)/30">
                    <div className="text-2xl font-bold text-(--portal-standard-danger-text)">
                      {filteredLogs.filter(log => log.status?.toLowerCase().includes('fail')).length}
                    </div>
                    <div className="text-sm text-(--portal-standard-muted)">Failed</div>
                  </div>
                  <div className="bg-(--portal-standard-surface) rounded-lg p-4 border border-(--portal-standard-border)">
                    <div className="text-2xl font-bold text-(--portal-standard-muted)">
                      {filteredLogs.filter(log => !log.endtime).length}
                    </div>
                    <div className="text-sm text-(--portal-standard-muted)">Running</div>
                  </div>
                </div>

                {/* Logs List */}
                <div className="space-y-3">
                  {filteredLogs.map((log) => {
                    const statusDisplay = getStatusDisplay(log.status);
                    const duration = getDuration(log.starttime, log.endtime);

                    return (
                      <div
                        key={log.flowlogid}
                        className="border border-(--portal-standard-border) rounded-lg bg-(--portal-standard-panel) hover:shadow-md transition-shadow"
                      >
                        <div className="p-4">
                          <div className="flex items-start justify-between gap-4">
                            {/* Status and Workflow */}
                            <div className="flex items-start gap-3 flex-1 min-w-0">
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
                                {log.workflowname && !workflowName && (
                                  <p className="text-sm font-medium text-(--portal-standard-text) truncate">
                                    {log.workflowname}
                                  </p>
                                )}
                                <div className="flex items-center gap-4 mt-2 text-xs text-(--portal-standard-muted)">
                                  <span>
                                    Started: {format(new Date(log.starttime), 'MMM d, yyyy h:mm:ss a')}
                                  </span>
                                  <span>Duration: {duration}</span>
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
                                onClick={() => handleViewDetails(log)}
                                className="px-3 py-1.5 text-sm font-medium text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) rounded-md transition-colors"
                              >
                                View Details
                              </button>
                              <button
                                onClick={(e) => handleDelete(log, e)}
                                disabled={deletingId === log.flowlogid}
                                className="p-2 text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                title="Delete log"
                                aria-label="Delete log"
                              >
                                {deletingId === log.flowlogid ? (
                                  <div className="h-5 w-5 border-2 border-(--portal-standard-danger-text) border-t-transparent rounded-full animate-spin" />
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

                {/* Pagination hint */}
                {data?.hasMore && (
                  <div className="mt-4 text-center">
                    <p className="text-sm text-(--portal-standard-muted)">
                      Showing first {filteredLogs.length} logs. More logs available.
                    </p>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Footer */}
          <div className="bg-(--portal-standard-surface) px-6 py-3 border-t border-(--portal-standard-border)">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-(--portal-standard-text) bg-(--portal-standard-panel) border border-(--portal-standard-border) rounded-md hover:bg-(--portal-standard-border)/30 transition-colors"
              >
                Close
              </button>
            </div>
          </div>

      {/* Log Details Modal */}
      <Dialog open={showDetails && !!selectedLog} onOpenChange={open => { if (!open) handleCloseDetails() }}>
        {showDetails && selectedLog && (
            <DialogContent size="xl" showClose={false} className="bg-(--portal-standard-panel) max-h-[80vh]">
              {/* Details Header */}
              <div className="bg-(--portal-standard-action) px-6 py-4">
                <div className="flex justify-between items-start">
                  <DialogTitle className="!text-white">
                    Execution Details
                  </DialogTitle>
                  <button
                    type="button"
                    aria-label="Close execution details"
                    onClick={handleCloseDetails}
                    className="rounded-md p-1 text-white/85 hover:text-white hover:bg-(--portal-standard-action-hover) transition-colors"
                  >
                    <XMarkIcon className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Details Content */}
              <div className="px-6 py-4 overflow-y-auto max-h-[calc(80vh-120px)]">
                <dl className="space-y-4">
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Status</dt>
                    <dd className="mt-1">
                      <span className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-sm font-medium ${getStatusDisplay(selectedLog.status).bgColor} ${getStatusDisplay(selectedLog.status).color}`}>
                        {getStatusDisplay(selectedLog.status).icon}
                        {getStatusDisplay(selectedLog.status).label}
                      </span>
                    </dd>
                  </div>

                  {selectedLog.workflowname && (
                    <div>
                      <dt className="text-sm font-medium text-(--portal-standard-muted)">Workflow Name</dt>
                      <dd className="mt-1 text-sm text-(--portal-standard-text)">{selectedLog.workflowname}</dd>
                    </div>
                  )}

                  {selectedLog.cloudflowid && (
                    <div>
                      <dt className="text-sm font-medium text-(--portal-standard-muted)">Cloud Flow ID</dt>
                      <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.cloudflowid}</dd>
                    </div>
                  )}

                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Log ID</dt>
                    <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.flowlogid}</dd>
                  </div>

                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Start Time</dt>
                    <dd className="mt-1 text-sm text-(--portal-standard-text)">
                      {format(new Date(selectedLog.starttime), 'PPpp')}
                    </dd>
                  </div>

                  {selectedLog.endtime && (
                    <div>
                      <dt className="text-sm font-medium text-(--portal-standard-muted)">End Time</dt>
                      <dd className="mt-1 text-sm text-(--portal-standard-text)">
                        {format(new Date(selectedLog.endtime), 'PPpp')}
                      </dd>
                    </div>
                  )}

                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Duration</dt>
                    <dd className="mt-1 text-sm text-(--portal-standard-text)">
                      {getDuration(selectedLog.starttime, selectedLog.endtime)}
                    </dd>
                  </div>

                  {selectedLog.type && (
                    <div>
                      <dt className="text-sm font-medium text-(--portal-standard-muted)">Type</dt>
                      <dd className="mt-1 text-sm text-(--portal-standard-text)">{selectedLog.type}</dd>
                    </div>
                  )}

                  {selectedLog.errorcode && (
                    <div>
                      <dt className="text-sm font-medium text-(--portal-standard-muted)">Error Code</dt>
                      <dd className="mt-1">
                        <code className="text-sm px-2 py-1 bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) rounded">
                          {selectedLog.errorcode}
                        </code>
                      </dd>
                    </div>
                  )}

                  {selectedLog.errormessage && (
                    <div>
                      <dt className="text-sm font-medium text-(--portal-standard-muted)">Error Message</dt>
                      <dd className="mt-1">
                        <div className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-3">
                          <pre className="text-sm text-(--portal-standard-danger-text) whitespace-pre-wrap break-words">
                            {selectedLog.errormessage}
                          </pre>
                        </div>
                      </dd>
                    </div>
                  )}

                  {selectedLog.createdon && (
                    <div>
                      <dt className="text-sm font-medium text-(--portal-standard-muted)">Created On</dt>
                      <dd className="mt-1 text-sm text-(--portal-standard-text)">
                        {format(new Date(selectedLog.createdon), 'PPpp')}
                      </dd>
                    </div>
                  )}
                </dl>

                {/* Technical Details Section */}
                <div className="pt-6 border-t border-(--portal-standard-border)">
                  <h4 className="text-base font-semibold text-(--portal-standard-text) mb-4">Technical Details</h4>
                  <dl className="space-y-3">
                    {selectedLog.level !== undefined && (
                      <div>
                        <dt className="text-sm font-medium text-(--portal-standard-muted)">Level Code</dt>
                        <dd className="mt-1">
                          <code className="text-sm px-2 py-1 bg-(--portal-standard-surface) text-(--portal-standard-text) rounded">
                            {selectedLog.level}
                          </code>
                          <span className="ml-2 text-xs text-(--portal-standard-muted)">
                            ({selectedLog.level === 192350003 ? 'Error' : selectedLog.level === 192350002 ? 'Warning' : selectedLog.level === 192350001 ? 'Information' : 'Unknown'})
                          </span>
                        </dd>
                      </div>
                    )}

                    {selectedLog.ttlinseconds !== undefined && (
                      <div>
                        <dt className="text-sm font-medium text-(--portal-standard-muted)">Time to Live</dt>
                        <dd className="mt-1 text-sm text-(--portal-standard-text)">
                          {selectedLog.ttlinseconds <= 0
                            ? 'Forever'
                            : `${selectedLog.ttlinseconds} seconds (${Math.round(selectedLog.ttlinseconds / 60 / 60 / 24)} days)`}
                        </dd>
                      </div>
                    )}

                    {selectedLog.flowsessionid && (
                      <div>
                        <dt className="text-sm font-medium text-(--portal-standard-muted)">Flow Session ID</dt>
                        <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.flowsessionid}</dd>
                      </div>
                    )}

                    {selectedLog.cloudflowid && (
                      <div>
                        <dt className="text-sm font-medium text-(--portal-standard-muted)">Cloud Flow ID</dt>
                        <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.cloudflowid}</dd>
                      </div>
                    )}

                    {selectedLog.cloudflowrunid && (
                      <div>
                        <dt className="text-sm font-medium text-(--portal-standard-muted)">Cloud Flow Run ID</dt>
                        <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.cloudflowrunid}</dd>
                      </div>
                    )}

                    {selectedLog.desktopflowid && (
                      <div>
                        <dt className="text-sm font-medium text-(--portal-standard-muted)">Desktop Flow ID</dt>
                        <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.desktopflowid}</dd>
                      </div>
                    )}

                    {selectedLog.flowmachineid && (
                      <div>
                        <dt className="text-sm font-medium text-(--portal-standard-muted)">Flow Machine ID</dt>
                        <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.flowmachineid}</dd>
                      </div>
                    )}

                    {selectedLog.flowmachinegroupid && (
                      <div>
                        <dt className="text-sm font-medium text-(--portal-standard-muted)">Flow Machine Group ID</dt>
                        <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.flowmachinegroupid}</dd>
                      </div>
                    )}

                    {selectedLog.workqueueid && (
                      <div>
                        <dt className="text-sm font-medium text-(--portal-standard-muted)">Work Queue ID</dt>
                        <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.workqueueid}</dd>
                      </div>
                    )}

                    {selectedLog.workqueueitemid && (
                      <div>
                        <dt className="text-sm font-medium text-(--portal-standard-muted)">Work Queue Item ID</dt>
                        <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.workqueueitemid}</dd>
                      </div>
                    )}
                  </dl>
                </div>

                {/* Action Output Section */}
                {selectedLog.data && Object.keys(selectedLog.data).length > 0 && (
                  <div className="pt-6 border-t border-(--portal-standard-border)">
                    <h4 className="text-base font-semibold text-(--portal-standard-text) mb-4">Action Output</h4>
                    <div className="space-y-3">
                      {Object.entries(selectedLog.data).map(([key, value]) => {
                        // Skip already-displayed top-level properties
                        if (['startTime', 'endTime', 'status', 'workflowName', 'errorMessage', 'errorCode'].includes(key)) {
                          return null;
                        }

                        // Handle nested objects (like session, variables, etc.)
                        if (value && typeof value === 'object' && !Array.isArray(value)) {
                          return (
                            <div key={key} className="bg-(--portal-standard-surface) rounded-lg p-3">
                              <div className="text-sm font-medium text-(--portal-standard-text) mb-2">{key}</div>
                              <div className="ml-4 space-y-1">
                                {Object.entries(value as Record<string, any>).map(([subKey, subValue]) => (
                                  <div key={subKey} className="text-sm">
                                    <span className="text-(--portal-standard-muted)">{subKey}:</span>{' '}
                                    <span className="text-(--portal-standard-text) font-mono">
                                      {typeof subValue === 'object' ? JSON.stringify(subValue) : String(subValue)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        }

                        // Handle arrays
                        if (Array.isArray(value)) {
                          return (
                            <div key={key}>
                              <div className="text-sm font-medium text-(--portal-standard-muted)">{key}</div>
                              <div className="mt-1 text-sm text-(--portal-standard-text)">
                                <pre className="bg-(--portal-standard-surface) rounded p-2 overflow-x-auto text-xs">
                                  {JSON.stringify(value, null, 2)}
                                </pre>
                              </div>
                            </div>
                          );
                        }

                        // Handle primitive values
                        return (
                          <div key={key}>
                            <div className="text-sm font-medium text-(--portal-standard-muted)">{key}</div>
                            <div className="mt-1 text-sm text-(--portal-standard-text) font-mono">{String(value)}</div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Raw Data Section */}
                {selectedLog.data && (
                  <div className="pt-6 border-t border-(--portal-standard-border)">
                    <details className="group">
                      <summary className="cursor-pointer list-none">
                        <div className="flex items-center justify-between">
                          <h4 className="text-base font-semibold text-(--portal-standard-text)">Raw Data (JSON)</h4>
                          <svg className="w-5 h-5 text-(--portal-standard-muted) transition-transform group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                          </svg>
                        </div>
                      </summary>
                      <div className="mt-4">
                        <div className="bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded-lg p-4 overflow-x-auto">
                          <pre className="text-xs text-(--portal-standard-text)">
                            {JSON.stringify(selectedLog.data, null, 2)}
                          </pre>
                        </div>
                      </div>
                    </details>
                  </div>
                )}
              </div>

              {/* Details Footer */}
              <div className="bg-(--portal-standard-surface) px-6 py-3 border-t border-(--portal-standard-border)">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleCloseDetails}
                    className="px-4 py-2 text-sm font-medium text-(--portal-standard-text) bg-(--portal-standard-panel) border border-(--portal-standard-border) rounded-md hover:bg-(--portal-standard-border)/30 transition-colors"
                  >
                    Close
                  </button>
                </div>
              </div>
            </DialogContent>
        )}
      </Dialog>
        </DialogContent>
    </Dialog>
  );
}
