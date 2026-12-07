'use client'

import { useCallback, useMemo, useState, useEffect, useRef } from 'react'
import dynamic from 'next/dynamic'
import { ArrowDownTrayIcon, ClipboardDocumentIcon, CubeTransparentIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { ERDGenerator } from './components/ERDGenerator'
import { buildErdGraph, prioritizeAttributes, scopeSolution, type ErdGraphDepth } from './components/erdGraph'
import { DataverseAttribute, DataverseSolution } from './types/interfaces'

const ATTRIBUTE_COLUMNS: DataTableColumn<DataverseAttribute>[] = [
  {
    key: 'column',
    header: 'Column',
    className: 'wrap-anywhere',
    cell: (attr) => <span title={attr.logicalName}>{attr.displayName || attr.logicalName}</span>,
  },
  {
    key: 'type',
    header: 'Type',
    cell: (attr) => `${attr.type}${attr.lookupTargets?.length ? ` → ${attr.lookupTargets.join(', ')}` : ''}`,
  },
  {
    key: 'flags',
    header: 'Flags',
    cell: (attr) => [attr.isPrimaryId ? 'Primary key' : '', attr.isPrimaryName ? 'Primary name' : '', attr.isRequired ? 'Required' : ''].filter(Boolean).join(', '),
  },
]

// The canvas measures the DOM and writes inline styles, so it only renders in the browser.
const ErdGraphCanvas = dynamic(() => import('./components/ErdGraphCanvas'), {
  ssr: false,
  loading: () => (
    <div role="status" className="flex h-[480px] items-center justify-center text-(--portal-standard-muted)">
      Loading interactive graph…
    </div>
  ),
})

type PreviewMode = 'graph' | 'static' | 'source'
const PREVIEW_MODES: { id: PreviewMode; label: string }[] = [
  { id: 'graph', label: 'Interactive graph' },
  { id: 'static', label: 'Static diagram' },
  { id: 'source', label: 'Source' },
]
const FORMAT_EXTENSIONS = { mermaid: '.mmd', plantuml: '.puml', graphviz: '.dot', drawio: '.drawio' } as const

function buildFocusedSolution(solution: DataverseSolution, focusTableLogicalName: string): DataverseSolution {
  const focus = focusTableLogicalName
  const included = new Set<string>([focus])

  // Include direct neighbors (both outbound and inbound)
  for (const table of solution.tables) {
    for (const rel of table.relationships) {
      if (table.logicalName === focus) {
        included.add(rel.relatedTable)
      }
      if (rel.relatedTable === focus) {
        included.add(table.logicalName)
      }
    }
  }

  const focusedTables = solution.tables
    .filter((t) => included.has(t.logicalName))
    .map((t) => {
      const isFocus = t.logicalName === focus
      const focusedRelationships = t.relationships.filter((rel) => {
        // Keep relationships within the focused set.
        if (included.has(rel.relatedTable)) return true
        // Only keep external relationships from the focus table.
        return isFocus
      })

      return {
        ...t,
        relationships: focusedRelationships,
      }
    })

  return {
    ...solution,
    tables: focusedTables,
  }
}

// Mermaid diagram renderer component
function MermaidDiagram({
  code,
  zoom,
  autoFit,
  height,
  onExpand,
}: {
  code: string
  zoom: number
  autoFit?: boolean
  height?: string
  onExpand?: () => void
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string>('')
  const [loading, setLoading] = useState<boolean>(true)
  const [diagramSize, setDiagramSize] = useState<{ width: number; height: number } | null>(null)
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return

    const observer = new ResizeObserver(([entry]) => {
      setViewportSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [error])

  const fitScale = autoFit && diagramSize && viewportSize.width > 0 && viewportSize.height > 0
    ? Math.min(viewportSize.width / diagramSize.width, viewportSize.height / diagramSize.height)
    : 1
  const scale = zoom * fitScale

  useEffect(() => {
    if (!code || code.trim() === '' || code.trim() === 'erDiagram') {
      console.log('MermaidDiagram: Empty or invalid code provided:', code)
      setError('No diagram data available. The solution may not contain any tables.')
      setLoading(false)
      return
    }

    setDiagramSize(null)

    console.log('MermaidDiagram: Starting render with code length:', code.length)

    let timeoutId: NodeJS.Timeout
    let mounted = true
    let didTimeout = false

    const renderDiagram = async () => {
      // Wait for DOM/ref readiness (React concurrent + StrictMode can delay refs)
      await new Promise(resolve => setTimeout(resolve, 0))
      
      if (!mounted) return

      try {
        setLoading(true)
        setError('')

        const RENDER_TIMEOUT_MS = 60000
        
        // Set a timeout to prevent infinite loading (large ERDs can legitimately take longer)
        timeoutId = setTimeout(() => {
          if (mounted) {
            didTimeout = true
            console.error(`MermaidDiagram: Rendering timed out after ${Math.round(RENDER_TIMEOUT_MS / 1000)} seconds`)
            setError('Rendering timed out - diagram may be too complex')
            setLoading(false)
          }
        }, RENDER_TIMEOUT_MS)
        
        // Dynamically import mermaid
        console.log('MermaidDiagram: Importing mermaid library...')
        const mermaid = (await import('mermaid')).default
        console.log('MermaidDiagram: Mermaid imported successfully')
        
        // Initialize mermaid with configuration
        // Note: cast to any to tolerate config keys that may not exist in older typings.
        await mermaid.initialize({
          startOnLoad: false,
          theme: 'default',
          securityLevel: 'strict',
          // Mermaid 12 changed the defaults to the ELK layout and the "neo" look.
          // Naming the previous defaults keeps the ERD output the same on 11 and 12.
          layout: 'dagre',
          look: 'classic',
          logLevel: 'error', // Reduce noise
          maxTextSize: 2000000,
          flowchart: {
            htmlLabels: true,
          },
          er: {
            useMaxWidth: false,
          },
        } as any)
        console.log('MermaidDiagram: Mermaid initialized')

        // Fail fast with a clearer parse error before attempting render.
        // For very large diagrams, parsing can be expensive; let render() surface errors instead.
        if (code.length < 200_000) {
          try {
            // parse() can throw with a useful message (line/column)
            await (mermaid as any).parse(code)
          } catch (parseErr: any) {
            clearTimeout(timeoutId)
            console.error('MermaidDiagram: Mermaid parse error:', parseErr)
            if (mounted) {
              setError(parseErr?.message || 'Mermaid parse error')
              setLoading(false)
            }
            return
          }
        }

        // Give the ref a moment to attach before failing
        const waitForContainer = async (maxMs: number) => {
          const start = Date.now()
          while (mounted && !containerRef.current && Date.now() - start < maxMs) {
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
          }
          return containerRef.current
        }

        const container = await waitForContainer(500)
        if (!container) {
          console.error('MermaidDiagram: Container ref still not available after waiting')
          if (mounted) {
            setError('Failed to render: Container not ready')
            setLoading(false)
          }
          return
        }

        // Clear previous content
        container.innerHTML = ''
        
        // Generate unique ID for this diagram
        const id = `mermaid-${Date.now()}`
        console.log('MermaidDiagram: Rendering with ID:', id)
        
        // Render the diagram
        console.log('MermaidDiagram: Calling mermaid.render()...')
        const result = await mermaid.render(id, code)
        console.log('MermaidDiagram: Render complete')

        const svgCode = typeof result === 'string'
          ? result
          : (typeof (result as any)?.svg === 'string' ? (result as any).svg : '')
        console.log('MermaidDiagram: SVG length:', svgCode.length)
        
        // Clear timeout since rendering succeeded
        clearTimeout(timeoutId)
        
        // If we already timed out, don't overwrite the UI after the fact.
        if (didTimeout) {
          return
        }

        // Insert the SVG directly into the container
        if (mounted && container) {
          container.innerHTML = svgCode
          console.log('MermaidDiagram: SVG inserted into container')
          
          // Force the SVG to be visible
          const svgElement = container.querySelector('svg')
          if (svgElement) {
            // Size from the viewBox exactly once; combining responsive SVG sizing
            // with a CSS scale shrinks the diagram twice.
            svgElement.style.maxWidth = 'none'
            svgElement.style.width = '100%'
            svgElement.style.height = '100%'
            svgElement.style.display = 'block'
            // In dark mode, Mermaid defaults can be low-contrast. Force a clean
            // black-on-white palette inside the preview.
            svgElement.style.background = 'white'
            ;(svgElement as any).style.color = 'black'

            // Force text to black
            svgElement.querySelectorAll('text, tspan').forEach((el) => {
              ;(el as SVGElement).setAttribute('fill', 'black')
              ;(el as SVGElement).setAttribute('stroke', 'none')
            })

            // Hide any subgraph/cluster labels (these can appear when using subgraphs).
            svgElement.querySelectorAll('g.cluster text, g.cluster-label text').forEach((el) => {
              ;(el as SVGElement).setAttribute('display', 'none')
            })

            // Force boxes/shapes to white fill + black border (covers both
            // flowchart nodes and ER diagram entities).
            svgElement.querySelectorAll('rect').forEach((el) => {
              ;(el as SVGElement).setAttribute('fill', 'white')
              ;(el as SVGElement).setAttribute('stroke', 'black')
            })

            // Force connector lines to black
            svgElement.querySelectorAll('path, line, polyline, polygon, circle, ellipse').forEach((el) => {
              const currentStroke = (el as SVGElement).getAttribute('stroke')
              // Only override if it looks like a stroked element or has no stroke set.
              if (currentStroke !== 'none' && currentStroke !== 'transparent') {
                ;(el as SVGElement).setAttribute('stroke', 'black')
              }
            })

            // CSP blocks Mermaid's embedded stylesheet, so curved connectors
            // need an explicit fill instead of SVG's default solid black.
            svgElement.querySelectorAll('path.relationshipLine, path.flowchart-link').forEach((el) => {
              el.setAttribute('fill', 'none')
            })

            // ER cardinalities are outlines; flowchart arrowheads stay filled.
            svgElement.querySelectorAll('marker path, marker polygon').forEach((el) => {
              el.setAttribute('fill', el.closest('marker.er') ? 'none' : 'black')
              el.setAttribute('stroke', 'black')
            })

            // Mermaid's viewBox can retain empty label-measurement space.
            // Fit the drawn content, with room for strokes and arrowheads.
            const bounds = svgElement.getBBox()
            if (bounds.width <= 0 || bounds.height <= 0) {
              throw new Error('The diagram has no measurable dimensions.')
            }
            const padding = 16
            const width = bounds.width + padding * 2
            const height = bounds.height + padding * 2
            svgElement.setAttribute('viewBox', `${bounds.x - padding} ${bounds.y - padding} ${width} ${height}`)
            setDiagramSize({ width, height })
            console.log('MermaidDiagram: SVG styled successfully')
          }
        }
        
        if (mounted) {
          setLoading(false)
        }
      } catch (err: any) {
        clearTimeout(timeoutId)
        console.error('Mermaid rendering error:', err)
        if (mounted) {
          setError(err.message || 'Failed to render diagram')
          setLoading(false)
        }
      }
    }

    renderDiagram()

    return () => {
      mounted = false
      if (timeoutId) {
        clearTimeout(timeoutId)
      }
    }
  }, [code])

  if (error) {
    return (
      <div className="p-4 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded">
        <p className="text-(--portal-standard-danger-text)">
          <strong>Failed to render diagram:</strong> {error}
          <br />
          <span className="text-sm mt-2 block">Please view the source code instead.</span>
        </p>
      </div>
    )
  }

  return (
    <div className="relative h-full min-w-0">
      <div
        ref={viewportRef}
        role="region"
        aria-label="ERD diagram canvas"
        tabIndex={0}
        className="w-full p-4 bg-white overflow-auto border border-(--portal-standard-border) rounded"
        style={{ height: height ?? 'clamp(400px, 60vh, 720px)' }}
      >
        <div
          ref={containerRef}
          className="mx-auto"
          style={diagramSize ? { width: diagramSize.width * scale, height: diagramSize.height * scale } : undefined}
        />
      </div>

      {onExpand ? (
        <button
          type="button"
          onClick={onExpand}
          className="absolute top-3 right-3 h-9 px-3 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white/90 dark:bg-(--portal-standard-panel)/90 text-sm font-medium text-(--portal-standard-text) hover:bg-white dark:hover:bg-(--portal-standard-border)/30"
          title="Open large view"
        >
          Large view
        </button>
      ) : null}

      {loading ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-(--portal-standard-muted) bg-white/70 dark:bg-(--portal-standard-panel)/70">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-(--portal-standard-info-text) mb-3"></div>
          <p>Rendering diagram...</p>
        </div>
      ) : null}
    </div>
  )
}

interface Solution {
  uniqueName: string
  displayName: string
  version: string
}

interface Environment {
  id: string
  displayName: string
  instanceUrl: string
}

export default function ERDGeneratorClient({ initialEnvironments }: { initialEnvironments?: Environment[] } = {}) {
  const initialEnvironmentCount = initialEnvironments?.length ?? 0
  const [environments, setEnvironments] = useState<Environment[]>(initialEnvironments ?? [])
  const [selectedEnvironment, setSelectedEnvironment] = useState<string>(initialEnvironments?.[0]?.instanceUrl ?? '')
  const [environmentSearch, setEnvironmentSearch] = useState<string>('')
  const [solutions, setSolutions] = useState<Solution[]>([])
  const [selectedSolution, setSelectedSolution] = useState<string>('')
  const [solutionSearch, setSolutionSearch] = useState<string>('')
  const [selectedFormat, setSelectedFormat] = useState<'mermaid' | 'plantuml' | 'graphviz' | 'drawio'>('mermaid')
  const [loading, setLoading] = useState<boolean>((initialEnvironments?.length ?? 0) === 0)
  const [loadingSolution, setLoadingSolution] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  const [notice, setNotice] = useState<string>('')
  const [viewMode, setViewMode] = useState<PreviewMode>('graph')

  const [lastSolution, setLastSolution] = useState<DataverseSolution | null>(null)
  const [selectedPreviewTable, setSelectedPreviewTable] = useState<string>('')
  const [inspectedTable, setInspectedTable] = useState<string>('')
  const [tableSearch, setTableSearch] = useState<string>('')

  const [showFullGraph, setShowFullGraph] = useState<boolean>(false)

  const [previewZoom, setPreviewZoom] = useState<number>(1)

  const [isPreviewExpanded, setIsPreviewExpanded] = useState<boolean>(false)
  
  // Configuration options
  const [includeAttributes, setIncludeAttributes] = useState<boolean>(true)
  const [includeRelationships, setIncludeRelationships] = useState<boolean>(true)
  const [maxAttributesPerTable, setMaxAttributesPerTable] = useState<number>(10)
  const [graphDepth, setGraphDepth] = useState<ErdGraphDepth>(1)
  const [includeExternal, setIncludeExternal] = useState<boolean>(false)

  const sortedEnvironments = useMemo(() => {
    return [...environments].sort((a, b) =>
      (a.displayName || a.instanceUrl).localeCompare(b.displayName || b.instanceUrl, undefined, {
        sensitivity: 'base',
        numeric: true,
      })
    )
  }, [environments])

  const visibleEnvironments = useMemo(() => {
    const q = environmentSearch.trim().toLowerCase()
    let filtered = sortedEnvironments

    if (q) {
      filtered = filtered.filter((env) => {
        const name = env.displayName?.toLowerCase() ?? ''
        const url = env.instanceUrl?.toLowerCase() ?? ''
        return name.includes(q) || url.includes(q)
      })
    }

    if (selectedEnvironment) {
      const selected = sortedEnvironments.find((env) => env.instanceUrl === selectedEnvironment)
      if (selected && !filtered.some((env) => env.instanceUrl === selectedEnvironment)) {
        filtered = [selected, ...filtered]
      }
    }

    return filtered
  }, [environmentSearch, sortedEnvironments, selectedEnvironment])

  const sortedSolutions = useMemo(() => {
    return [...solutions].sort((a, b) =>
      (a.displayName || a.uniqueName).localeCompare(b.displayName || b.uniqueName, undefined, {
        sensitivity: 'base',
        numeric: true,
      })
    )
  }, [solutions])

  const visibleSolutions = useMemo(() => {
    const q = solutionSearch.trim().toLowerCase()
    let filtered = sortedSolutions

    if (q) {
      filtered = filtered.filter((sol) => {
        const displayName = sol.displayName?.toLowerCase() ?? ''
        const uniqueName = sol.uniqueName?.toLowerCase() ?? ''
        const version = sol.version?.toLowerCase() ?? ''
        return displayName.includes(q) || uniqueName.includes(q) || version.includes(q)
      })
    }

    if (selectedSolution) {
      const selected = sortedSolutions.find((sol) => sol.uniqueName === selectedSolution)
      if (selected && !filtered.some((sol) => sol.uniqueName === selectedSolution)) {
        filtered = [selected, ...filtered]
      }
    }

    return filtered
  }, [solutionSearch, sortedSolutions, selectedSolution])

  const solutionsRequest = useRef(0)
  const detailsRequest = useRef(0)

  // Errors stay visible until the next load starts; they used to disappear after five seconds.
  const showError = useCallback((message: string) => {
    setError(message)
  }, [])

  const loadEnvironments = useCallback(async () => {
    try {
      setLoading(true)
      const response = await fetch('/api/power-platform/environments')
      if (!response.ok) throw new Error('Failed to load environments')
      
      const data = await response.json()
      const envs = data.value?.map((env: any) => ({
        id: env.id,
        displayName: env.properties?.linkedEnvironmentMetadata?.friendlyName || env.name,
        instanceUrl: env.properties?.linkedEnvironmentMetadata?.instanceUrl,
      })) || []
      
      setEnvironments(envs)
      if (envs.length > 0) {
        setSelectedEnvironment(envs[0].instanceUrl)
      }
    } catch (error: any) {
      showError(`Failed to load environments: ${error.message}`)
    } finally {
      setLoading(false)
    }
  }, [showError])

  const loadSolutions = useCallback(async () => {
    const requestId = ++solutionsRequest.current
    try {
      const env = environments.find(e => e.instanceUrl === selectedEnvironment)
      if (!env?.instanceUrl) return

      setLoading(true)
      setError('')
      setSolutions([])
      const response = await fetch(
        `/api/power-platform/dataverse/query?instanceUrl=${encodeURIComponent(env.instanceUrl)}&entitySet=solutions&$select=uniquename,friendlyname,version&$filter=isvisible eq true&$orderby=friendlyname asc`
      )
      
      if (!response.ok) throw new Error('Failed to load solutions')
      
      const data = await response.json()
      const solutionList = data.value?.map((sol: any) => ({
        uniqueName: sol.uniquename,
        displayName: sol.friendlyname,
        version: sol.version,
      })) || []
      
      if (requestId !== solutionsRequest.current) return
      setSolutions(solutionList)
    } catch (error: any) {
      if (requestId !== solutionsRequest.current) return
      showError(`Failed to load solutions: ${error.message}`)
    } finally {
      if (requestId === solutionsRequest.current) setLoading(false)
    }
  }, [environments, selectedEnvironment, showError])

  const loadSolutionDetails = useCallback(async (instanceUrl: string, solutionUniqueName: string) => {
    const requestId = ++detailsRequest.current
    try {
      setLoadingSolution(true)
      setError('')

      const response = await fetch(
        `/api/power-platform/erd-generator/solution?instanceUrl=${encodeURIComponent(instanceUrl)}&solution=${encodeURIComponent(solutionUniqueName)}`
      )

      if (!response.ok) {
        const errorData = await response.json().catch(() => null)
        throw new Error(errorData?.error || 'Failed to fetch solution data')
      }

      const solution: DataverseSolution = await response.json()
      if (requestId !== detailsRequest.current) return
      setLastSolution(solution)

      // Show a useful high-level view immediately: pick the first table by default.
      if (solution.tables && solution.tables.length > 0) {
        setSelectedPreviewTable(solution.tables[0].logicalName)
        setInspectedTable(solution.tables[0].logicalName)
        // Keep preview simple by default to avoid overwhelming graphs.
        setShowFullGraph(false)

      }

      if (!solution.tables || solution.tables.length === 0) {
        showError('This solution contains no tables. Please select a different solution.')
      }
    } catch (error: any) {
      if (requestId !== detailsRequest.current) return
      showError(`Failed to load solution tables: ${error.message}`)
    } finally {
      if (requestId === detailsRequest.current) setLoadingSolution(false)
    }
  }, [showError])

  useEffect(() => {
    // Skip client-side fetch when environments were pre-fetched server-side
    if (initialEnvironmentCount === 0) {
      void loadEnvironments()
    }
  }, [initialEnvironmentCount, loadEnvironments])

  useEffect(() => {
    if (selectedEnvironment) {
      void loadSolutions()
    }
  }, [selectedEnvironment, loadSolutions])

  useEffect(() => {
    // Reset when solution changes.
    setLastSolution(null)
    setSelectedPreviewTable('')
    setInspectedTable('')
    setTableSearch('')
    setShowFullGraph(false)

    if (!selectedEnvironment || !selectedSolution) return

    void loadSolutionDetails(selectedEnvironment, selectedSolution)
  }, [selectedEnvironment, selectedSolution, loadSolutionDetails])

  const showNotice = (message: string) => {
    setNotice(message)
    setTimeout(() => setNotice(''), 4000)
  }

  const previewDiagramScope = useMemo(() => {
    if (!lastSolution || !selectedPreviewTable) return null
    return scopeSolution(lastSolution, selectedPreviewTable, graphDepth, includeExternal)
  }, [lastSolution, selectedPreviewTable, graphDepth, includeExternal])

  const graph = useMemo(() => {
    if (!lastSolution || !selectedPreviewTable) return null
    return buildErdGraph(lastSolution, {
      focus: selectedPreviewTable,
      depth: graphDepth,
      includeAttributes,
      includeRelationships,
      includeExternal,
      maxColumns: maxAttributesPerTable,
    })
  }, [lastSolution, selectedPreviewTable, graphDepth, includeAttributes, includeRelationships, includeExternal, maxAttributesPerTable])

  // Text exports use the same scope and layout as the interactive graph.
  const currentDiagram = useMemo(() => {
    if (!previewDiagramScope || !graph || !selectedPreviewTable) return ''
    try {
      const layout = Object.fromEntries(graph.nodes.map((node) => [node.id, { x: node.x, y: node.y }]))
      return new ERDGenerator({
        format: selectedFormat,
        includeAttributes,
        includeRelationships,
        maxAttributesPerTable,
        focusTableLogicalName: selectedPreviewTable,
        layout,
      }).generate(previewDiagramScope)
    } catch (err) {
      console.error('ERD export generation failed:', err)
      return ''
    }
  }, [previewDiagramScope, graph, selectedFormat, includeAttributes, includeRelationships, maxAttributesPerTable, selectedPreviewTable])
  const hasGeneratedDiagram = currentDiagram !== ''

  const handleDownload = () => {
    if (!currentDiagram) return

    const blob = new Blob([currentDiagram], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `erd-${selectedSolution}${FORMAT_EXTENSIONS[selectedFormat]}`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleCopy = async () => {
    if (!currentDiagram) return

    try {
      await navigator.clipboard.writeText(currentDiagram)
      showNotice('Copied to clipboard.')
    } catch {
      showError('Failed to copy to clipboard')
    }
  }

  const mermaidPreviewEnabled = viewMode === 'static' && !!lastSolution && !!selectedPreviewTable
  const graphPreviewEnabled = viewMode === 'graph' && !!graph
  const detailsTableName = inspectedTable || selectedPreviewTable

  const selectFocusTable = (logicalName: string) => {
    setSelectedPreviewTable(logicalName)
    setInspectedTable(logicalName)
    // Keep the static preview simple when switching focus.
    setShowFullGraph(false)
  }

  const SIMPLE_GRAPH_DEFAULT_ZOOM = 1
  const SIMPLE_GRAPH_MAX_ZOOM = 4
  const FULL_GRAPH_MAX_ZOOM = 2
  const MIN_PREVIEW_ZOOM = 0.5

  useEffect(() => {
    if (!mermaidPreviewEnabled) return
    if (showFullGraph) return

    // The “simple graph” is intentionally sparse; render it larger by default.
    setPreviewZoom((z) => (z < SIMPLE_GRAPH_DEFAULT_ZOOM ? SIMPLE_GRAPH_DEFAULT_ZOOM : z))
  }, [mermaidPreviewEnabled, showFullGraph])

  const previewTables = lastSolution?.tables
    ? [...lastSolution.tables].sort((a, b) => (a.displayName || a.logicalName).localeCompare(b.displayName || b.logicalName))
    : []

  const focusedMermaidCode = (() => {
    if (!mermaidPreviewEnabled) return ''
    if (!lastSolution) return ''
    if (!selectedPreviewTable) return ''

    const focusedSolution = buildFocusedSolution(lastSolution, selectedPreviewTable)
    return new ERDGenerator({
      format: 'mermaid',
      // Keep the graph high-level: names only. Column drilldown is shown in the side panel.
      includeAttributes: false,
      includeRelationships,
      maxAttributesPerTable,
    }).generate(focusedSolution)
  })()

  const simpleMermaidCode = (() => {
    if (!mermaidPreviewEnabled) return ''
    if (!lastSolution) return ''
    if (!selectedPreviewTable) return ''

    const focus = lastSolution.tables.find((t) => t.logicalName === selectedPreviewTable)
    if (!focus) return ''

    // Build a minimal “hierarchy” from the selected table by rendering a spanning tree
    // over in-solution relationships in a conventional ERD layout (no columns).
    const inSolution = (logicalName: string) => lastSolution.tables.some((t) => t.logicalName === logicalName)

    const sanitize = (name: string) => name.replace(/[^a-zA-Z0-9_]/g, '_')
    const escapeText = (text: string) => String(text).replace(/\r\n|\r|\n/g, ' ').replace(/"/g, "'").trim()

    const tableByLogical = new Map(lastSolution.tables.map((t) => [t.logicalName, t] as const))

    type RelType = 'OneToMany' | 'ManyToOne' | 'ManyToMany' | string
    type Edge = { from: string; to: string; type: RelType }

    const adjacency = new Map<string, Edge[]>()
    const addEdge = (from: string, to: string, type: RelType) => {
      if (!adjacency.has(from)) adjacency.set(from, [])
      adjacency.get(from)!.push({ from, to, type })
    }

    const invertType = (type: RelType): RelType => {
      if (type === 'OneToMany') return 'ManyToOne'
      if (type === 'ManyToOne') return 'OneToMany'
      return type
    }

    for (const t of lastSolution.tables) {
      for (const rel of t.relationships || []) {
        if (!rel?.relatedTable) continue
        if (!inSolution(rel.relatedTable)) continue
        addEdge(t.logicalName, rel.relatedTable, rel.type as RelType)
        // Add reverse so the spanning tree can traverse in both directions.
        addEdge(rel.relatedTable, t.logicalName, invertType(rel.type as RelType))
      }
    }

    const start = focus.logicalName
    const visited = new Set<string>([start])
    const queue: string[] = [start]
    const treeEdges: Edge[] = []

    // Safety cap: Mermaid ERD rendering can become extremely slow for large graphs.
    // Keep the "simple" view reliably renderable.
    const MAX_SIMPLE_TABLES = 75
    let truncated = false

    while (queue.length) {
      if (visited.size >= MAX_SIMPLE_TABLES) {
        truncated = true
        break
      }
      const current = queue.shift()!
      const out = (adjacency.get(current) || [])
        .filter((e) => !visited.has(e.to))
        .sort((a, b) => {
          const ta = tableByLogical.get(a.to)
          const tb = tableByLogical.get(b.to)
          const na = (ta?.displayName || a.to).toLowerCase()
          const nb = (tb?.displayName || b.to).toLowerCase()
          return na.localeCompare(nb)
        })

      for (const e of out) {
        if (visited.size >= MAX_SIMPLE_TABLES) {
          truncated = true
          break
        }
        visited.add(e.to)
        queue.push(e.to)
        treeEdges.push(e)
      }
    }

    const toEntityId = (() => {
      const used = new Set<string>()
      const logicalToId = new Map<string, string>()
      return (logicalName: string): string => {
        const cached = logicalToId.get(logicalName)
        if (cached) return cached
        const t = tableByLogical.get(logicalName)
        const baseLabel = escapeText(t?.displayName || logicalName)
        let id = sanitize(baseLabel.replace(/\s+/g, '_'))
        if (!id) id = sanitize(logicalName)
        if (/^[0-9]/.test(id)) id = `T_${id}`
        if (used.has(id)) id = `${id}_${sanitize(logicalName)}`
        used.add(id)
        logicalToId.set(logicalName, id)
        return id
      }
    })()

    const toRelation = (edge: Edge): string => {
      const a = toEntityId(edge.from)
      const b = toEntityId(edge.to)

      // Mermaid ERD cardinalities.
      // Mermaid's ER grammar expects a ':' + label. Use a stable label so parsing
      // can't fail due to missing COLON.
      const label = 'rel'

      if (edge.type === 'OneToMany') {
        // from (one) -> to (many)
        return `    ${a} ||--o{ ${b} : ${label}`
      }
      if (edge.type === 'ManyToOne') {
        // from (many) -> to (one)
        return `    ${b} ||--o{ ${a} : ${label}`
      }
      if (edge.type === 'ManyToMany') {
        return `    ${a} }o--o{ ${b} : ${label}`
      }

      return `    ${a} }o--o{ ${b} : ${label}`
    }

    const lines: string[] = []
    lines.push("%%{init: {'er': {'layoutDirection': 'LR'}} }%%")
    lines.push('erDiagram')

    if (truncated) {
      lines.push(`    %% truncated to ${MAX_SIMPLE_TABLES} tables for performance`)
    }

    // Emit relationships for the spanning tree (entities are implicit in Mermaid ERD)
    for (const e of treeEdges) {
      lines.push(toRelation(e))
    }

    return lines.join('\n')
  })()

  const canZoomPreview = mermaidPreviewEnabled
  const maxPreviewZoom = showFullGraph
    ? (isPreviewExpanded ? 4 : FULL_GRAPH_MAX_ZOOM)
    : (isPreviewExpanded ? 6 : SIMPLE_GRAPH_MAX_ZOOM)
  const zoomOutDisabled = previewZoom <= MIN_PREVIEW_ZOOM
  const zoomInDisabled = previewZoom >= maxPreviewZoom

  const handleZoomOut = () => {
    setPreviewZoom((z) => Math.max(MIN_PREVIEW_ZOOM, Math.round((z - 0.1) * 10) / 10))
  }

  const handleZoomIn = () => {
    setPreviewZoom((z) => Math.min(maxPreviewZoom, Math.round((z + 0.1) * 10) / 10))
  }

  useEffect(() => {
    if (!isPreviewExpanded) return

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsPreviewExpanded(false)
    }

    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKeyDown)

    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [isPreviewExpanded])

  const previewMermaidCode = mermaidPreviewEnabled
    ? (showFullGraph ? focusedMermaidCode : simpleMermaidCode)
    : ''

  const renderTableDetails = () => {
    if (!lastSolution || !detailsTableName) return null
    const table = lastSolution.tables.find((t) => t.logicalName === detailsTableName)
    const labelFor = (logicalName: string) =>
      lastSolution.tables.find((t) => t.logicalName === logicalName)?.displayName || logicalName
    const inSolution = (logicalName: string) => lastSolution.tables.some((t) => t.logicalName === logicalName)

    if (!table) {
      return (
        <div className="rounded-lg border border-dashed border-(--portal-standard-border) px-4 py-3 text-sm text-(--portal-standard-text)">
          <span className="font-mono">{detailsTableName}</span> is referenced by a relationship but is not part of this solution, so its columns are not loaded.
        </div>
      )
    }

    const attrs = prioritizeAttributes(table.attributes)
    const visibleAttrs = maxAttributesPerTable > 0 ? attrs.slice(0, maxAttributesPerTable) : attrs
    const incident = (graph?.edges ?? []).filter((edge) => edge.source === table.logicalName || edge.target === table.logicalName)

    return (
      <section aria-label={`Details for ${table.displayName || table.logicalName}`} className="grid gap-4 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-4 lg:grid-cols-2">
        <div className="min-w-0 lg:col-span-2 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-(--portal-standard-text)">{table.displayName || table.logicalName}</h3>
            <p className="font-mono text-xs text-(--portal-standard-text) break-all">{table.logicalName}</p>
          </div>
          {table.logicalName !== selectedPreviewTable ? (
            <button
              type="button"
              onClick={() => selectFocusTable(table.logicalName)}
              className="h-9 px-3 inline-flex items-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-sm font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
            >
              Focus graph on this table
            </button>
          ) : null}
        </div>

        <div className="min-w-0">
          <DataTable
            caption={`Columns of ${table.displayName || table.logicalName}`}
            columns={ATTRIBUTE_COLUMNS}
            rows={visibleAttrs}
            getRowKey={(attr) => attr.logicalName}
            scrollRegion={{ label: `Columns of ${table.displayName || table.logicalName} (scrollable)`, maxHeight: '420px' }}
          />
          {maxAttributesPerTable > 0 && attrs.length > maxAttributesPerTable ? (
            <p className="mt-2 text-xs text-(--portal-standard-text)">… +{attrs.length - maxAttributesPerTable} more</p>
          ) : null}
        </div>

        <div className="min-w-0">
          <h4 className="mb-2 text-sm font-semibold text-(--portal-standard-text)">
            Relationships in this view ({incident.length})
          </h4>
          {incident.length === 0 ? (
            <p className="text-xs text-(--portal-standard-text)">
              {includeRelationships ? 'No relationships to other tables in the current scope.' : 'Relationships are hidden by the options.'}
            </p>
          ) : (
            <ul className="max-h-[420px] space-y-2 overflow-auto text-xs text-(--portal-standard-text)">
              {incident.map((edge) => {
                const other = edge.source === table.logicalName ? edge.target : edge.source
                const phrase = edge.kind === 'manyToMany'
                  ? 'Many-to-many with'
                  : edge.source === table.logicalName ? 'One to many:' : 'Many to one:'
                return (
                  <li key={edge.id} className="rounded border border-(--portal-standard-border) px-2 py-1.5">
                    <div>
                      {phrase} <span className="font-semibold">{labelFor(other)}</span>
                    </div>
                    <div className="font-mono text-[11px] text-(--portal-standard-text) break-all">
                      {edge.schemaName}{edge.lookupColumn ? ` · lookup ${edge.lookupColumn}` : ''}
                    </div>
                    {inSolution(other) ? (
                      <button
                        type="button"
                        onClick={() => setInspectedTable(other)}
                        className="mt-1 text-(--portal-standard-info-text) underline underline-offset-2"
                      >
                        Inspect {labelFor(other)}
                      </button>
                    ) : (
                      <span className="mt-1 block text-(--portal-standard-text)">Outside this solution</span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </section>
    )
  }

  return (
    <div className="min-h-screen">
      <div className="container mx-auto px-4 py-8 max-w-7xl">
        {/* Header */}
        <PageHeader
          eyebrow="Power Platform"
          title="Dataverse ERD generator"
          description="Generate entity relationship diagrams from Dataverse solutions in multiple formats."
          icon={CubeTransparentIcon}
          accent="teal"
          className="mb-6"
          scope={environments.find((env) => env.instanceUrl === selectedEnvironment)?.displayName}
        />

        {/* Error Display */}
        {error && (
          <div role="alert" className="mb-6 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) px-4 py-3 rounded">
            {error}
          </div>
        )}
        <div role="status" aria-live="polite" className={notice ? 'mb-6 rounded border border-(--portal-standard-success-text)/30 bg-(--portal-standard-success-bg) px-4 py-3 text-(--portal-standard-success-text)' : 'sr-only'}>
          {notice}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          {/* Controls Panel */}
          <div className="min-w-0 lg:col-span-1 space-y-6">
            {/* Environment Selection */}
            <div className="bg-(--portal-standard-panel) rounded-lg shadow p-4 sm:p-6">
              <h2 className="text-lg font-semibold text-(--portal-standard-text) mb-4">
                Configuration
              </h2>
              
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-(--portal-standard-text) mb-2">
                    Environment
                  </label>
                  <input
                    aria-label="Search environments"
                    type="text"
                    value={environmentSearch}
                    onChange={(e) => setEnvironmentSearch(e.target.value)}
                    placeholder="Search environments…"
                    disabled={loading}
                    className="w-full mb-2 px-3 py-2 bg-white dark:bg-(--portal-standard-border)/60 border border-(--portal-standard-border) rounded-md text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus)"
                  />
                  <select
                    aria-label="Select environment"
                    value={selectedEnvironment}
                    onChange={(e) => {
                      setSelectedEnvironment(e.target.value)
                      setSelectedSolution('')
                      setSolutionSearch('')
                    }}
                    disabled={loading}
                    className="w-full px-3 py-2 bg-white dark:bg-(--portal-standard-border)/60 border border-(--portal-standard-border) rounded-md text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus)"
                  >
                    {visibleEnvironments.map((env) => (
                      <option key={env.id} value={env.instanceUrl}>
                        {env.displayName}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-(--portal-standard-text) mb-2">
                    Solution
                  </label>
                  <input
                    aria-label="Search solutions"
                    type="text"
                    value={solutionSearch}
                    onChange={(e) => setSolutionSearch(e.target.value)}
                    placeholder="Search solutions…"
                    disabled={loading || solutions.length === 0}
                    className="w-full mb-2 px-3 py-2 bg-white dark:bg-(--portal-standard-border)/60 border border-(--portal-standard-border) rounded-md text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus)"
                  />
                  <select
                    aria-label="Select solution"
                    value={selectedSolution}
                    onChange={(e) => setSelectedSolution(e.target.value)}
                    disabled={loading || solutions.length === 0}
                    className="w-full px-3 py-2 bg-white dark:bg-(--portal-standard-border)/60 border border-(--portal-standard-border) rounded-md text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus)"
                  >
                    <option value="">Select a solution...</option>
                    {visibleSolutions.map((sol) => (
                      <option key={sol.uniqueName} value={sol.uniqueName}>
                        {sol.displayName} ({sol.version})
                      </option>
                    ))}
                  </select>
                </div>

                {selectedSolution ? (
                  <div>
                    <label className="block text-sm font-medium text-(--portal-standard-text) mb-2">
                      Tables
                    </label>

                    {loadingSolution ? (
                      <div className="text-sm text-(--portal-standard-muted)">Loading tables…</div>
                    ) : !lastSolution ? (
                      <div className="text-sm text-(--portal-standard-muted)">Select a solution to load tables.</div>
                    ) : lastSolution.tables.length === 0 ? (
                      <div className="text-sm text-(--portal-standard-muted)">No tables found in this solution.</div>
                    ) : (
                      <div className="space-y-2">
                        <input
                          aria-label="Search tables"
                          type="text"
                          value={tableSearch}
                          onChange={(e) => setTableSearch(e.target.value)}
                          placeholder="Search tables…"
                          className="w-full px-3 py-2 bg-white dark:bg-(--portal-standard-border)/60 border border-(--portal-standard-border) rounded-md text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus)"
                        />

                        <div className="max-h-56 overflow-auto rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60">
                          {previewTables
                            .filter((t) => {
                              const q = tableSearch.trim().toLowerCase()
                              if (!q) return true
                              const name = (t.displayName || t.logicalName).toLowerCase()
                              return name.includes(q)
                            })
                            .map((t) => {
                              const isSelected = selectedPreviewTable === t.logicalName
                              return (
                                <button
                                  key={t.logicalName}
                                  type="button"
                                  onClick={() => selectFocusTable(t.logicalName)}
                                  className={
                                    'w-full text-left px-3 py-2 text-sm border-b border-(--portal-standard-border) last:border-b-0 ' +
                                    (isSelected
                                      ? 'bg-(--portal-standard-info-bg) text-(--portal-standard-text)'
                                      : 'hover:bg-(--portal-standard-border)/30 text-(--portal-standard-text)')
                                  }
                                >
                                  <div className="font-medium">{t.displayName || t.logicalName}</div>
                                  <div className="text-xs text-(--portal-standard-muted) font-mono">{t.logicalName}</div>
                                </button>
                              )
                            })}
                        </div>

                        <div className="text-xs text-(--portal-standard-muted)">
                          {previewTables.length} tables
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}

                <div>
                  <label className="block text-sm font-medium text-(--portal-standard-text) mb-2">
                    Export format
                  </label>
                  <select
                    aria-label="Output format"
                    value={selectedFormat}
                    onChange={(e) => setSelectedFormat(e.target.value as keyof typeof FORMAT_EXTENSIONS)}
                    className="w-full px-3 py-2 bg-white dark:bg-(--portal-standard-border)/60 border border-(--portal-standard-border) rounded-md text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus)"
                  >
                    <option value="mermaid">Mermaid</option>
                    <option value="plantuml">PlantUML</option>
                    <option value="graphviz">Graphviz (DOT)</option>
                    <option value="drawio">Draw.io</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Options */}
            <div className="bg-(--portal-standard-panel) rounded-lg shadow p-4 sm:p-6">
              <h2 className="text-lg font-semibold text-(--portal-standard-text) mb-4">
                Options
              </h2>
              
              <div className="space-y-3">
                <div>
                  <label htmlFor="erd-graph-scope" className="block text-sm font-medium text-(--portal-standard-text) mb-2">
                    Graph scope
                  </label>
                  <select
                    id="erd-graph-scope"
                    value={String(graphDepth)}
                    onChange={(e) => setGraphDepth(e.target.value === 'all' ? 'all' : (Number(e.target.value) as 1 | 2))}
                    className="w-full px-3 py-2 bg-white dark:bg-(--portal-standard-border)/60 border border-(--portal-standard-border) rounded-md text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus)"
                  >
                    <option value="1">Focus table + direct relationships</option>
                    <option value="2">Two relationship hops</option>
                    <option value="all">Entire solution</option>
                  </select>
                </div>

                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={includeExternal}
                    onChange={(e) => setIncludeExternal(e.target.checked)}
                    className="rounded border-(--portal-standard-border) text-(--portal-standard-info-text) focus:ring-(--portal-standard-focus)"
                  />
                  <span className="ml-2 text-sm text-(--portal-standard-text)">Show tables outside this solution</span>
                </label>

                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={includeAttributes}
                    onChange={(e) => setIncludeAttributes(e.target.checked)}
                    className="rounded border-(--portal-standard-border) text-(--portal-standard-info-text) focus:ring-(--portal-standard-focus)"
                  />
                  <span className="ml-2 text-sm text-(--portal-standard-text)">Include attributes</span>
                </label>
                
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={includeRelationships}
                    onChange={(e) => setIncludeRelationships(e.target.checked)}
                    className="rounded border-(--portal-standard-border) text-(--portal-standard-info-text) focus:ring-(--portal-standard-focus)"
                  />
                  <span className="ml-2 text-sm text-(--portal-standard-text)">Include Relationships</span>
                </label>
                
                <div>
                  <label className="block text-sm font-medium text-(--portal-standard-text) mb-2">
                    Max Attributes (0 = all)
                  </label>
                  <input
                    aria-label="Max attributes"
                    type="number"
                    value={maxAttributesPerTable}
                    onChange={(e) => setMaxAttributesPerTable(Math.min(100, Math.max(0, parseInt(e.target.value) || 0)))}
                    min="0"
                    max="100"
                    className="w-full px-3 py-2 bg-white dark:bg-(--portal-standard-border)/60 border border-(--portal-standard-border) rounded-md text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus)"
                  />
                </div>
              </div>
            </div>

            {/* Export Actions */}
            {hasGeneratedDiagram && (
              <div className="bg-(--portal-standard-panel) rounded-lg shadow p-4 sm:p-6">
                <h2 className="text-lg font-semibold text-(--portal-standard-text) mb-1">
                  Export
                </h2>
                <p className="mb-4 text-xs text-(--portal-standard-muted)">
                  Exports the graph scope selected above. Draw.io keeps the graph layout.
                </p>
                
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-gradient-to-r from-blue-600 to-blue-700 text-white font-semibold rounded-lg shadow-sm hover:from-blue-700 hover:to-blue-800 transition-all"
                  >
                    <ArrowDownTrayIcon className="w-5 h-5" />
                    Download
                  </button>
                  
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 transition-colors"
                  >
                    <ClipboardDocumentIcon className="w-5 h-5" />
                    Copy to clipboard
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Preview Panel */}
          <div className="min-w-0 lg:col-span-3">
            <div className="bg-(--portal-standard-panel) rounded-lg shadow">
              <div className="border-b border-(--portal-standard-border) px-6 py-4 flex flex-wrap items-center justify-between gap-4">
                <h2 className="text-lg font-semibold text-(--portal-standard-text)">Preview</h2>

                <div role="group" aria-label="Diagram view" className="inline-flex overflow-hidden rounded-md border border-(--portal-standard-border)">
                  {PREVIEW_MODES.map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      aria-pressed={viewMode === mode.id}
                      onClick={() => setViewMode(mode.id)}
                      className={
                        'h-9 px-3 text-sm font-medium border-r border-(--portal-standard-border) last:border-r-0 ' +
                        (viewMode === mode.id
                          ? 'bg-(--portal-standard-action) text-white'
                          : 'bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30')
                      }
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>

                {graphPreviewEnabled ? (
                  <button
                    type="button"
                    onClick={() => setIsPreviewExpanded(true)}
                    className="h-9 px-3 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-sm font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                    title="Open the graph in a larger window"
                  >
                    Large view
                  </button>
                ) : null}

                {canZoomPreview ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleZoomOut}
                      disabled={zoomOutDisabled}
                      className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50 disabled:cursor-not-allowed"
                      aria-label="Zoom out"
                      title="Zoom out"
                    >
                      −
                    </button>

                    <div className="min-w-[4.25rem] h-9 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-sm font-medium text-(--portal-standard-text)">
                      {Math.round(previewZoom * 100)}%
                    </div>

                    <button
                      type="button"
                      onClick={handleZoomIn}
                      disabled={zoomInDisabled}
                      className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50 disabled:cursor-not-allowed"
                      aria-label="Zoom in"
                      title="Zoom in"
                    >
                      +
                    </button>

                    <button
                      type="button"
                      onClick={() => setIsPreviewExpanded(true)}
                      className="h-9 px-3 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-sm font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                      title="Open the diagram in a larger window"
                    >
                      Large view
                    </button>
                  </div>
                ) : null}
              </div>
              
              <div className="p-4 sm:p-6">
                {loading && (
                  <div className="text-center py-12 text-(--portal-standard-muted)">
                    Loading environments...
                  </div>
                )}

                {!loading && !lastSolution && selectedSolution && (
                  <div className="text-center py-12 text-(--portal-standard-muted)">
                    Loading solution tables...
                  </div>
                )}

                {!loading && !graphPreviewEnabled && !hasGeneratedDiagram && !mermaidPreviewEnabled && (
                  <div className="text-center py-12 text-(--portal-standard-muted)">
                    Select an environment and solution to load tables, then choose a table to preview the ERD.
                  </div>
                )}

                {(graphPreviewEnabled || hasGeneratedDiagram || mermaidPreviewEnabled) && (
                  <div className="min-h-[500px]">
                    {graphPreviewEnabled && graph ? (
                      <div className="space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-(--portal-standard-text)">
                          <span>
                            {graph.nodes.length} {graph.nodes.length === 1 ? 'table' : 'tables'}, {graph.edges.length} {graph.edges.length === 1 ? 'relationship' : 'relationships'} shown.
                            Drag cards to rearrange; scroll or pinch to zoom.
                          </span>
                          {graph.omittedTables > 0 ? (
                            <span role="status" className="rounded border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) px-2 py-1 text-(--portal-standard-warning-text)">
                              Showing the first {graph.nodes.length} tables; {graph.omittedTables} more omitted. Choose a narrower scope to see them.
                            </span>
                          ) : null}
                        </div>
                        <ErdGraphCanvas
                          graph={graph}
                          focusTable={selectedPreviewTable}
                          inspectedTable={detailsTableName}
                          onInspectTable={setInspectedTable}
                          onFocusTable={selectFocusTable}
                        />
                        {renderTableDetails()}
                      </div>
                    ) : mermaidPreviewEnabled ? (
                      <div className="space-y-4">
                        {(() => {
                          if (!lastSolution || !selectedPreviewTable) return null
                          const table = lastSolution.tables.find((t) => t.logicalName === selectedPreviewTable)
                          if (!table) return null

                          return (
                            <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-(--portal-standard-muted)">
                                  Focused table (drives the preview)
                                </div>
                                <div className="mt-0.5 text-sm font-semibold text-(--portal-standard-text) truncate" title={table.displayName}>
                                  {table.displayName || table.logicalName}
                                </div>
                                <div className="mt-0.5 text-xs text-(--portal-standard-muted)">
                                  Logical name:{' '}
                                  <span className="font-mono break-all" title={table.logicalName}>
                                    {table.logicalName}
                                  </span>
                                </div>
                                <div className="mt-1 text-xs text-(--portal-standard-muted)">
                                  Graph shows this table’s relationships to other tables in the solution.
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <div className="text-xs text-(--portal-standard-muted)">
                                  Columns (in table):{' '}
                                  <span className="text-(--portal-standard-text) font-medium">{table.attributes.length}</span>
                                </div>
                                <div className="text-xs text-(--portal-standard-muted)">
                                  Relationships (from table):{' '}
                                  <span className="text-(--portal-standard-text) font-medium">{table.relationships.length}</span>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => setShowFullGraph((v) => !v)}
                                  className="h-9 px-3 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-sm font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                                >
                                  {showFullGraph ? 'Show simple graph' : 'Show full graph'}
                                </button>
                              </div>
                            </div>
                          )
                        })()}

                        {!selectedPreviewTable ? (
                          <div className="text-center py-12 text-(--portal-standard-muted) bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded-lg">
                            Select a table to preview relationships.
                          </div>
                        ) : null}

                        {selectedPreviewTable ? (
                          <div className="space-y-4">
                            <div className="min-w-0">
                              <MermaidDiagram
                                code={previewMermaidCode}
                                zoom={previewZoom}
                                autoFit={!showFullGraph}
                                onExpand={() => setIsPreviewExpanded(true)}
                              />
                            </div>

                            <div className="min-w-0">
                              {renderTableDetails()}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ) : viewMode === 'source' && hasGeneratedDiagram ? (
                      <pre tabIndex={0} aria-label={`${selectedFormat} source`} className="bg-(--portal-standard-surface) p-4 rounded-lg overflow-auto max-h-[600px] text-sm">
                        <code className="text-(--portal-standard-text)">{currentDiagram}</code>
                      </pre>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {isPreviewExpanded && (mermaidPreviewEnabled || graphPreviewEnabled) ? (
        <Dialog open={isPreviewExpanded} onOpenChange={(open) => { if (!open) setIsPreviewExpanded(false) }}>
          <DialogContent
            unstyled
            showClose={false}
            className="w-full max-w-7xl h-[85vh] rounded-lg bg-(--portal-standard-panel) shadow-xl border border-(--portal-standard-border) flex flex-col"
          >
            <div className="px-4 py-3 border-b border-(--portal-standard-border) flex items-center justify-between gap-3">
              <div className="min-w-0">
                <DialogTitle className="text-sm font-semibold text-(--portal-standard-text) truncate">
                  Large preview
                </DialogTitle>
                <DialogDescription className="text-xs text-(--portal-standard-muted)">
                  {graphPreviewEnabled ? 'Drag to pan, scroll to zoom' : `Zoom: ${Math.round(previewZoom * 100)}%`} (Esc to close)
                </DialogDescription>
              </div>

              <div className="flex items-center gap-2">
                {mermaidPreviewEnabled ? (
                  <>
                <button
                  type="button"
                  onClick={handleZoomOut}
                  disabled={zoomOutDisabled}
                  className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50 disabled:cursor-not-allowed"
                  aria-label="Zoom out"
                  title="Zoom out"
                >
                  −
                </button>

                <div className="min-w-[4.25rem] h-9 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-sm font-medium text-(--portal-standard-text)">
                  {Math.round(previewZoom * 100)}%
                </div>

                <button
                  type="button"
                  onClick={handleZoomIn}
                  disabled={zoomInDisabled}
                  className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50 disabled:cursor-not-allowed"
                  aria-label="Zoom in"
                  title="Zoom in"
                >
                  +
                </button>

                <button
                  type="button"
                  onClick={() => setPreviewZoom(1)}
                  className="h-9 px-3 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-sm font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                  title="Reset zoom"
                >
                  Reset
                </button>
                  </>
                ) : null}

                <button
                  type="button"
                  onClick={() => setIsPreviewExpanded(false)}
                  className="h-9 px-3 inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-sm font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                  title="Close"
                >
                  Close
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 p-4">
              {graphPreviewEnabled && graph ? (
                <ErdGraphCanvas
                  graph={graph}
                  focusTable={selectedPreviewTable}
                  inspectedTable={detailsTableName}
                  onInspectTable={setInspectedTable}
                  onFocusTable={selectFocusTable}
                  height="100%"
                />
              ) : (
                <MermaidDiagram
                  code={previewMermaidCode}
                  zoom={previewZoom}
                  autoFit={!showFullGraph}
                  height="100%"
                />
              )}
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}
