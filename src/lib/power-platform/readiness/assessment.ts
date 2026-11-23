import type { AssessmentEvidence, Evidence, EvidenceFinding, ReadinessAssessment } from './contracts'

export function compareSolutionVersions(source: string, target: string): -1 | 0 | 1 | null {
  const pattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}\.\d{1,5}$/
  if (!pattern.test(source) || !pattern.test(target)) return null
  const left = source.split('.').map(Number)
  const right = target.split('.').map(Number)
  if ([...left, ...right].some(part => part > 65_535)) return null
  for (let index = 0; index < 4; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1
  }
  return 0
}

export function assessReadiness(input: AssessmentEvidence): ReadinessAssessment {
  const findings: EvidenceFinding[] = []
  function finding(
    id: string, category: EvidenceFinding['category'], status: EvidenceFinding['status'],
    title: string, detail: string, source: string, affectedComponents: string[] = [],
  ) {
    const labeledComponents = affectedComponents.map(componentId => {
      const workflow = input.workflows.items.find(item => item.id === componentId)
      return workflow ? `${workflow.displayName} (${workflow.id})` : componentId
    })
    findings.push({ id, category, status, title, detail, source, affectedComponents: [...new Set(labeledComponents)].sort() })
  }
  function evidenceGap(key: string, evidence: Evidence<unknown>, category: EvidenceFinding['category'], source: string) {
    if (evidence.state !== 'complete') {
      finding(`evidence:${key}`, category, 'incomplete', `${source} evidence is ${evidence.state}`,
        'This evidence is not complete. Missing, denied, unsupported, malformed, or bounded results cannot establish readiness.', source)
    }
  }
  const evidenceSets: [string, Evidence<unknown>, EvidenceFinding['category'], string][] = [
    ['target-solutions', input.targetSolutions, 'solution', 'Target Dataverse solutions'],
    ['components', input.components, 'solution', 'Source solution components'],
    ['dependencies', input.dependencies, 'dependencies', 'Source RetrieveMissingDependencies'],
    ['source-connections', input.sourceConnections, 'connections', 'Source connection-reference metadata'],
    ['target-connections', input.targetConnections, 'connections', 'Target connection-reference metadata'],
    ['source-variables', input.sourceVariables, 'variables', 'Source variable metadata'],
    ['target-variables', input.targetVariables, 'variables', 'Target variable metadata'],
    ['workflows', input.workflows, 'connections', 'Source solution cloud-flow definitions'],
    ['source-configuration', input.sourceConfiguration, 'configuration', 'Source environment metadata'],
    ['target-configuration', input.targetConfiguration, 'configuration', 'Target environment metadata'],
    ['history', input.history, 'history', 'Target solution import history'],
  ]
  for (const args of evidenceSets) evidenceGap(...args)

  if (input.source.id.toLowerCase() === input.target.id.toLowerCase() ||
      (input.source.instanceUrl && input.target.instanceUrl &&
       input.source.instanceUrl.toLowerCase() === input.target.instanceUrl.toLowerCase())) {
    finding('scope:same-environment', 'solution', 'blocked', 'Source and target must differ',
      'The selected scopes resolve to the same environment.', 'Authorized environment metadata')
  }
  if (!input.source.instanceUrl || !input.target.instanceUrl) {
    finding('scope:dataverse-unavailable', 'solution', 'incomplete', 'Dataverse metadata is unavailable',
      'Both environments must have a verified Dataverse URL.', 'Authorized environment metadata')
  }

  const targetMatches = input.targetSolutions.items.filter(item => item.uniqueName === input.solution.uniqueName)
  if (compareSolutionVersions(input.solution.version, input.solution.version) === null) {
    finding('solution:source-version-invalid', 'solution', 'incomplete', 'Source solution version cannot be compared',
      'A four-part Dataverse solution version was not available.', 'Source Dataverse solution metadata')
  }
  if (targetMatches.length > 1) {
    finding('solution:ambiguous', 'solution', 'incomplete', 'Target solution match is ambiguous',
      'Multiple target records share the selected unique name.', 'Target Dataverse solutions')
  } else if (targetMatches.length === 1) {
    const target = targetMatches[0]
    const comparison = compareSolutionVersions(input.solution.version, target.version)
    finding('solution:version', 'solution', comparison === null ? 'incomplete' : comparison < 0 ? 'blocked' : 'info',
      comparison === null ? 'Solution versions cannot be compared' : comparison < 0 ? 'Target solution version is newer'
        : comparison === 0 ? 'Solution versions match' : 'Source solution version is newer',
      `Source version: ${input.solution.version}. Target version: ${target.version}. Version comparison alone does not prove import compatibility.`,
      'Dataverse solution metadata', [input.solution.uniqueName])
    if (target.isManaged !== input.solution.isManaged) {
      finding('solution:managed-mode', 'solution', 'needs-configuration', 'Managed state differs',
        'Source and target have different managed states. Review the intended export package and import strategy; no package has been exported or imported.',
        'Dataverse solution metadata', [input.solution.uniqueName])
    }
  } else if (input.targetSolutions.state === 'complete') {
    finding('solution:not-installed', 'solution', 'info', 'Solution is not installed in the target',
      'No target solution has this unique name. This is a first-install candidate, not proof that its prerequisites are available.',
      'Target Dataverse solutions', [input.solution.uniqueName])
  }

  if (input.dependencies.items.length) {
    finding('dependencies:source-missing', 'dependencies', 'needs-configuration', 'Source packaging has external dependencies',
      `${input.dependencies.items.length} required component relationships are outside the selected source solution. Review prerequisite solutions and packaging; this function does not assess the target.`,
      'Source RetrieveMissingDependencies(SolutionUniqueName)',
      input.dependencies.items.flatMap(item => [item.dependentId, item.requiredId]))
  }
  finding('dependencies:scope', 'dependencies', 'info', 'Target dependency compatibility is not validated',
    'RetrieveMissingDependencies reports required components not included in the source solution. It is not a target import validation or a Solution Checker run.',
    'Assessment scope')

  function ensureHydrated(ids: string[], hydrated: string[], category: 'connections' | 'variables', name: string) {
    const seen = new Set(hydrated.map(id => id.toLowerCase()))
    const missing = ids.filter(id => !seen.has(id.toLowerCase()))
    if (missing.length) finding(`components:${name}`, category, 'incomplete', `${name} metadata is missing`,
      'Selected solution components were not returned by the metadata read. They may be inaccessible or unsupported; they are not assumed absent.',
      'Source solution component correlation', missing)
  }
  ensureHydrated(input.components.items.filter(item => item.type === 10039).map(item => item.id),
    input.sourceConnections.items.map(item => item.id), 'connections', 'Connection reference')
  ensureHydrated(input.components.items.filter(item => item.type === 380).map(item => item.id),
    input.sourceVariables.items.map(item => item.id), 'variables', 'Variable definition')
  ensureHydrated(input.components.items.filter(item => item.type === 29).map(item => item.id),
    input.workflows.items.map(item => item.id), 'connections', 'Workflow')

  const missingWorkflowReferences = new Map<string, string[]>()
  for (const workflow of input.workflows.items) {
    if (!workflow.parsed) {
      finding(`workflow:${workflow.id}`, 'connections', 'incomplete', 'Workflow connection impact is unavailable',
        'This workflow is unsupported or its connection-reference definition could not be parsed. Its dependencies are not assumed empty.',
        'Source solution cloud-flow definition', [workflow.id])
    }
    for (const name of workflow.connectionReferenceNames) {
      if (!input.sourceConnections.items.some(item => item.logicalName === name)) {
        const impacted = missingWorkflowReferences.get(name) ?? []
        impacted.push(workflow.id)
        missingWorkflowReferences.set(name, impacted)
      }
    }
  }
  for (const [name, workflows] of missingWorkflowReferences) {
    finding(`workflow:reference:${name}`, 'connections', 'incomplete', 'Referenced connection metadata is missing',
      'Selected solution flows reference a connection reference whose metadata was not returned.',
      'Source solution cloud-flow definition', [...workflows, name])
  }
  const unsupportedImpact = input.components.items.filter(item => item.type === 300 || item.type === 10076)
  if (unsupportedImpact.length) {
    finding('connections:unsupported-components', 'connections', 'incomplete', 'Some component connection impacts are not assessed',
      'Canvas app and agent definitions are outside this cloud-flow metadata assessment. Review their connection dependencies separately.',
      'Source solution component inventory', unsupportedImpact.map(item => item.id))
  }
  for (const connection of input.sourceConnections.items) {
    const target = input.targetConnections.items.filter(item => item.logicalName === connection.logicalName)
    const affected = [connection.logicalName, ...input.workflows.items
      .filter(item => item.connectionReferenceNames.includes(connection.logicalName)).map(item => item.id)]
    if (target.length > 1) {
      finding(`connection:${connection.logicalName}`, 'connections', 'incomplete', 'Target connection reference is ambiguous',
        'Multiple records match the source logical name.', 'Target connection-reference metadata', affected)
    } else if (input.targetConnections.state === 'complete' && (!target.length || !target[0].hasConnection || !target[0].isActive)) {
      finding(`connection:${connection.logicalName}`, 'connections', 'needs-configuration', 'Target connection reference needs configuration',
        'The target reference is missing, inactive, or has no connection identifier. Configure the appropriate target connection before release.',
        'Target connection-reference metadata', affected)
    } else if (!connection.connectorId || (target.length && !target[0].connectorId)) {
      finding(`connection:${connection.logicalName}`, 'connections', 'incomplete', 'Connector identity is unavailable',
        'Source or target reference metadata does not identify the connector. A stored connection identifier alone is insufficient.',
        'Source and target connection-reference metadata', affected)
    } else if (target.length && connection.connectorId !== target[0].connectorId) {
      finding(`connection:${connection.logicalName}`, 'connections', 'needs-configuration', 'Connector metadata differs',
        'The source and target references identify different connectors. Review the target binding.',
        'Source and target connection-reference metadata', affected)
    }
  }
  finding('connections:health-not-assessed', 'connections', 'info', 'Live connection health is not assessed',
    'A stored connection identifier does not prove authentication, ownership, sharing, permissions, or runtime connectivity. No connector calls were executed.',
    'Assessment scope')

  for (const variable of input.sourceVariables.items) {
    const matches = input.targetVariables.items.filter(item => item.schemaName === variable.schemaName)
    const id = `variable:${variable.schemaName}`
    const affected = [variable.schemaName]
    if (matches.length > 1) {
      finding(id, 'variables', 'incomplete', 'Target variable definition is ambiguous',
        'Multiple target definitions have the same schema name.', 'Target variable metadata', affected)
    } else if (!matches.length) {
      if (input.targetVariables.state === 'complete') finding(id, 'variables', 'needs-configuration', 'Target variable definition is missing',
        'Review target configuration for this source solution variable. No variable values were retrieved or returned.',
        'Target variable metadata', affected)
    } else {
      const target = matches[0]
      if (target.type !== variable.type) finding(`${id}:type`, 'variables', 'blocked', 'Variable types differ',
        'The source and target use different variable types for the same schema name.', 'Source and target variable metadata', affected)
      if (target.type === 100000005 || variable.type === 100000005) {
        finding(`${id}:secret`, 'variables', 'incomplete', 'Secret variable requires separate validation',
          target.hasCurrent === true
            ? 'Current-value record metadata exists. Secret contents, resolution, and permissions were not accessed or validated.'
            : 'No confirmed current-value record metadata is available. Secret contents, resolution, and permissions were not accessed.',
          'Secret variable metadata only', affected)
      } else if (target.hasCurrent === null || target.hasDefault === null) {
        finding(`${id}:presence`, 'variables', 'incomplete', 'Variable configuration presence is unknown',
          'The bounded metadata read did not establish configuration presence.', 'Target variable metadata', affected)
      } else if (!target.hasCurrent && !target.hasDefault) {
        finding(`${id}:presence`, 'variables', 'needs-configuration', 'Target variable configuration is missing',
          'No nonempty default or current configuration was found. Values were not retrieved or compared.',
          'Target variable presence query', affected)
      }
    }
  }
  if (input.components.items.some(item => item.type === 381) && !input.components.items.some(item => item.type === 380)) {
    finding('variables:unresolved-value-components', 'variables', 'incomplete', 'Variable value components require review',
      'The solution includes value components without a visible variable definition component. Their definitions were not inferred.',
      'Source solution component inventory')
  }

  for (const name of ['adminMode', 'backgroundOperationsState', 'type', 'state'] as const) {
    if (!input.sourceConfiguration.items.some(item => item.name === name) ||
        !input.targetConfiguration.items.some(item => item.name === name)) {
      finding(`configuration:missing:${name}`, 'configuration', 'incomplete', `${name} comparison is unavailable`,
        'The selected setting was not returned for both environments. No baseline compliance is inferred.',
        'Authenticated environment metadata')
    }
  }
  for (const source of input.sourceConfiguration.items) {
    const target = input.targetConfiguration.items.find(item => item.name === source.name)
    if (!target) continue
    if (target.value !== source.value) finding(`configuration:${source.name}`, 'configuration', 'info',
      `${source.name} differs`, `Source: ${source.value}. Target: ${target.value}. This is a factual difference, not approved-baseline compliance.`,
      'Authenticated environment metadata')
  }
  const latest = [...input.history.items].sort((a, b) =>
    Date.parse(b.startedAt) - Date.parse(a.startedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0]
  if (latest) {
    finding('history:latest', 'history', latest.status !== 'completed' || latest.result === 'unknown' ? 'incomplete'
      : latest.result === 'failure' ? 'needs-configuration' : 'info',
    'Latest observed target import', `Import started at ${latest.startedAt}; status: ${latest.status}; result: ${latest.result}. Historical success does not predict the next import.`,
    'Target msdyn_solutionhistories', [latest.id])
  } else if (input.history.state === 'complete') {
    finding('history:none', 'history', 'info', 'No matching target import history was found',
      'No import records were returned for this target solution identifier. This does not establish readiness or prove that no older import occurred.',
      'Target msdyn_solutionhistories')
  }
  finding('assessment:scope', 'solution', 'info', 'Read-only metadata review, not deployment approval',
    'No solution export, import, Solution Checker, live connection test, or approved-baseline compliance check was performed. Ready for review means only that the scoped metadata checks have no unresolved findings.',
    'Assessment scope')

  const truncated = findings.length > 500
  const complete = evidenceSets.every(([, evidence]) => evidence.state === 'complete') &&
    !findings.some(item => item.status === 'incomplete') && !truncated
  const status: ReadinessAssessment['status'] = findings.some(item => item.status === 'blocked') ? 'blocked'
    : !complete ? 'evidence-incomplete'
      : findings.some(item => item.status === 'needs-configuration') ? 'needs-configuration' : 'ready-for-review'
  let returnedFindings = findings
  if (truncated) {
    const priority = { blocked: 0, incomplete: 1, 'needs-configuration': 2, info: 3 }
    returnedFindings = [...findings].sort((a, b) =>
      priority[a.status] - priority[b.status] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, 499)
    returnedFindings.push({
      id: 'assessment:findings-truncated', category: 'solution', status: 'incomplete',
      title: 'Finding limit reached', detail: 'Only the highest-priority 499 findings are shown. This assessment is incomplete.',
      source: 'Assessment size limit', affectedComponents: [],
    })
  }
  returnedFindings.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return {
    tenantId: input.tenantId, source: input.source, target: input.target, solution: input.solution,
    capturedAt: input.capturedAt, status, findings: returnedFindings, complete,
  }
}
