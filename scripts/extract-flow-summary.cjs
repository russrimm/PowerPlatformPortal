/**
 * Extract minimal flow summary from large flow definition JSON
 * Use this to reduce token count before sending to reasoning models
 */

/**
 * Analyze expression for security and performance risks
 * @param {string} expr - Expression string
 * @param {string} actionName - Name of the action containing this expression
 * @returns {Object} Risk analysis
 */
function analyzeExpression(expr, actionName) {
  if (!expr || typeof expr !== 'string') return null;
  
  const risks = [];
  const patterns = [];
  
  // Security risks
  if (expr.includes('concat(') && /SELECT|INSERT|UPDATE|DELETE/i.test(expr)) {
    risks.push('Potential SQL injection - string concatenation in SQL query');
  }
  if (/secret|password|key|token|credential/i.test(expr) && !expr.includes('@parameters') && !expr.includes('@variables')) {
    risks.push('Potential hardcoded credential');
  }
  if (expr.includes('http://') && !expr.includes('localhost')) {
    risks.push('Insecure HTTP endpoint (use HTTPS)');
  }
  if (/base64\(|decodeBase64\(/i.test(expr) && /secret|password|key/i.test(expr)) {
    risks.push('Base64 encoding of sensitive data (not encryption)');
  }
  
  // Performance risks
  if (expr.includes('Filter(') && (expr.match(/&&/g) || []).length > 2) {
    risks.push('Complex filter with multiple conditions - check delegation');
  }
  if (/Set\s*\(\s*(\w+)\s*,\s*\1\s*[+\-*\/]/.test(expr)) {
    risks.push('Variable increment/decrement pattern detected - may be in loop');
  }
  if (expr.includes('ForAll(') && expr.includes('Patch(')) {
    risks.push('Patch inside ForAll - consider Collect + Patch pattern');
  }
  
  // Best practice patterns
  if (expr.includes('@{') && expr.includes('}')) {
    patterns.push('Dynamic content reference');
  }
  if (expr.includes('@triggerOutputs()')) {
    patterns.push('Trigger output reference');
  }
  if (expr.includes('@body(')) {
    patterns.push('Action body reference');
  }
  
  if (risks.length === 0 && patterns.length === 0) return null;
  
  return {
    action: actionName,
    length: expr.length,
    risks: risks.length > 0 ? risks : undefined,
    patterns: patterns.length > 0 ? patterns : undefined,
    sample: risks.length > 0 ? expr.substring(0, 300) + (expr.length > 300 ? '...' : '') : undefined
  };
}

/**
 * Extract expressions from action inputs/conditions
 * @param {Object} action - Action definition
 * @param {string} actionName - Name of the action
 * @returns {Array} Array of expression analyses
 */
function extractActionExpressions(action, actionName) {
  const expressions = [];
  
  function scanObject(obj, path = '') {
    if (!obj || typeof obj !== 'object') return;
    
    for (const [key, value] of Object.entries(obj)) {
      const currentPath = path ? `${path}.${key}` : key;
      
      if (typeof value === 'string') {
        // Always analyze strings - expressions AND plain values
        // Expression analysis will catch both @{} patterns and security issues in plain strings
        const analysis = analyzeExpression(value, `${actionName}.${currentPath}`);
        if (analysis) expressions.push(analysis);
      } else if (typeof value === 'object' && value !== null) {
        // Recursively scan nested objects (but limit depth to avoid huge objects)
        if (path.split('.').length < 5) {
          scanObject(value, currentPath);
        }
      }
    }
  }
  
  // Scan inputs
  if (action.inputs) scanObject(action.inputs, 'inputs');
  
  // Scan conditions (for If/Switch actions)
  if (action.expression) {
    const analysis = analyzeExpression(JSON.stringify(action.expression), `${actionName}.condition`);
    if (analysis) expressions.push(analysis);
  }
  
  return expressions;
}

/**
 * @param {Object} flowJson - Full flow definition JSON
 * @param {Object} options - Extraction options
 * @returns {Object} Minimal summary for analysis
 */
function extractFlowSummary(flowJson, options = {}) {
  const {
    includeExpressions = true,  // Analyze expressions for risks
    maxExpressionSamples = 10    // Limit expression samples to prevent bloat
  } = options;
  
  const props = flowJson.properties || {}
  const definition = props.definition || {}
  const actions = definition.actions || {}
  const triggers = definition.triggers || {}
  
  // Extract action types and counts
  const actionSummary = {}
  Object.entries(actions).forEach(([key, action]) => {
    const type = action.type || 'Unknown'
    actionSummary[type] = (actionSummary[type] || 0) + 1
  })
  
  // Extract trigger types
  const triggerSummary = {}
  Object.entries(triggers).forEach(([key, trigger]) => {
    const type = trigger.type || 'Unknown'
    triggerSummary[type] = (triggerSummary[type] || 0) + 1
  })
  
  // Extract connection references
  const connections = Object.keys(props.connectionReferences || {})
  
  // Extract parameters (without default values to save space)
  const params = Object.keys(definition.parameters || {})
  
  const summary = {
    metadata: {
      schema: definition.$schema,
      contentVersion: definition.contentVersion,
      totalActions: Object.keys(actions).length,
      totalTriggers: Object.keys(triggers).length,
      totalConnections: connections.length,
      totalParameters: params.length
    },
    actionTypes: actionSummary,
    triggerTypes: triggerSummary,
    connectionReferences: connections,
    parameterNames: params,
    // Only include action NAMES (not full definitions)
    actionNames: Object.keys(actions),
    triggerNames: Object.keys(triggers)
  };
  
  // Analyze expressions for security/performance issues
  if (includeExpressions) {
    const allExpressions = [];
    
    Object.entries(actions).forEach(([actionName, action]) => {
      const actionExpressions = extractActionExpressions(action, actionName);
      allExpressions.push(...actionExpressions);
    });
    
    // Only include expressions with risks (and limit total)
    const riskyExpressions = allExpressions
      .filter(expr => expr.risks && expr.risks.length > 0)
      .slice(0, maxExpressionSamples);
    
    if (riskyExpressions.length > 0) {
      summary.expressionAnalysis = {
        totalAnalyzed: allExpressions.length,
        riskyCount: riskyExpressions.length,
        risks: riskyExpressions
      };
    }
  }
  
  return summary;
}

/**
 * Extract just the critical details for security/compliance review
 */
function extractSecurityReview(flowJson) {
  const props = flowJson.properties || {}
  const definition = props.definition || {}
  const params = definition.parameters || {}
  
  // Find parameters with sensitive data (secrets, keys, etc.)
  const sensitiveParams = Object.entries(params)
    .filter(([key, param]) => {
      const metadata = param.metadata || {}
      const keyLower = key.toLowerCase()
      return keyLower.includes('secret') || 
             keyLower.includes('key') || 
             keyLower.includes('password') ||
             keyLower.includes('token')
    })
    .map(([key, param]) => ({
      name: key,
      schemaName: param.metadata?.schemaName,
      description: param.metadata?.description,
      hasDefaultValue: !!param.defaultValue
    }))
  
  return {
    connections: Object.keys(props.connectionReferences || {}),
    sensitiveParameters: sensitiveParams,
    externalUrls: extractUrls(definition)
  }
}

/**
 * Extract URLs from flow definition (for security review)
 */
function extractUrls(definition) {
  const urls = new Set()
  const jsonStr = JSON.stringify(definition)
  const urlRegex = /https?:\/\/[^\s"']+/g
  const matches = jsonStr.match(urlRegex)
  if (matches) {
    matches.forEach(url => urls.add(url))
  }
  return Array.from(urls)
}

// CLI usage
if (require.main === module) {
  const fs = require('fs')
  const inputFile = process.argv[2]
  const mode = process.argv[3] || 'balanced' // 'balanced', 'security', or 'fast'
  
  if (!inputFile) {
    console.error('Usage: node extract-flow-summary.cjs <flow.json> [balanced|security|fast]')
    console.error('\nModes:')
    console.error('  balanced (default) - Include security/performance analysis')
    console.error('  security           - Security review only')
    console.error('  fast               - Metadata only, no expression analysis')
    process.exit(1)
  }
  
  const flowJson = JSON.parse(fs.readFileSync(inputFile, 'utf8'))
  
  if (mode === 'security') {
    console.log(JSON.stringify(extractSecurityReview(flowJson), null, 2))
  } else if (mode === 'fast') {
    console.log(JSON.stringify(extractFlowSummary(flowJson, { includeExpressions: false }), null, 2))
  } else {
    console.log(JSON.stringify(extractFlowSummary(flowJson, { includeExpressions: true }), null, 2))
  }
}

module.exports = { extractFlowSummary, extractSecurityReview }
