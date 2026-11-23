/* eslint-disable @typescript-eslint/no-explicit-any */
'use client';

import { useEffect, useRef, useState } from 'react';
import { sanitizeHtml } from '@/lib/sanitize';
import FlowRunOnlyUsers from './FlowRunOnlyUsers';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import FlowTriggerBadge from '@/app/power-platform/flows/components/FlowTriggerBadge';
import { summarizeTriggerMap } from '@/app/power-platform/flows/flowTriggerSummary';
import { connectorCatalogToMap } from '@/app/power-platform/environments/utils/connectorBadges';

interface FlowCreator {
  objectId?: string
  userId?: string
  userType?: string
}

interface FlowProperties {
  displayName?: string
  state?: string
  createdTime?: string
  lastModifiedTime?: string
  definition?: unknown
  flowTriggerUri?: string
  creator?: FlowCreator
  connectionReferences?: Record<string, unknown>
  [key: string]: unknown
}

interface Flow {
  name?: string
  id?: string
  workflowId?: string
  workflowid?: string
  description?: string
  isLegacy?: boolean
  modernFlowType?: string
  statusCode?: string
  stateCode?: string
  modifiedOn?: string
  properties?: FlowProperties
  [key: string]: unknown
}

interface Connector {
  name?: string
  id?: string
  type?: string
  properties?: Record<string, unknown>
}

interface FlowDiagramProps {
  flow: Flow
  onClose: () => void
  connectors?: Connector[]
  onViewFlowRuns?: (flow: Flow) => void
  onStartAiChat?: (flow: Record<string, unknown>) => void
  onShare?: (flow: Flow) => void
  onDelete?: (flow: Flow) => void
  environmentId?: string
}

