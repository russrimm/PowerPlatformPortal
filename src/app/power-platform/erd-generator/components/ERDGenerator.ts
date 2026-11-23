import { DataverseRelationship, DataverseSolution, DataverseTable, ERDConfig } from '../types/interfaces'
import { prioritizeAttributes } from './erdGraph'

/**
 * ERD Generator for Dataverse solutions
 * Generates Entity Relationship Diagrams in various formats
 */
export class ERDGenerator {
  private config: ERDConfig

  constructor(config: Partial<ERDConfig> = {}) {
    this.config = {
      format: config.format || 'mermaid',
      includeAttributes: config.includeAttributes !== undefined ? config.includeAttributes : true,
      includeRelationships: config.includeRelationships !== undefined ? config.includeRelationships : true,
      maxAttributesPerTable: config.maxAttributesPerTable || 10,
      focusTableLogicalName: config.focusTableLogicalName,
      layout: config.layout,
    }
  }

  /** Key, name, lookup and required columns come first so a capped table stays informative. */
  private orderedAttributes(table: DataverseTable) {
    return prioritizeAttributes(table.attributes)
  }

  /**
   * Generate ERD from a Dataverse solution
   */
  public generate(solution: DataverseSolution): string {
    switch (this.config.format) {
      case 'mermaid':
        return this.generateMermaid(solution)
      case 'plantuml':
        return this.generatePlantUML(solution)
      case 'graphviz':
        return this.generateGraphviz(solution)
      case 'drawio':
        return this.generateDrawio(solution)
      default:
        throw new Error(`Unsupported format: ${this.config.format}`)
    }
  }

  /**
   * Generate ERD in Mermaid format
   */
  private generateMermaid(solution: DataverseSolution): string {
    const lines: string[] = []
    // Render as a flowchart so we can produce readable “table” boxes:
    // - Focus table shows columns (with * for PK)
    // - Neighbor/external tables show name only
    // - Relationship lines are labeled with both name and cardinality
    lines.push('flowchart LR')
    lines.push('    classDef table fill:#ffffff,stroke:#000000,color:#000000;')

    const focusLogical = this.config.focusTableLogicalName
    const renderedNodes = new Set<string>()
    const logicalToNodeId = new Map<string, string>()

    const upsertNode = (logicalName: string, displayName?: string, includeColumns?: boolean, attributes?: any[]) => {
      const nodeId = this.sanitizeTableName(logicalName)
      if (renderedNodes.has(nodeId)) return nodeId

      logicalToNodeId.set(logicalName, nodeId)
      renderedNodes.add(nodeId)

      const header = this.escapeMermaidLabel(displayName || logicalName)

      const wantColumns = !!includeColumns && Array.isArray(attributes) && attributes.length > 0
      if (!wantColumns) {
        lines.push(`    ${nodeId}["${header}"]:::table`)
        return nodeId
      }

      const max = this.config.maxAttributesPerTable
      const attrs = max > 0 ? attributes.slice(0, max) : attributes
      const rows: string[] = []
      for (const attr of attrs) {
        const pk = attr.isPrimaryId ? '* ' : ''
        const colName = this.escapeMermaidLabel(attr.displayName || attr.logicalName)
        const colType = this.escapeMermaidLabel(attr.type)
        rows.push(`${pk}${colName} (${colType})`)
      }
      if (max > 0 && attributes.length > max) {
        rows.push(`… +${attributes.length - max} more`)
      }

      const label = [header, ...rows].join('<br/>')
      lines.push(`    ${nodeId}["${label}"]:::table`)
      return nodeId
    }

    // Add tables
    for (const table of solution.tables) {
      const isFocus = !!focusLogical && table.logicalName === focusLogical
      const includeColumns = this.config.includeAttributes && isFocus
      upsertNode(table.logicalName, table.displayName, includeColumns, this.orderedAttributes(table))
    }

    // Add relationships
    if (this.config.includeRelationships) {
      const renderedEdges = new Set<string>()
      for (const table of solution.tables) {
        const sourceId = this.sanitizeTableName(table.logicalName)
        upsertNode(table.logicalName, table.displayName, false)

        for (const rel of table.relationships) {
          // Ensure target exists (stub if external)
          const targetId = this.sanitizeTableName(rel.relatedTable)
          if (!renderedNodes.has(targetId)) {
            upsertNode(rel.relatedTable, rel.relatedTable, false)
          }

          const labelBase = this.escapeMermaidLabel(rel.schemaName)
          let cardinality = ''
          let connector = '-->'
          switch (rel.type) {
            case 'OneToMany':
              cardinality = '1..*'
              connector = '-->'
              break
            case 'ManyToOne':
              cardinality = '*..1'
              connector = '-->'
              break
            case 'ManyToMany':
              cardinality = '*..*'
              connector = '---'
              break
            default:
              cardinality = ''
              connector = '-->'
          }

          const label = cardinality ? `${labelBase} (${cardinality})` : labelBase
          const edgeKey = `${sourceId}|${connector}|${label}|${targetId}`
          const reverseKey = `${targetId}|${connector}|${label}|${sourceId}`
          if (renderedEdges.has(edgeKey) || renderedEdges.has(reverseKey)) continue
          renderedEdges.add(edgeKey)
          lines.push(`    ${sourceId} ${connector}|"${label}"| ${targetId}`)
        }
      }
    }

    return lines.join('\n')
  }

