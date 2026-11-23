/**
 * Represents a Dataverse table (entity) in the solution
 */
export interface DataverseTable {
  /** Logical name of the table */
  logicalName: string
  /** Display name of the table */
  displayName: string
  /** Schema name */
  schemaName?: string
  /** Is this an intersect table for Many-to-Many relationships */
  isIntersect?: boolean
  /** Attributes (columns) in the table */
  attributes: DataverseAttribute[]
  /** Relationships this table participates in */
  relationships: DataverseRelationship[]
}

/**
 * Represents an attribute (column) in a Dataverse table
 */
export interface DataverseAttribute {
  /** Logical name of the attribute */
  logicalName: string
  /** Display name of the attribute */
  displayName: string
  /** Data type (String, Int, Lookup, etc.) */
  type: string
  /** For lookup/customer/owner attributes: target entity logical names */
  lookupTargets?: string[]
  /** Is this the primary ID attribute */
  isPrimaryId: boolean
  /** Is this the primary name attribute */
  isPrimaryName: boolean
  /** Is this attribute required */
  isRequired: boolean
}

/**
 * Represents a relationship between Dataverse tables
 */
export interface DataverseRelationship {
  /** Schema name of the relationship */
  schemaName: string
  /** Type of relationship (OneToMany, ManyToOne, ManyToMany) */
  type: 'OneToMany' | 'ManyToOne' | 'ManyToMany'
  /** Logical name of the related table */
  relatedTable: string
  /** Intersect table name (for ManyToMany relationships) */
  intersectTable?: string
  /** Lookup column on the "many" table that implements a one-to-many relationship */
  lookupColumn?: string
}

/**
 * Represents a Dataverse solution
 */
export interface DataverseSolution {
  /** Unique name of the solution */
  uniqueName: string
  /** Display name of the solution */
  displayName: string
  /** Version of the solution */
  version: string
  /** Publisher prefix */
  publisherPrefix: string
  /** Tables included in the solution */
  tables: DataverseTable[]
}

/**
 * Configuration for ERD generation
 */
export interface ERDConfig {
  /** Format of the output (mermaid, plantuml, graphviz, drawio) */
  format: 'mermaid' | 'plantuml' | 'graphviz' | 'drawio'
  /** Whether to include attributes in the diagram */
  includeAttributes: boolean
  /** Whether to include relationships */
  includeRelationships: boolean
  /** Maximum number of attributes to show per table (0 = all) */
  maxAttributesPerTable: number
  /** Optional: logical name of the table to fully expand in Mermaid preview */
  focusTableLogicalName?: string
  /** Optional: table positions (from the interactive graph layout) used by the draw.io export */
  layout?: Record<string, { x: number; y: number }>
}
