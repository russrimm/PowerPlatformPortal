export interface InventoryWhereClause {
  $type: 'where'
  FieldName: string
  Operator: string
  Values: string[]
}

export type InventoryClause =
  | InventoryWhereClause
  | { $type: 'extend'; FieldName: string; Expression: string }
  | { $type: 'project'; FieldList: string[] }
  | { $type: 'orderby'; FieldNamesAscDesc: Record<string, 'asc' | 'desc'> }
  | {
    $type: 'summarize'
    SummarizeClauseExpression: {
      OperatorName: 'count'
      OperatorFieldName: string
      FieldList: string[]
    }
  }
  | {
    $type: 'join'
    JoinKind: 'leftouter' | 'inner'
    LeftColumnName: string
    RightColumnName: string
    RightTable: InventoryQuery
  }

export interface InventoryQuery {
  TableName: 'PowerPlatformResources'
  Clauses: InventoryClause[]
  Options?: { Top: number; SkipToken?: string }
}

// JSON escaping produces a double-quoted KQL literal, including control
// characters. Only values, never caller-supplied expressions, use this boundary.
export function inventoryLiteral(value: string): string {
  return JSON.stringify(value)
}

export function inventoryWhere(FieldName: string, Operator: string, Values: string[]): InventoryWhereClause {
  return { $type: 'where', FieldName, Operator, Values }
}

/** Render the same allowlisted query tree sent to the structured inventory API. */
export function inventoryQueryKql(query: InventoryQuery): string {
  return [query.TableName, ...query.Clauses.map(clause => {
    switch (clause.$type) {
      case 'where': {
        const values = ['in', 'in~', '!in', '!in~'].includes(clause.Operator)
          ? `(${clause.Values.join(', ')})` : clause.Values.join(', ')
        return `| where ${clause.FieldName} ${clause.Operator} ${values}`
      }
      case 'extend':
        return `| extend ${clause.FieldName} = ${clause.Expression}`
      case 'project':
        return `| project ${clause.FieldList.join(', ')}`
      case 'orderby':
        return `| order by ${Object.entries(clause.FieldNamesAscDesc).map(([field, direction]) => `${field} ${direction}`).join(', ')}`
      case 'summarize': {
        const summary = clause.SummarizeClauseExpression
        return `| summarize ${summary.OperatorFieldName} = count() by ${summary.FieldList.join(', ')}`
      }
      case 'join':
        return `| join kind=${clause.JoinKind} (\n${inventoryQueryKql(clause.RightTable).split('\n').map(line => `    ${line}`).join('\n')}\n) on $left.${clause.LeftColumnName} == $right.${clause.RightColumnName}`
    }
  })].join('\n')
}