  /**
   * Escape label text used inside Mermaid node/edge labels.
   * Mermaid flowchart labels support <br/> and must not contain unescaped quotes.
   */
  private escapeMermaidLabel(text: string): string {
    return String(text)
      .replace(/\r\n|\r|\n/g, ' ')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, "'")
      .trim()
  }

  /**
   * Generate ERD in PlantUML format
   */
  private generatePlantUML(solution: DataverseSolution): string {
    const lines: string[] = []
    lines.push('@startuml')
    lines.push(`title ${solution.displayName} - Entity Relationship Diagram`)
    lines.push('')

    const tablesInSolution = new Set(solution.tables.map(t => t.logicalName))

    // Add tables
    for (const table of solution.tables) {
      lines.push(`entity "${table.displayName}" as ${this.sanitizeTableName(table.logicalName)} {`)
      
      if (this.config.includeAttributes) {
        const attributes = this.config.maxAttributesPerTable > 0
          ? this.orderedAttributes(table).slice(0, this.config.maxAttributesPerTable)
          : this.orderedAttributes(table)

        for (const attr of attributes) {
          const pk = attr.isPrimaryId ? '* ' : '  '
          const required = attr.isRequired ? '{required}' : ''
          lines.push(`  ${pk}${attr.logicalName}: ${attr.type} ${required}`.trim())
        }

        if (this.config.maxAttributesPerTable > 0 && table.attributes.length > this.config.maxAttributesPerTable) {
          lines.push(`  .. ${table.attributes.length - this.config.maxAttributesPerTable} more attributes ..`)
        }
      }
      
      lines.push('}')
      lines.push('')
    }

    // Add relationships
    if (this.config.includeRelationships) {
      for (const table of solution.tables) {
        for (const rel of table.relationships) {
          if (tablesInSolution.has(rel.relatedTable)) {
            const relationship = this.mapPlantUMLRelationship(rel)
            lines.push(`${this.sanitizeTableName(table.logicalName)} ${relationship} ${this.sanitizeTableName(rel.relatedTable)}`)
          }
        }
      }
    }

    lines.push('')
    lines.push('@enduml')
    return lines.join('\n')
  }

  /**
   * Generate ERD in Graphviz DOT format
   */
  private generateGraphviz(solution: DataverseSolution): string {
    const lines: string[] = []
    lines.push('digraph ERD {')
    lines.push('  rankdir=LR;')
    lines.push('  node [shape=record];')
    lines.push('')

    const tablesInSolution = new Set(solution.tables.map(t => t.logicalName))

    // Add tables
    for (const table of solution.tables) {
      const attributes = this.config.includeAttributes
        ? (this.config.maxAttributesPerTable > 0
          ? this.orderedAttributes(table).slice(0, this.config.maxAttributesPerTable)
          : this.orderedAttributes(table))
        : []

      let label = `${table.displayName}`
      if (this.config.includeAttributes && attributes.length > 0) {
        const attrStrings = attributes.map(attr => {
          const pk = attr.isPrimaryId ? '🔑 ' : ''
          return `${pk}${attr.logicalName}: ${attr.type}`
        })
        
        if (this.config.maxAttributesPerTable > 0 && table.attributes.length > this.config.maxAttributesPerTable) {
          attrStrings.push(`... ${table.attributes.length - this.config.maxAttributesPerTable} more`)
        }
        
        label = `{${table.displayName}|${attrStrings.join('\\l')}\\l}`
      }

      lines.push(`  ${this.sanitizeTableName(table.logicalName)} [label="${label}"];`)
    }

    lines.push('')

    // Add relationships
    if (this.config.includeRelationships) {
      for (const table of solution.tables) {
        for (const rel of table.relationships) {
          if (tablesInSolution.has(rel.relatedTable)) {
            const style = rel.type === 'ManyToMany' ? 'dir=both' : 'dir=forward'
            lines.push(`  ${this.sanitizeTableName(table.logicalName)} -> ${this.sanitizeTableName(rel.relatedTable)} [label="${rel.schemaName}", ${style}];`)
          }
        }
      }
    }

    lines.push('}')
    return lines.join('\n')
  }

  /**
   * Generate ERD in draw.io (diagrams.net) XML format
   */
  private generateDrawio(solution: DataverseSolution): string {
    const lines: string[] = []
    const tablesInSolution = new Set(solution.tables.map(t => t.logicalName))
    
    // Start XML structure
    lines.push('<mxfile host="app.diagrams.net" modified="' + new Date().toISOString() + '" agent="Dataverse ERD Generator" version="24.0.0" type="device">')
    lines.push(`  <diagram name="${this.escapeXml(solution.displayName)}" id="erd-diagram">`)
    lines.push('    <mxGraphModel dx="1422" dy="794" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="827" pageHeight="1169" math="0" shadow="0">')
    lines.push('      <root>')
    lines.push('        <mxCell id="0"/>')
    lines.push('        <mxCell id="1" parent="0"/>')

    // Position tables in a grid layout.
    // Note: table heights vary with attribute counts, so we compute row height
    // dynamically to avoid overlaps in the exported draw.io diagram.
    const START_X = 40
    const START_Y = 40
    const TABLE_WIDTH = 200
    // Interactive-graph layouts reserve 280px per table, so wider exported cards cannot overlap.
    const LAYOUT_TABLE_WIDTH = 260
    const COLUMNS = 4
    const H_GAP = 20
    const V_GAP = 60
    const COLUMN_WIDTH = TABLE_WIDTH + H_GAP

    let currentX = START_X
    let currentY = START_Y
    let column = 0
    let rowMaxHeight = 0

    // Generate entity cells with IDs
    let cellId = 2
    const entityIdMap = new Map<string, number>()

    for (const table of solution.tables) {
      const entityId = cellId++
      entityIdMap.set(table.logicalName, entityId)

      // Calculate table height based on attributes
      const attributeCount = this.config.includeAttributes 
        ? Math.min(
            table.attributes.length,
            this.config.maxAttributesPerTable > 0 ? this.config.maxAttributesPerTable : table.attributes.length
          )
        : 0

      const additionalSummaryRow =
        this.config.includeAttributes &&
        this.config.maxAttributesPerTable > 0 &&
        table.attributes.length > this.config.maxAttributesPerTable
          ? 1
          : 0

      const HEADER_HEIGHT = 44
      const ROW_HEIGHT_PX = 24
      const BODY_PADDING = attributeCount > 0 ? 10 : 0
      const height = HEADER_HEIGHT + ((attributeCount + additionalSummaryRow) * ROW_HEIGHT_PX) + BODY_PADDING

      rowMaxHeight = Math.max(rowMaxHeight, height)
      const laidOut = this.config.layout?.[table.logicalName]
      const tableWidth = laidOut ? LAYOUT_TABLE_WIDTH : TABLE_WIDTH
      const position = laidOut ?? { x: currentX, y: currentY }

      // Build HTML table for entity with attributes.
      // Explicitly set text colors so the export remains readable in dark editors/themes.
      let htmlContent = `<div style="font-size: 16px; font-weight: 700; line-height: 1.2; text-align: center; padding: 8px 10px; background-color: #e1f5ff; color: #111; border-bottom: 2px solid #0e639c;">${this.escapeXml(table.displayName)}</div>`
      
      if (this.config.includeAttributes && table.attributes.length > 0) {
        const attributes = this.config.maxAttributesPerTable > 0
          ? this.orderedAttributes(table).slice(0, this.config.maxAttributesPerTable)
          : this.orderedAttributes(table)

        htmlContent += '<table style="width: 100%; font-size: 12px; color: #111; background-color: #fff; border-collapse: collapse;">'
        for (const attr of attributes) {
          const icon = attr.isPrimaryId ? '🔑 ' : ''
          const style = attr.isPrimaryId ? 'font-weight: bold;' : ''
          htmlContent += `<tr><td style="${style} padding: 4px 6px; border-bottom: 1px solid #ddd; background-color: #fff; color: #111;">${icon}${this.escapeXml(attr.logicalName)}</td><td style="padding: 4px 6px; border-bottom: 1px solid #ddd; background-color: #fff; color: #4b5563;">${this.escapeXml(attr.type)}</td></tr>`
        }

        if (this.config.maxAttributesPerTable > 0 && table.attributes.length > this.config.maxAttributesPerTable) {
          const remaining = table.attributes.length - this.config.maxAttributesPerTable
          htmlContent += `<tr><td colspan="2" style="padding: 4px 6px; font-style: italic; background-color: #fff; color: #6b7280;">...${remaining} more attributes</td></tr>`
        }
        htmlContent += '</table>'
      }

      // Create entity cell
      lines.push(
        `        <mxCell id="${entityId}" value="${this.escapeXml(htmlContent)}" style="shape=swimlane;fontStyle=1;fontSize=16;fontColor=#111111;childLayout=stackLayout;horizontal=1;startSize=${HEADER_HEIGHT};horizontalStack=0;resizeParent=1;resizeParentMax=0;resizeLast=0;collapsible=1;marginBottom=0;whiteSpace=wrap;html=1;fillColor=#dae8fc;swimlaneFillColor=#e1f5ff;strokeColor=#0e639c;" vertex="1" parent="1">`
      )
      lines.push(`          <mxGeometry x="${position.x}" y="${position.y}" width="${tableWidth}" height="${height}" as="geometry"/>`)
      lines.push('        </mxCell>')

      // Update position for next table (grid fallback only)
      column++
      if (column >= COLUMNS) {
        column = 0
        currentX = START_X
        currentY += rowMaxHeight + V_GAP
        rowMaxHeight = 0
      } else {
        currentX += COLUMN_WIDTH
      }
    }

    // Add relationships as edges
    if (this.config.includeRelationships) {
      const exportedRelationships = new Set<string>()
      for (const table of solution.tables) {
        const sourceId = entityIdMap.get(table.logicalName)
        if (!sourceId) continue

        for (const rel of table.relationships) {
          if (!tablesInSolution.has(rel.relatedTable)) continue
          // Dataverse reports a relationship from both tables; draw it once.
          const relationshipKey = `${rel.type === 'ManyToMany' ? 'm2m' : 'o2m'}|${rel.schemaName}`
          if (exportedRelationships.has(relationshipKey)) continue
          exportedRelationships.add(relationshipKey)
          
          const targetId = entityIdMap.get(rel.relatedTable)
          if (!targetId) continue
          
          const edgeId = cellId++
          
          // Determine edge style based on relationship type
          let edgeStyle = 'edgeStyle=entityRelationEdgeStyle;fontSize=12;html=1;endArrow='
          let endArrow = 'ERmany'
          
          switch (rel.type) {
            case 'OneToMany':
              endArrow = 'ERmany'
              edgeStyle += endArrow + ';startArrow=ERone;'
              break
            case 'ManyToOne':
              endArrow = 'ERone'
              edgeStyle += endArrow + ';startArrow=ERmany;'
              break
            case 'ManyToMany':
              endArrow = 'ERmany'
              edgeStyle += endArrow + ';startArrow=ERmany;'
              break
            default:
              endArrow = 'ERone'
              edgeStyle += endArrow + ';startArrow=ERone;'
          }

          lines.push(`        <mxCell id="${edgeId}" value="${this.escapeXml(rel.schemaName)}" style="${edgeStyle}" edge="1" parent="1" source="${sourceId}" target="${targetId}">`)
          lines.push('          <mxGeometry width="100" height="100" relative="1" as="geometry">')
          lines.push('            <mxPoint as="sourcePoint"/>')
          lines.push('            <mxPoint as="targetPoint"/>')
          lines.push('          </mxGeometry>')
          lines.push('        </mxCell>')
        }
      }
    }

    // Close XML structure
    lines.push('      </root>')
    lines.push('    </mxGraphModel>')
    lines.push('  </diagram>')
    lines.push('</mxfile>')

    return lines.join('\n')
  }

  /**
   * Escape XML special characters
   */
  private escapeXml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
  }

  /**
   * Sanitize table names for diagram formats
   */
  private sanitizeTableName(name: string): string {
    return name.replace(/[^a-zA-Z0-9_]/g, '_')
  }

  /**
   * Map Dataverse types to Mermaid types
   */
  private mapToMermaidType(type: string): string {
    const typeMap: { [key: string]: string } = {
      'string': 'string',
      'int': 'int',
      'decimal': 'decimal',
      'datetime': 'datetime',
      'boolean': 'boolean',
      'lookup': 'guid',
      'picklist': 'int',
      'money': 'decimal',
    }
    return typeMap[type.toLowerCase()] || 'string'
  }

  /**
   * Map relationship to Mermaid cardinality notation
   */
  private mapMermaidRelationship(rel: DataverseRelationship): string {
    switch (rel.type) {
      case 'OneToMany':
        return '||--o{'
      case 'ManyToOne':
        return '}o--||'
      case 'ManyToMany':
        return '}o--o{'
      default:
        return '||--||'
    }
  }

  /**
   * Map relationship to PlantUML notation
   */
  private mapPlantUMLRelationship(rel: DataverseRelationship): string {
    switch (rel.type) {
      case 'OneToMany':
        return '||--o{'
      case 'ManyToOne':
        return '}o--||'
      case 'ManyToMany':
        return '}o--o{'
      default:
        return '||--||'
    }
  }
}