export default function FlowDiagram({ flow, onClose, connectors = [], onViewFlowRuns, onStartAiChat, onShare, onDelete, environmentId }: FlowDiagramProps) {
  const [flowDefinition, setFlowDefinition] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [formulaDialog, setFormulaDialog] = useState<{ isOpen: boolean; formula: string; title: string }>({ isOpen: false, formula: '', title: '' });
  const [flowRuns, setFlowRuns] = useState<{ loading: boolean; runs: unknown[]; error: string | null }>({ loading: false, runs: [], error: null });
  const [expandedActions, setExpandedActions] = useState<Set<string>>(new Set());
  const [selectedAction, setSelectedAction] = useState<{ action: any; name: string; path: string; displayName: string } | null>(null);
  const [detailTab, setDetailTab] = useState<'parameters' | 'settings' | 'about'>('parameters');
  const isLegacy = flow?.isLegacy || false;

  const buildAiChatFlow = (): Record<string, unknown> => {
    const definitionForChat =
      (flowDefinition as any)?.properties?.definition ||
      (flowDefinition as any)?.definition ||
      flowDefinition;
    const connectionReferences =
      (flowDefinition as any)?.properties?.connectionReferences ||
      (flowDefinition as any)?.connectionReferences ||
      flow.properties?.connectionReferences;

    return {
      ...flow,
      definition: definitionForChat,
      properties: {
        ...(flow.properties || {}),
        definition: definitionForChat,
        connectionReferences,
      },
    };
  };

  // Toggle a container (ForEach, Scope, Condition, Switch).
  // When collapsing, also remove all descendant IDs so children don't stay
  // "expanded" when the parent is collapsed and later re-opened.
  const toggleContainer = (e: React.MouseEvent, actionId: string) => {
    e.stopPropagation();
    setExpandedActions(prev => {
      const n = new Set(prev);
      if (n.has(actionId)) {
        // Collapsing — remove this container and every descendant
        n.delete(actionId);
        for (const key of n) {
          if (key.startsWith(actionId + '/')) n.delete(key);
        }
      } else {
        n.add(actionId);
      }
      return n;
    });
  };

  // Drag-to-pan state
  const contentRef = useRef<HTMLDivElement>(null);
  const [isPanning, setIsPanning] = useState(false);
  const panOrigin = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);

  const handlePanStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button,a,input,textarea,[role="button"]')) return;
    setIsPanning(true);
    panOrigin.current = {
      x: e.clientX,
      y: e.clientY,
      sl: contentRef.current?.scrollLeft ?? 0,
      st: contentRef.current?.scrollTop ?? 0,
    };
  };

  const handlePanMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isPanning || !panOrigin.current || !contentRef.current) return;
    e.preventDefault();
    contentRef.current.scrollLeft = panOrigin.current.sl - (e.clientX - panOrigin.current.x);
    contentRef.current.scrollTop = panOrigin.current.st - (e.clientY - panOrigin.current.y);
  };

  const handlePanEnd = () => {
    setIsPanning(false);
    panOrigin.current = null;
  };

  const normalizeDefinition = (definition: any): any => {
    if (!definition) return null;

    if (typeof definition === 'string') {
      try {
        return JSON.parse(definition);
      } catch {
        return null;
      }
    }

    if (definition.definition) {
      return normalizeDefinition(definition.definition);
    }

    if (definition.properties?.definition) {
      return normalizeDefinition(definition.properties.definition);
    }

    return definition;
  };
  
  // Helper function to get consistent color for each action type
  const getColorForType = (type: any) => {
    if (!type) return {
      bg: 'bg-gray-50 dark:bg-gray-900/30',
      border: 'border-gray-500',
      borderColor: '#6b7280',
      text: 'text-gray-900 dark:text-gray-100',
      borderClass: 'border-gray-300 dark:border-gray-700',
      nestedText: 'text-gray-800 dark:text-gray-200'
    };

    // Normalize the type string
    const normalizedType = type.toLowerCase();

    // Define color schemes for different action types with hex values
    const typeColors = {
      // HTTP and API actions
      'http': {
        bg: 'bg-transparent',
        border: 'border-blue-500 dark:border-blue-400',
        borderColor: '#3b82f6',
        text: 'text-blue-700 dark:text-blue-300',
        borderClass: 'border-blue-400 dark:border-blue-500',
        nestedText: 'text-blue-600 dark:text-blue-400'
      },
      'apiconnection': {
        bg: 'bg-transparent',
        border: 'border-portal-accent-purple-border',
        borderColor: '#a855f7',
        text: 'text-portal-accent-purple-fg',
        borderClass: 'border-portal-accent-purple-border',
        nestedText: 'text-portal-accent-purple-fg'
      },
      // Control flow actions
      'if': {
        bg: 'bg-transparent',
        border: 'border-yellow-500 dark:border-yellow-400',
        borderColor: '#eab308',
        text: 'text-yellow-700 dark:text-yellow-300',
        borderClass: 'border-yellow-400 dark:border-yellow-500',
        nestedText: 'text-yellow-600 dark:text-yellow-400'
      },
      'foreach': {
        bg: 'bg-transparent',
        border: 'border-orange-500 dark:border-orange-400',
        borderColor: '#f97316',
        text: 'text-orange-700 dark:text-orange-300',
        borderClass: 'border-orange-400 dark:border-orange-500',
        nestedText: 'text-orange-600 dark:text-orange-400'
      },
      'scope': {
        bg: 'bg-transparent',
        border: 'border-green-500 dark:border-green-400',
        borderColor: '#22c55e',
        text: 'text-green-700 dark:text-green-300',
        borderClass: 'border-green-400 dark:border-green-500',
        nestedText: 'text-green-600 dark:text-green-400'
      },
      'switch': {
        bg: 'bg-transparent',
        border: 'border-amber-500 dark:border-amber-400',
        borderColor: '#f59e0b',
        text: 'text-amber-700 dark:text-amber-300',
        borderClass: 'border-amber-400 dark:border-amber-500',
        nestedText: 'text-amber-600 dark:text-amber-400'
      },
      // Data operations
      'parsejson': {
        bg: 'bg-transparent',
        border: 'border-emerald-500 dark:border-emerald-400',
        borderColor: '#10b981',
        text: 'text-emerald-700 dark:text-emerald-300',
        borderClass: 'border-emerald-400 dark:border-emerald-500',
        nestedText: 'text-emerald-600 dark:text-emerald-400'
      },
      'compose': {
        bg: 'bg-transparent',
        border: 'border-portal-accent-teal-border',
        borderColor: '#14b8a6',
        text: 'text-portal-accent-teal-fg',
        borderClass: 'border-portal-accent-teal-border',
        nestedText: 'text-portal-accent-teal-fg'
      },
      'select': {
        bg: 'bg-transparent',
        border: 'border-portal-accent-cyan-border',
        borderColor: '#06b6d4',
        text: 'text-portal-accent-cyan-fg',
        borderClass: 'border-portal-accent-cyan-border',
        nestedText: 'text-portal-accent-cyan-fg'
      },
      'join': {
        bg: 'bg-transparent',
        border: 'border-sky-500 dark:border-sky-400',
        borderColor: '#0ea5e9',
        text: 'text-sky-700 dark:text-sky-300',
        borderClass: 'border-sky-400 dark:border-sky-500',
        nestedText: 'text-sky-600 dark:text-sky-400'
      },
      // Variables
      'initializevariable': {
        bg: 'bg-transparent',
        border: 'border-portal-accent-teal-border',
        borderColor: '#14b8a6',
        text: 'text-portal-accent-teal-fg',
        borderClass: 'border-portal-accent-teal-border',
        nestedText: 'text-portal-accent-teal-fg'
      },
      'setvariable': {
        bg: 'bg-transparent',
        border: 'border-portal-accent-violet-border',
        borderColor: '#8b5cf6',
        text: 'text-portal-accent-violet-fg',
        borderClass: 'border-portal-accent-violet-border',
        nestedText: 'text-portal-accent-violet-fg'
      },
      'incrementvariable': {
        bg: 'bg-transparent',
        border: 'border-fuchsia-500 dark:border-fuchsia-400',
        borderColor: '#d946ef',
        text: 'text-fuchsia-700 dark:text-fuchsia-300',
        borderClass: 'border-fuchsia-400 dark:border-fuchsia-500',
        nestedText: 'text-fuchsia-600 dark:text-fuchsia-400'
      },
      // Responses and termination
      'response': {
        bg: 'bg-transparent',
        border: 'border-pink-500 dark:border-pink-400',
        borderColor: '#ec4899',
        text: 'text-pink-700 dark:text-pink-300',
        borderClass: 'border-pink-400 dark:border-pink-500',
        nestedText: 'text-pink-600 dark:text-pink-400'
      },
      'terminate': {
        bg: 'bg-transparent',
        border: 'border-red-500 dark:border-red-400',
        borderColor: '#ef4444',
        text: 'text-red-700 dark:text-red-300',
        borderClass: 'border-red-400 dark:border-red-500',
        nestedText: 'text-red-600 dark:text-red-400'
      }
    };

    // Try to match the type
    for (const [key, colors] of Object.entries(typeColors)) {
      if (normalizedType.includes(key)) {
        return colors;
      }
    }

    // Default color for unknown types
    return {
      bg: 'bg-transparent',
      border: 'border-gray-400 dark:border-gray-500',
      borderColor: '#9ca3af',
      text: 'text-gray-900 dark:text-gray-100',
      borderClass: 'border-gray-300 dark:border-gray-600',
      nestedText: 'text-gray-800 dark:text-gray-200'
    };
  };
  
  // Helper function to copy formula to clipboard
  const copyToClipboard = async (text: any) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (err: unknown) {
      console.error('Failed to copy:', err);
    }
  };

  // Renders a vertical connector line with a ⊕ circle (Power Automate style)
  const renderConnector = () => (
    <div className="flex flex-col items-center my-0.5 flex-shrink-0">
      <div className="w-px h-4 bg-gray-300 dark:bg-gray-600" />
      <div className="w-5 h-5 rounded-full border-2 border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 flex items-center justify-center flex-shrink-0">
        <svg className="w-2.5 h-2.5 text-gray-500 dark:text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
        </svg>
      </div>
      <div className="w-px h-4 bg-gray-300 dark:bg-gray-600" />
    </div>
  );

  // Helper function to look up connector display name and icon from connector ID
  const getConnectorInfo = (connectionName: any) => {
    if (!connectionName || !connectors || connectors.length === 0) {
      return { name: connectionName, icon: null };
    }
    
    // Normalize connection name - handle numbered variants
    // e.g., shared_commondataserviceforapps_1, shared_commondataserviceforapps_2 -> shared_commondataserviceforapps
    // e.g., shared_keyvault-1, shared_keyvault-2 -> shared_keyvault
    let normalizedConnectionName = connectionName;
    if (typeof connectionName === 'string') {
      // Remove trailing _N or -N suffix (where N is a number)
      normalizedConnectionName = connectionName.replace(/[_-]\d+$/, '');
    }
    
    // Try to find a matching connector by ID or name
    const connector = connectors.find(c => {
      const connectorId = c.name || c.id || '';
      // Match against full ID or just the last part (using normalized name)
      return connectorId === normalizedConnectionName || 
             connectorId.endsWith(`/${normalizedConnectionName}`) ||
             connectorId.split('/').pop() === normalizedConnectionName;
    });
    
    if (connector) {
      return {
        name: connector?.properties?.displayName || connectionName,
        icon: connector?.properties?.iconUri || connector?.properties?.iconUrl
      };
    }
    
    return { name: connectionName, icon: null };
  };

  // Helper function to detect if a string contains HTML and render it appropriately
  const isHtmlContent = (str: any) => {
    if (typeof str !== 'string') return false;
    // Check for common HTML patterns
    return /<\s*([a-z][a-z0-9]*)\b[^>]*>/i.test(str);
  };

  const renderContent = (content: any, maxLength = 100) => {
    if (typeof content !== 'string') {
      return JSON.stringify(content);
    }
    
    // Check if content contains HTML
    if (isHtmlContent(content)) {
      // Replace formula patterns @{...} with pink fx badges in HTML
      const processedContent = content.replace(/@\{([^}]+)\}/g, (match, formula) => {
        return `<span style="display: inline-flex; align-items: center; border-radius: 0.25rem; font-size: 0.75rem; border: 1px solid #f9a8d4; overflow: hidden; cursor: pointer;" title="${formula}">
          <span style="background-color: #fbcfe8; color: #831843; padding: 0.125rem 0.375rem; font-weight: 600;">fx</span>
          <span style="background-color: #db2777; color: white; padding: 0.125rem 0.5rem;">${formula.length > 15 ? formula.substring(0, 15) + '...' : formula}</span>
        </span>`;
      });

      return (
        <div className="mt-2 p-3 bg-white dark:bg-neutral-800 border border-gray-300 dark:border-neutral-600 rounded-lg max-h-96 overflow-auto">
          <div className="text-xs text-gray-500 dark:text-gray-400 mb-2 font-medium">Rendered HTML Content:</div>
          <style>{`
            .html-content-wrapper * {
              color: #111827 !important;
              background-color: transparent !important;
            }
            .html-content-wrapper table {
              background-color: white !important;
            }
            .html-content-wrapper th,
            .html-content-wrapper td {
              color: #111827 !important;
              background-color: white !important;
            }
            .dark .html-content-wrapper * {
              color: #f3f4f6 !important;
            }
            .dark .html-content-wrapper table {
              background-color: #1f2937 !important;
            }
            .dark .html-content-wrapper th,
            .dark .html-content-wrapper td {
              color: #f3f4f6 !important;
              background-color: #1f2937 !important;
            }
          `}</style>
          <div 
            className="html-content-wrapper prose prose-sm dark:prose-invert max-w-none"
            dangerouslySetInnerHTML={{ __html: sanitizeHtml(processedContent) }}
          />
        </div>
      );
    }
    
    // Regular text content
    if (content.length > maxLength) {
      return content.substring(0, maxLength) + '...';
    }
    return content;
  };

  // Helper function to render a value that might be a formula
  const renderValue = (value: any, label = 'Formula') => {
    if (typeof value !== 'string') {
      return <span className="text-gray-600 dark:text-gray-400">{JSON.stringify(value)}</span>;
    }

    // Check if it's a formula (starts with @)
    if (value.startsWith('@')) {
      const displayValue = value.substring(1); // Remove @
      const isLongString = displayValue.length > 15;

      return isLongString ? (
        <button
          type="button"
          className="inline-flex items-center gap-0 rounded text-xs cursor-pointer border border-pink-300 dark:border-pink-700 hover:opacity-90 transition-opacity overflow-hidden"
          title="Click to view full formula"
          onClick={() => setFormulaDialog({ isOpen: true, formula: displayValue, title: label })}
        >
          <span className="bg-pink-200 dark:bg-pink-300 text-pink-900 dark:text-pink-950 px-1.5 py-1 font-semibold">
            fx
          </span>
          <span className="bg-pink-600 dark:bg-pink-700 text-white px-2 py-1">
            {displayValue.substring(0, 15)}...
          </span>
        </button>
      ) : (
        <code className="text-xs bg-gray-100 dark:bg-gray-800 px-1 rounded break-all">
          {displayValue}
        </code>
      );
    }

    // Regular value
    if (value.length > 120) {
      return (
        <button
          type="button"
          className="text-gray-600 dark:text-gray-400 break-all line-clamp-3 cursor-pointer text-left"
          title={value}
          onClick={() => setFormulaDialog({ isOpen: true, formula: value, title: label })}
        >
          {value}
        </button>
      );
    }

    return (
      <span className="text-gray-600 dark:text-gray-400 break-all">
        {value}
      </span>
    );
  };

  useEffect(() => {
    if (!flow) {
      setError('No flow data available');
      return;
    }

    try {
      let defSource = flow.definition;
      let parsedClientData = null;

      if (flow.clientdata) {
        parsedClientData = typeof flow.clientdata === 'string'
          ? JSON.parse(flow.clientdata)
          : flow.clientdata;
      }

      if (flow.properties?.definition) {
        defSource = flow.properties.definition;
      }

      if (parsedClientData?.properties?.definition) {
        setFlowDefinition(parsedClientData);
        setError(null);
        return;
      }

      if (!defSource) {
        // If we have the identifiers to fetch the definition, leave state alone so
        // the auto-fetch effect can load it (loading spinner will show).
        // Only surface the error when there's no way to recover.
        const flowId = (flow as any).workflowId || flow.id || flow.name;
        if (!environmentId || !flowId) {
          setError('No flow definition available');
        }
        return;
      }

      const def = typeof defSource === 'string'
        ? JSON.parse(defSource)
        : defSource;

      setFlowDefinition({
        properties: {
          definition: def,
          connectionReferences: flow.properties?.connectionReferences || parsedClientData?.properties?.connectionReferences
        }
      });
      setError(null);
    } catch (err: unknown) {
      console.error('Failed to parse flow definition:', err);
      setError('Failed to parse flow definition: ' + (err instanceof Error ? err.message : String(err)));
    }
  }, [flow, environmentId]);

  // Auto-fetch flow definition from the legacy API when it's not embedded in the flow object
  useEffect(() => {
    if (!flow || !environmentId || flowDefinition !== null || error !== null) return;

    const flowId = (flow as any).workflowId || flow.id || flow.name;
    if (!flowId) return;

    const fetchDefinition = async () => {
      try {
        const params = new URLSearchParams({
          environmentId,
          flowId: String(flowId),
        });
        const res = await fetch(`/api/power-platform/flow-definition?${params}`);
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setError(data.error || `Failed to load flow definition (${res.status})`);
          return;
        }
        const data = await res.json();
        if (data.definition) {
          setFlowDefinition({
            properties: {
              definition: data.definition,
              connectionReferences:
                data.connectionReferences || (flow as any).properties?.connectionReferences,
            },
          });
          setError(null);
        } else {
          setError('No flow definition available');
        }
      } catch (err: unknown) {
        console.error('[FlowDiagram] Failed to fetch definition:', err);
        setError('Failed to fetch flow definition: ' + (err instanceof Error ? err.message : String(err)));
      }
    };

    fetchDefinition();
  }, [flow, environmentId, flowDefinition, error]);

  // Auto-load flow runs for legacy flows
  useEffect(() => {
    if (!isLegacy || !flow || !environmentId) return;

    const loadFlowRuns = async () => {
      setFlowRuns({ loading: true, runs: [], error: null });
      try {
        const workflowId = (flow.workflowId || flow.name) as string | undefined;
        if (!workflowId) {
          setFlowRuns({ loading: false, runs: [], error: null });
          return;
        }

        const response = await fetch(`/api/power-platform/flow-runs?environmentId=${encodeURIComponent(environmentId)}&workflowId=${encodeURIComponent(workflowId)}`);
        const data = await response.json();

        if (!response.ok) {
          setFlowRuns({ loading: false, runs: [], error: data.error || 'Failed to fetch flow runs' });
          return;
        }

        const runs = Array.isArray(data?.value) ? data.value : [];
        setFlowRuns({ loading: false, runs, error: null });
      } catch (e: unknown) {
        setFlowRuns({ loading: false, runs: [], error: e instanceof Error ? e.message : String(e) });
      }
    };

    loadFlowRuns();
  }, [isLegacy, flow, environmentId]);

  // Sort actions by their dependencies (runAfter) to show in execution order
  const sortActionsByDependencies = (actions: any): any[] => {
    const actionEntries = Object.entries(actions);
    const sorted = [];
    const processed = new Set();
    
    // Find actions with no dependencies (or empty runAfter)
    const findNext = () => {
      return actionEntries.find(([name, action]: [string, any]) => {
        if (processed.has(name)) return false;
        
        // No runAfter means it runs right after the trigger
        if (!action.runAfter || Object.keys(action.runAfter).length === 0) {
          return true;
        }
        
        // All dependencies must be processed
        const dependencies = Object.keys(action.runAfter);
        return dependencies.every(dep => processed.has(dep));
      });
    };
    
    // Repeatedly find and process the next action
    let next;
    while ((next = findNext())) {
      const [name, action] = next;
      sorted.push([name, action]);
      processed.add(name);
    }
    
    // Add any remaining actions that weren't processed (circular dependencies, etc.)
    actionEntries.forEach(([name, action]) => {
      if (!processed.has(name)) {
        sorted.push([name, action]);
      }
    });
    
    return sorted;
  };

  const renderTrigger = (trigger: any, triggerName: any): any => {
    // Get display name - check multiple locations and replace underscores with spaces
    const displayName = (trigger.metadata?.title
      || trigger.metadata?.summary  
      || trigger.description
      || trigger.inputs?.schema?.title
      || trigger.inputs?.schema?.description
      || triggerName).replace(/_/g, ' ');
    
    const triggerPath = `trigger/${triggerName}`;
    const isTriggerSelected = selectedAction?.path === triggerPath;

    const handleTriggerClick = () => {
      if (isTriggerSelected) {
        setSelectedAction(null);
      } else {
        setSelectedAction({ action: trigger, name: triggerName, path: triggerPath, displayName });
        setDetailTab('parameters');
      }
    };

    return (
      <div key={triggerName} className="flex flex-col items-center">
        {/* Trigger card */}
        <button
          type="button"
          className={`bg-white dark:bg-neutral-800 border rounded-lg shadow-sm w-80 overflow-hidden cursor-pointer transition-all select-none text-left ${
            isTriggerSelected
              ? 'border-blue-500 ring-2 ring-blue-500/20 shadow-md shadow-blue-100 dark:shadow-blue-900/20'
              : 'border-gray-200 dark:border-neutral-700 hover:border-blue-300 dark:hover:border-blue-600 hover:shadow-md'
          }`}
          onClick={handleTriggerClick}
        >
          <div className="flex items-center gap-3 p-3">
            {/* Trigger icon */}
            <div className="w-8 h-8 rounded flex items-center justify-center bg-blue-500 flex-shrink-0">
              <svg className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            </div>
            {/* Name */}
            <span className="flex-1 text-sm font-semibold text-gray-900 dark:text-gray-100 leading-tight">{displayName}</span>
            {/* Arrow icon */}
            <svg className="w-4 h-4 text-gray-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </div>
        </button>
        {renderConnector()}
      </div>
    );
  };

  const renderAction = (action: any, actionName: any, depth = 0, isFirstAction = false, actionPath = '') => {
    // Debug log to see what actions are being rendered
    if (!action || !action.type) {
      console.warn(`[FlowDiagram] Action missing or has no type:`, { actionName, action, depth });
      return null;
    }
    
    // Debug: Log inputs for Query type actions (removed for production)
    
    // Debug: Log inputs for SetVariable actions (removed for production) (removed for production)
    
    // Debug: Log inputs for Compose actions (removed for production) (removed for production)
    
    // Get display name from multiple possible properties and replace underscores with spaces
    const displayName = (action.description 
      || action.metadata?.summary
      || action.metadata?.title
      || actionName).replace(/_/g, ' ');
    
    // Get color scheme based on action type
    const colors = getColorForType(action.type);
    
    // Special rendering for Foreach loops
    if (action.type?.toLowerCase() === 'foreach' && action.actions) {
      const actionId = actionPath || actionName;
      const isExpanded = expandedActions.has(actionId);
      return (
        <div key={actionName} className="relative">
          {/* Connector */}
          {depth === 0 && !isFirstAction && renderConnector()}

          {/* ForEach container */}
          <div className="border border-gray-200 dark:border-gray-700 rounded-lg shadow-sm overflow-visible inline-flex flex-col w-auto">
            {/* Dark header — click to expand/collapse */}
            <button
              type="button"
              className="w-full text-left bg-gray-600 dark:bg-gray-700 px-4 py-2.5 flex items-center gap-2 cursor-pointer select-none hover:bg-gray-500 dark:hover:bg-gray-600 transition-colors"
              aria-expanded={isExpanded}
              onClick={(e) => { toggleContainer(e, actionId); setSelectedAction({ action, name: actionName, path: actionId, displayName }); setDetailTab('parameters'); }}
            >
              <svg className="w-4 h-4 text-gray-200 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              <span className="text-white font-semibold text-sm flex-1">{displayName}</span>
              <svg className={`w-4 h-4 text-gray-300 flex-shrink-0 transition-transform ${isExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {/* Content — shown only when expanded */}
            {isExpanded && (
              <div className="p-4 bg-gray-50 dark:bg-gray-900/30 flex flex-col items-center min-w-72">
                {action.foreach && (
                  <div className="text-xs text-gray-500 dark:text-gray-400 mb-3 w-full text-center">
                    {(() => {
                      const raw = String(action.foreach)
                      const preview = raw.length > 60 ? raw.substring(0, 60) + '…' : raw
                      return (
                        <button
                          type="button"
                          className="inline-flex items-center gap-0 rounded text-xs cursor-pointer border border-pink-300 dark:border-pink-700 hover:opacity-90 transition-opacity overflow-hidden"
                          title={raw}
                          onClick={() => setFormulaDialog({ isOpen: true, formula: raw, title: 'For each' })}
                        >
                          <span className="bg-pink-200 dark:bg-pink-300 text-pink-900 dark:text-pink-950 px-1.5 py-1 font-semibold">fx</span>
                          <span className="bg-pink-600 dark:bg-pink-700 text-white px-2 py-1">{preview}</span>
                        </button>
                      )
                    })()}
                  </div>
                )}
                {Object.entries(action.actions).map(([nestedName, nestedAction], idx) => (
                  <div key={nestedName} className="flex flex-col items-center overflow-visible">
                    {idx > 0 && renderConnector()}
                    {renderAction(nestedAction, nestedName, depth + 1, idx === 0, `${actionId}/${nestedName}`)}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      );
    }
    
    // Special rendering for Scope
    if (action.type?.toLowerCase() === 'scope' && action.actions) {
      const actionId = actionPath || actionName;
      const isExpanded = expandedActions.has(actionId);
      return (
        <div key={actionName} className="relative">
          {/* Connector */}
          {depth === 0 && !isFirstAction && renderConnector()}

          <div className="border border-gray-200 dark:border-gray-700 rounded-lg shadow-sm overflow-visible inline-flex flex-col w-auto">
            {/* Dark header — click to expand/collapse */}
            <button
              type="button"
              className="w-full text-left bg-gray-600 dark:bg-gray-700 px-4 py-2.5 flex items-center gap-2 cursor-pointer select-none hover:bg-gray-500 dark:hover:bg-gray-600 transition-colors"
              aria-expanded={isExpanded}
              onClick={(e) => { toggleContainer(e, actionId); setSelectedAction({ action, name: actionName, path: actionId, displayName }); setDetailTab('parameters'); }}
            >
              <svg className="w-4 h-4 text-gray-200 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              <span className="text-white font-semibold text-sm flex-1">{displayName}</span>
              <svg className={`w-4 h-4 text-gray-300 flex-shrink-0 transition-transform ${isExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {/* Nested actions inside Scope — shown only when expanded */}
            {isExpanded && (
              <div className="p-4 bg-gray-50 dark:bg-gray-900/30 flex flex-col items-center min-w-72">
                {Object.entries(action.actions).map(([nestedName, nestedAction], idx) => (
                  <div key={nestedName} className="flex flex-col items-center overflow-visible">
                    {idx > 0 && renderConnector()}
                    {renderAction(nestedAction, nestedName, depth + 1, idx === 0, `${actionId}/${nestedName}`)}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      );
    }
    
    // Special rendering for Condition (If/Else)
    if (action.type?.toLowerCase() === 'if' && (action.actions || action.else)) {
      const actionId = actionPath || actionName;
      const isExpanded = expandedActions.has(actionId);
      return (
        <div key={actionName} className="relative">
          {/* Connector */}
          {depth === 0 && !isFirstAction && renderConnector()}

          {/* Condition container */}
          <div className="border border-gray-200 dark:border-gray-700 rounded-lg shadow-sm overflow-visible inline-flex flex-col w-auto">
            {/* Dark gray header — click to expand/collapse */}
            <button
              type="button"
              className="w-full text-left bg-gray-700 dark:bg-gray-900 px-4 py-2.5 flex items-center gap-2 cursor-pointer select-none hover:bg-gray-600 dark:hover:bg-gray-800 transition-colors"
              aria-expanded={isExpanded}
              onClick={(e) => { toggleContainer(e, actionId); setSelectedAction({ action, name: actionName, path: actionId, displayName }); setDetailTab('parameters'); }}
            >
              <svg className="w-4 h-4 text-gray-300 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
              </svg>
              <span className="text-white font-semibold text-sm flex-1">{displayName}</span>
              <svg className={`w-4 h-4 text-gray-300 flex-shrink-0 transition-transform ${isExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {/* Show condition expression if available — only when expanded */}
            {isExpanded && action.expression && (
              <div className="px-4 py-2 bg-gray-50 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 text-xs text-gray-600 dark:text-gray-400 flex justify-center">
                {(() => {
                  const raw = typeof action.expression === 'string'
                    ? action.expression
                    : JSON.stringify(action.expression)
                  const preview = raw.length > 60 ? raw.substring(0, 60) + '…' : raw
                  return (
                    <button
                      type="button"
                      className="inline-flex items-center gap-0 rounded text-xs cursor-pointer border border-pink-300 dark:border-pink-700 hover:opacity-90 transition-opacity overflow-hidden"
                      title={raw}
                      onClick={() => setFormulaDialog({ isOpen: true, formula: raw, title: 'Condition' })}
                    >
                      <span className="bg-pink-200 dark:bg-pink-300 text-pink-900 dark:text-pink-950 px-1.5 py-1 font-semibold">
                        fx
                      </span>
                      <span className="bg-pink-600 dark:bg-pink-700 text-white px-2 py-1">
                        {preview}
                      </span>
                    </button>
                  )
                })()}
              </div>
            )}

            {/* True and False branches side by side — only when expanded */}
            {isExpanded && (<div className="flex divide-x divide-gray-200 dark:divide-gray-700">
              {/* True branch */}
              <div className="flex flex-col flex-shrink-0 min-w-72">
                <div className="bg-green-600 dark:bg-green-700 px-4 py-2 flex items-center gap-2">
                  <svg className="w-4 h-4 text-green-200 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                  <span className="text-white font-semibold text-sm flex-1">True</span>
                  <svg className="w-4 h-4 text-green-200 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 15l7-7 7 7" />
                  </svg>
                </div>
                <div className="p-4 bg-gray-50 dark:bg-gray-900/30 flex flex-col items-center flex-1">
                  {action.actions && Object.keys(action.actions).length > 0 ? (
                    Object.entries(action.actions).map(([trueName, trueAction], idx) => (
                      <div key={trueName} className="flex flex-col items-center overflow-visible">
                        {idx > 0 && renderConnector()}
                        {renderAction(trueAction, trueName, depth + 1, idx === 0, `${actionPath}/${actionName}/true/${trueName}`)}
                      </div>
                    ))
                  ) : (
                    <div className="text-center text-gray-400 dark:text-gray-500 text-xs py-4">0 Actions</div>
                  )}
                </div>
              </div>

              {/* False branch */}
              <div className="flex flex-col flex-shrink-0 min-w-72">
                <div className="bg-red-600 dark:bg-red-700 px-4 py-2 flex items-center gap-2">
                  <span className="text-white font-semibold text-sm flex-1">False</span>
                  <svg className="w-4 h-4 text-red-200 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </div>
                <div className="p-4 bg-gray-50 dark:bg-gray-900/30 flex flex-col items-center flex-1">
                  {action.else?.actions && Object.keys(action.else.actions).length > 0 ? (
                    Object.entries(action.else.actions).map(([falseName, falseAction], idx) => (
                      <div key={falseName} className="flex flex-col items-center overflow-visible">
                        {idx > 0 && renderConnector()}
                        {renderAction(falseAction, falseName, depth + 1, idx === 0, `${actionPath}/${actionName}/false/${falseName}`)}
                      </div>
                    ))
                  ) : (
                    <div className="text-center text-gray-400 dark:text-gray-500 text-xs py-4">0 Actions</div>
                  )}
                </div>
              </div>
            </div>)}
          </div>
        </div>
      );
    }
    
    // Special rendering for Switch
    if (action.type?.toLowerCase() === 'switch' && action.cases) {
      // Get all cases including default
      const cases = Object.entries(action.cases || {});
      const hasDefault = action.default?.actions && Object.keys(action.default.actions).length > 0;
      const actionId = actionPath || actionName;
      const isExpanded = expandedActions.has(actionId);

      // Distinct header colors for switch cases
      const caseHeaderColors = [
        'bg-blue-600 dark:bg-blue-700',
        'bg-portal-accent-purple-solid',
        'bg-portal-accent-teal-solid ',
        'bg-pink-600 dark:bg-pink-700',
        'bg-orange-500 dark:bg-orange-600',
      ];

      return (
        <div key={actionName} className="relative">
          {/* Connector */}
          {depth === 0 && !isFirstAction && renderConnector()}

          {/* Switch container */}
          <div className="border border-gray-200 dark:border-gray-700 rounded-lg shadow-sm overflow-visible inline-flex flex-col w-auto">
            {/* Dark header — click to expand/collapse */}
            <button
              type="button"
              className="w-full text-left bg-gray-700 dark:bg-gray-900 px-4 py-2.5 flex items-center gap-2 cursor-pointer select-none hover:bg-gray-600 dark:hover:bg-gray-800 transition-colors"
              aria-expanded={isExpanded}
              onClick={(e) => { toggleContainer(e, actionId); setSelectedAction({ action, name: actionName, path: actionId, displayName }); setDetailTab('parameters'); }}
            >
              <svg className="w-4 h-4 text-gray-300 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
              </svg>
              <span className="text-white font-semibold text-sm flex-1">{displayName}</span>
              <svg className={`w-4 h-4 text-gray-300 flex-shrink-0 transition-transform ${isExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {/* Show switch expression if available — only when expanded */}
            {isExpanded && action.expression && (
              <div className="px-4 py-2 bg-gray-50 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 text-xs text-gray-600 dark:text-gray-400 text-center">
                {(() => {
                  const raw = typeof action.expression === 'string'
                    ? action.expression
                    : JSON.stringify(action.expression)
                  const preview = raw.length > 60 ? raw.substring(0, 60) + '…' : raw
                  return (
                    <button
                      type="button"
                      className="inline-flex items-center gap-0 rounded text-xs cursor-pointer border border-pink-300 dark:border-pink-700 hover:opacity-90 transition-opacity overflow-hidden"
                      title={raw}
                      onClick={() => setFormulaDialog({ isOpen: true, formula: raw, title: 'Switch expression' })}
                    >
                      <span className="bg-pink-200 dark:bg-pink-300 text-pink-900 dark:text-pink-950 px-1.5 py-1 font-semibold">fx</span>
                      <span className="bg-pink-600 dark:bg-pink-700 text-white px-2 py-1">{preview}</span>
                    </button>
                  )
                })()}
              </div>
            )}

            {/* Cases side by side — only when expanded */}
            {isExpanded && (<div className="flex divide-x divide-gray-200 dark:divide-gray-700">
              {cases.map(([caseName, caseData]: [string, any], idx: number) => (
                <div key={caseName} className="flex flex-col flex-shrink-0 min-w-72">
                  <div className={`${caseHeaderColors[idx % caseHeaderColors.length]} px-4 py-2 flex items-center gap-2`}>
                    <span className="text-white font-semibold text-sm flex-1 break-words">Case: {caseData.case || caseName}</span>
                    <svg className="w-4 h-4 text-white/70 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 15l7-7 7 7" />
                    </svg>
                  </div>
                  <div className="p-4 bg-gray-50 dark:bg-gray-900/30 flex flex-col items-center flex-1">
                    {caseData.actions && Object.keys(caseData.actions).length > 0 ? (
                      Object.entries(caseData.actions).map(([aName, aData], aIdx) => (
                        <div key={aName} className="flex flex-col items-center overflow-visible">
                          {aIdx > 0 && renderConnector()}
                          {renderAction(aData, aName, depth + 1, aIdx === 0, `${actionPath}/${actionName}/case/${caseName}/${aName}`)}
                        </div>
                      ))
                    ) : (
                      <div className="text-center text-gray-400 dark:text-gray-500 text-xs py-4">0 Actions</div>
                    )}
                  </div>
                </div>
              ))}

              {/* Default case */}
              {hasDefault && (
                <div className="flex flex-col flex-shrink-0 min-w-72">
                  <div className="bg-gray-500 dark:bg-gray-600 px-4 py-2 flex items-center gap-2">
                    <span className="text-white font-semibold text-sm flex-1">Default</span>
                    <svg className="w-4 h-4 text-white/70 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 15l7-7 7 7" />
                    </svg>
                  </div>
                  <div className="p-4 bg-gray-50 dark:bg-gray-900/30 flex flex-col items-center flex-1">
                    {Object.entries(action.default.actions).map(([dName, dAction], idx) => (
                      <div key={dName} className="flex flex-col items-center overflow-visible">
                        {idx > 0 && renderConnector()}
                        {renderAction(dAction, dName, depth + 1, idx === 0, `${actionPath}/${actionName}/default/${dName}`)}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>)}
          </div>
        </div>
      );
    }
    
    // Standard action rendering (for all other types)
    // Determine icon for the card
    const connectorInfo = action.inputs?.host?.connectionName
      ? getConnectorInfo(String(action.inputs.host.connectionName))
      : { name: '', icon: null };

    // Standard action — compact card that opens detail panel on click
    const actionId = actionPath || actionName;
    const isSelected = selectedAction?.path === actionId;

    const handleActionClick = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (isSelected) {
        setSelectedAction(null);
      } else {
        setSelectedAction({ action, name: actionName, path: actionId, displayName });
        setDetailTab('parameters');
      }
    };

    return (
      <div key={actionName} className="relative w-80">
        {/* Connector - show for depth-0 actions except the first */}
        {depth === 0 && !isFirstAction && renderConnector()}

        {/* Card */}
        <button
          type="button"
          className={`w-full text-left bg-white dark:bg-neutral-800 border rounded-lg shadow-sm overflow-hidden cursor-pointer transition-all select-none ${
            isSelected
              ? 'border-blue-500 ring-2 ring-blue-500/20 shadow-md shadow-blue-100 dark:shadow-blue-900/20'
              : 'border-gray-200 dark:border-neutral-700 hover:border-blue-300 dark:hover:border-blue-600 hover:shadow-md'
          }`}
          onClick={handleActionClick}
        >
          <div className="flex items-center gap-3 p-3">
            {/* Icon */}
            {connectorInfo.icon ? (
              <img
                src={connectorInfo.icon as string}
                alt={connectorInfo.name}
                className="w-8 h-8 rounded flex-shrink-0 object-contain"
                onError={(e: React.SyntheticEvent<HTMLImageElement>) => { (e.target as HTMLImageElement).style.display = 'none' }}
              />
            ) : (
              <div
                className="w-8 h-8 rounded flex items-center justify-center flex-shrink-0"
                style={{ backgroundColor: colors.borderColor }}
              >
                <span className="text-white text-xs font-bold">
                  {displayName.substring(0, 2).toUpperCase()}
                </span>
              </div>
            )}
            {/* Name */}
            <span className="flex-1 text-sm font-semibold text-gray-900 dark:text-gray-100 leading-tight min-w-0 break-words">
              {displayName}
            </span>
            {/* Arrow icon */}
            <svg className="w-4 h-4 text-gray-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </div>
        </button>
      </div>
    );
  };

  const renderParametersTab = (action: any) => {
    const items: { label: string; content: React.ReactNode }[] = [];

    if (action.inputs?.host?.operationId) {
      items.push({ label: 'Operation ID', content: <span className="font-mono text-xs break-all">{String(action.inputs.host.operationId)}</span> });
    }
    if (action.inputs?.uri) {
      items.push({ label: 'URI', content: <div className="font-mono text-xs break-all">{renderValue(action.inputs.uri, 'URI')}</div> });
    }
    if (action.inputs?.method) {
      items.push({ label: 'Method', content: (
        <span className="inline-block px-2 py-0.5 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 font-mono text-xs rounded uppercase">
          {String(action.inputs.method)}
        </span>
      )});
    }
    if (action.inputs?.headers && Object.keys(action.inputs.headers).length > 0) {
      items.push({ label: 'Headers', content: (
        <div className="space-y-1.5">
          {Object.entries(action.inputs.headers).map(([k, v]) => (
            <div key={k} className="flex items-start gap-2">
              <span className="text-xs font-medium text-gray-600 dark:text-gray-300 min-w-[90px] flex-shrink-0 bg-gray-100 dark:bg-neutral-800 px-2 py-1 rounded truncate">{k}</span>
              <div className="text-xs flex-1 break-all mt-1">{renderValue(v as any, k)}</div>
            </div>
          ))}
        </div>
      )});
    }
    if (action.inputs?.queries && Object.keys(action.inputs.queries).length > 0) {
      items.push({ label: 'Queries', content: (
        <div className="space-y-1.5">
          {Object.entries(action.inputs.queries).map(([k, v]) => (
            <div key={k} className="flex items-start gap-2">
              <span className="text-xs font-medium text-gray-600 dark:text-gray-300 min-w-[90px] flex-shrink-0 bg-gray-100 dark:bg-neutral-800 px-2 py-1 rounded truncate">{k}</span>
              <div className="text-xs flex-1 break-all mt-1">{renderValue(v as any, k)}</div>
            </div>
          ))}
        </div>
      )});
    }
    if (action.inputs?.body !== undefined) {
      const bodyVal = action.inputs.body;
      const bodyStr = typeof bodyVal === 'string' ? bodyVal : JSON.stringify(bodyVal, null, 2);
      items.push({ label: 'Body', content: isHtmlContent(bodyStr)
        ? renderContent(bodyStr)
        : <div className="text-xs">{renderValue(bodyStr, 'Body')}</div>
      });
    }
    if (action.inputs?.authentication) {
      const auth = action.inputs.authentication;
      items.push({ label: 'Authentication', content: (
        <div className="space-y-1 text-xs">
          {auth.type && <div><span className="font-medium text-gray-600 dark:text-gray-300">Type: </span>{String(auth.type)}</div>}
          {auth.identity && <div><span className="font-medium text-gray-600 dark:text-gray-300">Identity: </span>{String(auth.identity)}</div>}
          {auth.audience && <div><span className="font-medium text-gray-600 dark:text-gray-300">Audience: </span>{renderValue(String(auth.audience), 'Audience')}</div>}
        </div>
      )});
    }
    if (action.inputs?.parameters && Object.keys(action.inputs.parameters).length > 0) {
      items.push({ label: 'Parameters', content: (
        <div className="space-y-1.5">
          {Object.entries(action.inputs.parameters).map(([key, value]) => {
            const displayKey = key.includes('/') ? key.split('/').pop()! : key;
            let finalDisplayKey = displayKey;
            if (displayKey === 'entityName') finalDisplayKey = 'Table Name';
            else if (displayKey === 'recordId') finalDisplayKey = 'Row ID';
            else if (displayKey === '$select') finalDisplayKey = 'Select columns';
            const isHtml = typeof value === 'string' && isHtmlContent(value as string);
            return (
              <div key={key} className="flex items-start gap-2">
                <span className="text-xs font-medium text-gray-600 dark:text-gray-300 min-w-[90px] flex-shrink-0 bg-gray-100 dark:bg-neutral-800 px-2 py-1 rounded truncate">{finalDisplayKey}</span>
                <div className="text-xs flex-1 break-all mt-1">
                  {isHtml ? renderContent(value, 100) : renderValue(value as any, finalDisplayKey)}
                </div>
              </div>
            );
          })}
        </div>
      )});
    }
    if (action.inputs?.schema) {
      items.push({ label: 'Schema', content: (
        <pre className="text-xs bg-gray-50 dark:bg-neutral-800 p-2 rounded font-mono overflow-auto max-h-40 whitespace-pre-wrap">
          {JSON.stringify(action.inputs.schema, null, 2)}
        </pre>
      )});
    }
    // Variable actions
    if (action.inputs?.name !== undefined && !action.inputs?.host) {
      items.push({ label: 'Variable', content: <span className="text-sm font-mono">{String(action.inputs.name)}</span> });
    }
    if (action.inputs?.value !== undefined) {
      items.push({ label: 'Value', content: <div className="text-xs">{renderValue(action.inputs.value, 'Value')}</div> });
    }
    // Query actions
    if (action.inputs?.from) {
      items.push({ label: 'From', content: <div className="text-xs">{renderValue(String(action.inputs.from), 'From')}</div> });
    }
    if (action.inputs?.where) {
      items.push({ label: 'Where', content: <div className="text-xs">{renderValue(String(action.inputs.where), 'Where')}</div> });
    }
    if (action.inputs?.query) {
      items.push({ label: 'Query', content: (
        <pre className="text-xs bg-gray-50 dark:bg-neutral-800 p-2 rounded font-mono overflow-auto max-h-40 whitespace-pre-wrap">
          {typeof action.inputs.query === 'string' ? action.inputs.query : JSON.stringify(action.inputs.query, null, 2)}
        </pre>
      )});
    }
    // Expression / Compose
    if (action.type?.toLowerCase() === 'expression' || action.type?.toLowerCase() === 'compose') {
      const inputs = action.inputs?.expression ?? (action.inputs && typeof action.inputs === 'object' && !action.inputs.host ? action.inputs : undefined) ?? (typeof action.inputs === 'string' ? action.inputs : undefined);
      if (inputs !== undefined) {
        items.push({ label: 'Inputs', content: <div className="text-xs">{renderValue(inputs, 'Inputs')}</div> });
      }
    }
    // Generic expression (not condition)
    if (action.expression && action.type?.toLowerCase() !== 'if') {
      items.push({ label: 'Expression', content: <div className="text-xs">{renderValue(typeof action.expression === 'string' ? action.expression : JSON.stringify(action.expression), 'Expression')}</div> });
    }
    // Condition expression
    if (action.type?.toLowerCase() === 'if' && action.expression) {
      items.push({ label: 'Condition', content: <div className="text-xs">{renderValue(typeof action.expression === 'string' ? action.expression : JSON.stringify(action.expression), 'Condition')}</div> });
    }
    // For each
    if (action.foreach) {
      items.push({ label: 'For each', content: <div className="text-xs">{renderValue(String(action.foreach), 'For each')}</div> });
    }
    // Switch expression
    if (action.type?.toLowerCase() === 'switch' && action.expression) {
      items.push({ label: 'Expression', content: <div className="text-xs">{renderValue(typeof action.expression === 'string' ? action.expression : JSON.stringify(action.expression), 'Expression')}</div> });
    }
    // Recurrence (trigger)
    if (action.recurrence) {
      items.push({ label: 'Recurrence', content: (
        <div className="text-xs space-y-1">
          {action.recurrence.frequency && <div><span className="font-medium text-gray-600 dark:text-gray-300">Frequency: </span>{String(action.recurrence.frequency)}</div>}
          {action.recurrence.interval && <div><span className="font-medium text-gray-600 dark:text-gray-300">Interval: </span>{String(action.recurrence.interval)}</div>}
          {action.recurrence.timeZone && <div><span className="font-medium text-gray-600 dark:text-gray-300">Time zone: </span>{String(action.recurrence.timeZone)}</div>}
        </div>
      )});
    }
    // Limit
    if (action.limit) {
      items.push({ label: 'Limit', content: <span className="text-xs font-mono">{JSON.stringify(action.limit)}</span> });
    }

    if (items.length === 0) {
      return <p className="text-sm text-gray-400 dark:text-gray-500 italic">No parameters configured.</p>;
    }

    return (
      <div className="space-y-5">
        {items.map(({ label, content }) => (
          <div key={label}>
            <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1.5">{label}</label>
            <div>{content}</div>
          </div>
        ))}
      </div>
    );
  };

  const renderSettingsTab = (action: any) => {
    const items: { label: string; content: React.ReactNode }[] = [];

    if (action.runAfter && Object.keys(action.runAfter).length > 0) {
      items.push({ label: 'Run after', content: (
        <div className="space-y-1">
          {Object.entries(action.runAfter).map(([dep, statuses]) => (
            <div key={dep} className="flex items-center gap-2 text-xs">
              <span className="font-medium text-gray-700 dark:text-gray-300">{dep.replace(/_/g, ' ')}</span>
              <span className="text-gray-400">→</span>
              <span className="text-gray-500 dark:text-gray-400">{Array.isArray(statuses) ? (statuses as string[]).join(', ') : String(statuses)}</span>
            </div>
          ))}
        </div>
      )});
    }
    if (action.operationOptions) {
      items.push({ label: 'Operation options', content: <span className="text-xs font-mono">{String(action.operationOptions)}</span> });
    }
    if (action.runtimeConfiguration) {
      items.push({ label: 'Runtime configuration', content: (
        <pre className="text-xs bg-gray-50 dark:bg-neutral-800 p-2 rounded font-mono overflow-auto max-h-32 whitespace-pre-wrap">
          {JSON.stringify(action.runtimeConfiguration, null, 2)}
        </pre>
      )});
    }
    if (action.trackedProperties) {
      items.push({ label: 'Tracked properties', content: (
        <pre className="text-xs bg-gray-50 dark:bg-neutral-800 p-2 rounded font-mono overflow-auto max-h-32 whitespace-pre-wrap">
          {JSON.stringify(action.trackedProperties, null, 2)}
        </pre>
      )});
    }

    if (items.length === 0) {
      return <p className="text-sm text-gray-400 dark:text-gray-500 italic">No settings configured.</p>;
    }

    return (
      <div className="space-y-5">
        {items.map(({ label, content }) => (
          <div key={label}>
            <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1.5">{label}</label>
            <div>{content}</div>
          </div>
        ))}
      </div>
    );
  };

  const renderAboutTab = (action: any) => (
    <div className="space-y-5">
      <div>
        <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1.5">Action type</label>
        <span className="text-sm font-mono text-gray-800 dark:text-gray-200">{action.type || 'Unknown'}</span>
      </div>
      {action.description && (
        <div>
          <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1.5">Description</label>
          <p className="text-sm text-gray-700 dark:text-gray-300">{action.description}</p>
        </div>
      )}
      {action.metadata && (
        <div>
          <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1.5">Metadata</label>
          <pre className="text-xs bg-gray-50 dark:bg-neutral-800 p-2 rounded font-mono overflow-auto max-h-48 whitespace-pre-wrap">
            {JSON.stringify(action.metadata, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );

  const renderDetailPanel = () => {
    if (!selectedAction) return null;
    const { action, displayName } = selectedAction;
    const colors = getColorForType(action.type);
    const connectorInfo = action.inputs?.host?.connectionName
      ? getConnectorInfo(String(action.inputs.host.connectionName))
      : { name: '', icon: null };

    return (
      <div className="w-[360px] flex-shrink-0 border-l border-gray-200 dark:border-neutral-700 flex flex-col bg-white dark:bg-neutral-900">
        {/* Panel header */}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-gray-200 dark:border-neutral-700">
          {connectorInfo.icon ? (
            <img
              src={connectorInfo.icon as string}
              alt={connectorInfo.name}
              className="w-9 h-9 rounded flex-shrink-0 object-contain"
              onError={(e: React.SyntheticEvent<HTMLImageElement>) => { (e.target as HTMLImageElement).style.display = 'none' }}
            />
          ) : (
            <div
              className="w-9 h-9 rounded flex items-center justify-center flex-shrink-0"
              style={{ backgroundColor: colors.borderColor }}
            >
              <span className="text-white text-sm font-bold">{displayName.substring(0, 2).toUpperCase()}</span>
            </div>
          )}
          <div className="flex-1 min-w-0">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">{displayName}</h3>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 truncate">{action.type}</p>
          </div>
          <button
            type="button"
            onClick={() => setSelectedAction(null)}
            className="flex-shrink-0 w-7 h-7 flex items-center justify-center rounded text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-neutral-800 transition-colors"
            aria-label="Close panel"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-gray-200 dark:border-neutral-700 bg-gray-50 dark:bg-neutral-950">
          {(['parameters', 'settings', 'about'] as const).map(tab => (
            <button
              key={tab}
              type="button"
              className={`px-4 py-2.5 text-xs font-medium capitalize transition-colors border-b-2 -mb-px ${
                detailTab === tab
                  ? 'border-blue-500 text-blue-600 dark:text-blue-400 bg-white dark:bg-neutral-900'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
              }`}
              onClick={() => setDetailTab(tab)}
            >
              {tab.charAt(0).toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="flex-1 overflow-y-auto p-4">
          {detailTab === 'parameters' && renderParametersTab(action)}
          {detailTab === 'settings' && renderSettingsTab(action)}
          {detailTab === 'about' && renderAboutTab(action)}
        </div>
      </div>
    );
  };

  const renderConnectionReferences = (connectionRefs: any) => {
    if (!connectionRefs || Object.keys(connectionRefs).length === 0) return null;

    return (
      <div className="mb-6">
        <h3 className="font-semibold text-gray-900 dark:text-gray-100 mb-3">Connections</h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 gap-2">
          {Object.entries(connectionRefs).map(([name, ref]: [string, any]) => {
            // Get connector info (name and icon) based on the connection ID
            const connectorInfo = getConnectorInfo(name);
            // Prefer the human-friendly display name from the connectors list; fall back to the API name or raw key
            const displayName = connectorInfo.name !== name ? connectorInfo.name : (ref.api?.name || name);
            
            return (
              <div key={name} className="bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded p-3">
                <div className="flex flex-col items-center gap-2">
                  {connectorInfo.icon ? (
                    <img 
                      src={connectorInfo.icon as string | undefined} 
                      alt={displayName}
                      className="w-8 h-8 flex-shrink-0 object-contain"
                      onError={(e: React.SyntheticEvent<HTMLImageElement>) => { (e.target as HTMLImageElement).style.display = 'none' }}
                    />
                  ) : (
                    <div className="w-8 h-8 flex items-center justify-center border border-gray-300 dark:border-gray-600 rounded">
                      <span className="text-gray-600 dark:text-gray-300 text-xs font-bold">
                        {displayName.substring(0, 2).toUpperCase()}
                      </span>
                    </div>
                  )}
                  <div className="font-medium text-gray-900 dark:text-gray-100 text-xs text-center break-words w-full">
                    {displayName}
                  </div>
                  {(ref.source === 'Invoker' || ref.source === 'Embedded') && (
                    <p className="text-xs text-center text-[var(--foreground)]">
                      {ref.source === 'Invoker' ? 'Provided by run-only user' : 'Uses configured connection'}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  if (!flow) return null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent size="full" showClose={false} unstyled aria-describedby={undefined} className="w-full max-w-[98vw] h-auto max-h-[calc(95vh-50px)] mt-[50px] rounded-lg bg-white dark:bg-neutral-900 shadow-xl flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-neutral-800 bg-gray-50 dark:bg-neutral-950">
          <div>
            <DialogTitle className="text-xl font-semibold text-gray-900 dark:text-gray-100">
              {flow.name}
            </DialogTitle>
            {flow.description && (
              <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                {flow.description}
              </p>
            )}
          </div>
          <div className="flex gap-2">
            {!isLegacy && onStartAiChat && (
              <button
                type="button"
                className="portal-btn portal-btn-success"
                onClick={() => onStartAiChat(buildAiChatFlow())}
                disabled={!flowDefinition}
              >
                Chat about Flow
              </button>
            )}
            {!isLegacy && onViewFlowRuns && (
              <button
                type="button"
                className="portal-btn portal-btn-success"
                onClick={() => onViewFlowRuns(flow)}
              >
                View Flow Runs
              </button>
            )}
            {!isLegacy && onShare && (
              <button
                type="button"
                className="portal-btn portal-btn-success"
                onClick={() => onShare(flow)}
              >
                Share
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                className="portal-btn portal-btn-danger"
                onClick={() => onDelete(flow)}
              >
                Delete
              </button>
            )}
            <button
              type="button"
              className="portal-btn portal-btn-success"
              onClick={onClose}
              aria-label="Close"
            >
              Close
            </button>
          </div>
        </div>

        {/* Body — flow canvas + detail panel */}
        <div className="flex-1 overflow-hidden flex min-h-0">
          {/* Flow canvas */}
          <div
            ref={contentRef}
            className="flex-1 overflow-x-auto overflow-y-auto p-6 bg-gray-50 dark:bg-neutral-950"
            style={{ cursor: isPanning ? 'grabbing' : 'grab' }}
            onMouseDown={handlePanStart}
            onMouseMove={handlePanMove}
            onMouseUp={handlePanEnd}
            onMouseLeave={handlePanEnd}
          >
          {error && error !== 'No flow definition available' && (
            <div className="p-4 bg-red-50 dark:bg-red-900/30 border border-red-300 dark:border-red-700 rounded text-red-800 dark:text-red-200">
              {error}
            </div>
          )}

          {/* Legacy Flow Runs Display */}
          {isLegacy && (
            <div className="mb-6">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">Flow Runs (Past 28 Days)</h3>
              
              {flowRuns.loading && (
                <div className="flex items-center justify-center py-12">
                  <svg className="animate-spin h-8 w-8 text-blue-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  <span className="ml-3 text-gray-600 dark:text-gray-400">Loading flow runs...</span>
                </div>
              )}

              {flowRuns.error && (
                <div className="p-4 bg-red-50 dark:bg-red-900/30 border border-red-300 dark:border-red-700 rounded text-red-800 dark:text-red-200">
                  {flowRuns.error}
                </div>
              )}

              {!flowRuns.loading && !flowRuns.error && flowRuns.runs.length === 0 && (
                <div className="text-center py-12 bg-gray-50 dark:bg-gray-900/30 rounded-lg border border-gray-200 dark:border-gray-700">
                  <svg className="mx-auto h-12 w-12 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                  </svg>
                  <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">No executions in the past 28 days</p>
                </div>
              )}

              {!flowRuns.loading && !flowRuns.error && flowRuns.runs.length > 0 && (
                <div className="overflow-x-auto">
                  <table aria-label="Flow runs" className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                    <thead className="bg-gray-50 dark:bg-gray-900">
                      <tr>
                        <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Status</th>
                        <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Start Time</th>
                        <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">End Time</th>
                      </tr>
                    </thead>
                    <tbody className="bg-white dark:bg-gray-800 divide-y divide-gray-200 dark:divide-gray-700">
                      {flowRuns.runs.map((run: any, idx: number) => {
                        const status = run.status || 'Unknown';
                        let statusClass = 'bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-300';
                        if (status === 'Succeeded') statusClass = 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-300';
                        else if (status === 'Failed') statusClass = 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-300';
                        else if (status === 'Running') statusClass = 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-300';
                        
                        return (
                          <tr key={run.name || idx} className="hover:bg-gray-50 dark:hover:bg-gray-700">
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span className={`px-2 py-1 text-xs font-medium rounded-full ${statusClass}`}>
                                {status}
                              </span>
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                              {run.startTime ? new Date(run.startTime).toLocaleString() : 'N/A'}
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                              {run.endTime ? new Date(run.endTime).toLocaleString() : 'N/A'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <FlowRunOnlyUsers
            key={`${environmentId}:${flow.workflowId || flow.workflowid || flow.id || flow.name}`}
            environmentId={environmentId}
            flowId={flow.workflowId || flow.workflowid || flow.id?.split('/').pop() || flow.name}
          />

          {!error && !flowDefinition ? (
            <div className="flex items-center justify-center py-12">
              <svg className="animate-spin h-8 w-8 text-blue-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
              <span className="ml-3 text-gray-600 dark:text-gray-400">Loading flow diagram...</span>
            </div>
          ) : (
            <div>
              {(() => {
                const definitionRoot =
                  (flowDefinition as any)?.properties?.definition ||
                  (flowDefinition as any)?.definition ||
                  flowDefinition
                const normalizedDefinition = normalizeDefinition(definitionRoot)
                const connectionRefs =
                  (flowDefinition as any)?.properties?.connectionReferences ||
                  (flowDefinition as any)?.connectionReferences
                const hasDefinition =
                  normalizedDefinition &&
                  (normalizedDefinition.triggers || normalizedDefinition.actions)
                return (
                  <>
              {/* Flow Properties Info */}
              <div className="mb-6 grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded">
                  <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">Trigger</div>
                  <div className="flex flex-col items-start gap-1 text-sm font-medium text-gray-900 dark:text-gray-100">
                    {(() => {
                      const summaries = summarizeTriggerMap(normalizedDefinition?.triggers, connectorCatalogToMap(connectors));
                      if (summaries.length === 0) return <FlowTriggerBadge summaries={[]} />;
                      return summaries.map(summary => (
                        <div key={summary.key} className="flex flex-col items-start gap-0.5">
                          <FlowTriggerBadge summaries={[summary]} />
                          <span className="text-xs font-normal text-gray-600 dark:text-gray-300">{summary.label}</span>
                        </div>
                      ));
                    })()}
                  </div>
                </div>
                <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded">
                  <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">Type</div>
                  <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                    {(() => {
                      const type = flow.modernFlowType;
                      if (type === 'PowerAutomateFlow') return 'Power Automate Flow';
                      if (type === 'AgentFlow') return 'Agent Flow';
                      if (type) return type;
                      return 'Cloud Flow';
                    })()}
                  </div>
                </div>
                <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded">
                  <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">State</div>
                  <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                    {flow.statusCode || flow.stateCode || 'N/A'}
                  </div>
                </div>
                <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded">
                  <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">Modified</div>
                  <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                    {flow.modifiedOn ? new Date(flow.modifiedOn).toLocaleDateString() : 'N/A'}
                  </div>
                </div>
              </div>

              {/* Connection References */}
              {connectionRefs && renderConnectionReferences(connectionRefs)}

              {/* Flow Definition Diagram */}
              {normalizedDefinition && (
                <div
                  className="flex flex-col items-center min-w-max py-6 px-4 rounded-lg bg-gray-50 dark:bg-gray-900 mx-auto"
                  style={{ minHeight: '200px' }}
                >
                  {/* Triggers */}
                  {normalizedDefinition.triggers && (
                    <div className="w-full flex flex-col items-center">
                      {Object.entries(normalizedDefinition.triggers).map(([name, trigger]) =>
                        renderTrigger(trigger, name)
                      )}
                    </div>
                  )}

                  {/* Actions */}
                  {normalizedDefinition.actions && (
                    <div className="w-full flex flex-col items-center">
                      {sortActionsByDependencies(normalizedDefinition.actions).map(([name, action], index) =>
                        renderAction(action, name, 0, index === 0)
                      )}
                    </div>
                  )}

                  {/* No triggers or actions */}
                  {!normalizedDefinition.triggers &&
                   !normalizedDefinition.actions && (
                    <div className="text-center py-8 text-gray-500 dark:text-gray-400">
                      No triggers or actions found in this flow definition.
                    </div>
                  )}
                </div>
              )}
              {!hasDefinition && (
                <div className="text-center py-8 text-gray-500 dark:text-gray-400">
                  No flow definition data available to render.
                </div>
              )}
                  </>
                )
              })()}
            </div>
          )}
          </div>
          {/* Detail panel */}
          {renderDetailPanel()}
        </div>
      </DialogContent>

      {/* Formula Dialog */}
      <Dialog open={formulaDialog.isOpen} onOpenChange={(open) => { if (!open) setFormulaDialog({ isOpen: false, formula: '', title: '' }) }}>
        {formulaDialog.isOpen && (
          <DialogContent size="lg" showClose={false} unstyled aria-describedby={undefined} className="w-full max-w-2xl rounded-lg bg-white dark:bg-gray-800 shadow-xl flex flex-col max-h-[80vh]">
            {/* Dialog Header */}
            <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
              <DialogTitle className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                {formulaDialog.title}
              </DialogTitle>
              <button
                onClick={() => setFormulaDialog({ isOpen: false, formula: '', title: '' })}
                className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                aria-label="Close formula dialog"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Dialog Content */}
            <div className="p-4 overflow-auto flex-1">
              <pre className="text-sm bg-gray-100 dark:bg-gray-900 p-4 rounded font-mono whitespace-pre-wrap break-words">
                {formulaDialog.formula}
              </pre>
            </div>

            {/* Dialog Footer */}
            <div className="flex items-center justify-end gap-2 p-4 border-t border-gray-200 dark:border-gray-700">
              <button
                onClick={() => {
                  copyToClipboard(formulaDialog.formula);
                }}
                className="px-4 py-2 bg-portal-accent-purple-solid hover:bg-portal-accent-purple-solid-hover text-white rounded-lg transition-colors flex items-center gap-2"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                </svg>
                Copy to Clipboard
              </button>
              <button
                onClick={() => setFormulaDialog({ isOpen: false, formula: '', title: '' })}
                className="px-4 py-2 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-900 dark:text-gray-100 rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </Dialog>
  );
}

// TypeScript types defined above — PropTypes removed
