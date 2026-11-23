/**
 * Extract metadata + intelligent formula analysis from .msapp files (Canvas Apps)
 * .msapp files are ZIP archives - analyze formulas for security/performance risks
 */

const AdmZip = require('adm-zip')
const fs = require('fs')
const path = require('path')

/**
 * Analyze a Power Apps formula for security and performance risks
 * @param {string} formula - Formula expression
 * @param {string} context - Context (e.g., "Screen1.Button1.OnSelect")
 * @returns {Object|null} Risk analysis or null if no risks
 */
function analyzeFormula(formula, context) {
  if (!formula || typeof formula !== 'string') return null;
  
  const risks = [];
  const patterns = [];
  
  // Security patterns
  if ((formula.includes('Concat(') || formula.includes('&')) && /SELECT|INSERT|UPDATE|DELETE/i.test(formula)) {
    risks.push('Potential SQL injection - string concatenation in SQL operation');
  }
  
  if (/secret|password|key|token/i.test(formula) && !formula.includes('varSecure') && !formula.includes('param')) {
    risks.push('Potential hardcoded credential or API key');
  }
  
  if (/http:\/\//i.test(formula) && !formula.includes('https://')) {
    risks.push('Insecure HTTP endpoint (use HTTPS)');
  }
  
  if (formula.includes('Text(') && /password|secret|key/i.test(formula)) {
    risks.push('Potential credential exposure via Text() conversion');
  }
  
  // Performance anti-patterns
  if (formula.includes('ForAll(') && formula.includes('Patch(')) {
    risks.push('Inefficient: Patch inside ForAll (use Collect + single Patch with table)');
  }
  
  // Count && operators more accurately
  const andCount = (formula.match(/&&/g) || []).length;
  if (formula.includes('Filter(') && andCount >= 3) {
    risks.push(`Complex filter with ${andCount + 1} AND conditions - may not delegate (returns only 500 records)`);
  }
  
  if (formula.includes('LookUp(') && formula.includes('ForAll(')) {
    risks.push('Performance warning: LookUp inside ForAll creates N+1 query pattern');
  }
  
  if (/Set\(.*,.*\+\s*1\)/i.test(formula) && context.includes('Gallery')) {
    risks.push('Variable increment pattern in gallery - consider using CountRows() instead');
  }
  
  // Best practice patterns (positive signals)
  if (formula.includes('Concurrent(')) {
    patterns.push('Good: Using Concurrent() for parallel operations');
  }
  
  if (formula.includes('With(')) {
    patterns.push('Good: Using With() for context variables');
  }
  
  if (risks.length === 0 && patterns.length === 0) return null;
  
  return {
    context: context,
    length: formula.length,
    risks: risks.length > 0 ? risks : undefined,
    patterns: patterns.length > 0 ? patterns : undefined,
    sample: risks.length > 0 ? formula.substring(0, 300) + (formula.length > 300 ? '...' : '') : undefined
  };
}

/**
 * Extract formulas from a Canvas App control JSON
 * @param {Object} control - Control definition
 * @param {string} screenName - Screen name for context
 * @returns {Array} Array of formula analyses
 */
function extractControlFormulas(control, screenName) {
  const formulas = [];
  
  function scanControl(ctrl, path = '') {
    if (!ctrl || typeof ctrl !== 'object') return;
    
    // Control properties that contain formulas
    const formulaProperties = ['OnSelect', 'OnVisible', 'Items', 'Default', 'Text', 'OnChange', 'DisplayMode', 'Visible', 'OnStart', 'OnHidden', 'OnSuccess', 'OnFailure'];
    
    for (const [key, value] of Object.entries(ctrl)) {
      const currentPath = path ? `${path}.${key}` : key;
      
      if (formulaProperties.includes(key) && typeof value === 'string') {
        const analysis = analyzeFormula(value, `${screenName}.${currentPath}`);
        if (analysis) formulas.push(analysis);
      } else if (key === 'Children' && Array.isArray(value)) {
        // Recursively scan child controls
        value.forEach((child) => {
          if (child && child.Name) {
            scanControl(child, child.Name);
          }
        });
      } else if (typeof value === 'object' && value !== null) {
        // Recursively scan nested objects (but limit depth)
        if (path.split('.').length < 5) {
          scanControl(value, currentPath);
        }
      }
    }
  }
  
  scanControl(control);
  return formulas;
}

/**
 * Extract minimal app metadata + formula analysis from .msapp file
 * @param {string} msappPath - Path to .msapp file
 * @param {Object} options - Extraction options
 * @returns {Object} App summary with formula analysis
 */
function extractMsappSummary(msappPath, options = {}) {
  const includeFormulas = options.includeFormulas !== false; // Default: true
  const maxFormulaSamples = options.maxFormulaSamples || 20;
  try {
    const zip = new AdmZip(msappPath)
    const zipEntries = zip.getEntries()
    
    const summary = {
      fileName: path.basename(msappPath),
      fileSize: fs.statSync(msappPath).size,
      totalFiles: zipEntries.length,
      fileTypes: {},
      metadata: null,
      properties: null,
      connections: [],
      dataSourcesCount: 0,
      screensCount: 0,
      components: [],
      formulaAnalysis: null
    }
    
    const allFormulas = [];
    
    zipEntries.forEach(entry => {
      const ext = path.extname(entry.entryName)
      summary.fileTypes[ext] = (summary.fileTypes[ext] || 0) + 1
      
      // Extract key metadata files (small JSON files only)
      if (entry.entryName === 'Properties.json') {
        try {
          summary.properties = JSON.parse(entry.getData().toString('utf8'))
        } catch (e) {
          console.error('Error parsing Properties.json:', e.message)
        }
      }
      
      if (entry.entryName === 'Metadata.json') {
        try {
          summary.metadata = JSON.parse(entry.getData().toString('utf8'))
        } catch (e) {
          console.error('Error parsing Metadata.json:', e.message)
        }
      }
      
      if (entry.entryName === 'Connections.json') {
        try {
          const connections = JSON.parse(entry.getData().toString('utf8'))
          summary.connections = Object.keys(connections)
        } catch (e) {
          console.error('Error parsing Connections.json:', e.message)
        }
      }
      
      // Analyze screen JSON files for formulas (if enabled)
      if (includeFormulas && entry.entryName.startsWith('Src/') && entry.entryName.endsWith('.json')) {
        summary.screensCount++
        try {
          const screenData = JSON.parse(entry.getData().toString('utf8'))
          const screenName = path.basename(entry.entryName, '.json')
          
          // Extract formulas from screen controls
          if (screenData.TopParent) {
            const screenFormulas = extractControlFormulas(screenData.TopParent, screenName);
            allFormulas.push(...screenFormulas);
          }
        } catch (e) {
          console.error(`Error analyzing ${entry.entryName}:`, e.message)
        }
      } else if (!includeFormulas && entry.entryName.startsWith('Src/') && entry.entryName.endsWith('.json')) {
        summary.screensCount++
      }
      
      // Count data sources
      if (entry.entryName === 'DataSources/') {
        summary.dataSourcesCount++
      }
    })
    
    // Add formula analysis summary if formulas were analyzed
    if (includeFormulas && allFormulas.length > 0) {
      const riskyFormulas = allFormulas.filter(f => f.risks && f.risks.length > 0);
      
      summary.formulaAnalysis = {
        totalAnalyzed: allFormulas.length,
        riskyCount: riskyFormulas.length,
        risks: riskyFormulas.slice(0, maxFormulaSamples) // Limit to prevent bloat
      };
    }
    
    return summary
  } catch (error) {
    return {
      fileName: path.basename(msappPath),
      error: error.message
    }
  }
}

/**
 * Extract summaries from multiple .msapp files in a directory
 * @param {string} directory - Directory to scan
 * @param {Object} options - Extraction options
 * @returns {Array} Array of app summaries
 */
function extractAllMsappSummaries(directory, options = {}) {
  const summaries = []
  
  function walkDir(dir) {
    const files = fs.readdirSync(dir)
    files.forEach(file => {
      const filePath = path.join(dir, file)
      const stat = fs.statSync(filePath)
      
      if (stat.isDirectory()) {
        walkDir(filePath)
      } else if (file.endsWith('.msapp')) {
        summaries.push(extractMsappSummary(filePath, options))
      }
    })
  }
  
  walkDir(directory)
  return summaries
}

// CLI usage
if (require.main === module) {
  const target = process.argv[2]
  const mode = process.argv[3] || 'balanced' // balanced (default), fast, security
  
  if (!target) {
    console.error('Usage: node extract-msapp-summary.cjs <file.msapp|directory> [balanced|fast|security]')
    console.error('')
    console.error('Modes:')
    console.error('  balanced (default) - Metadata + security/performance risk detection')
    console.error('  fast               - Metadata only (maximum size reduction)')
    console.error('  security           - Same as balanced with extended patterns')
    process.exit(1)
  }
  
  const options = {
    includeFormulas: mode !== 'fast',
    maxFormulaSamples: mode === 'security' ? 50 : 20
  };
  
  const stat = fs.statSync(target)
  
  if (stat.isDirectory()) {
    const summaries = extractAllMsappSummaries(target, options)
    console.log(JSON.stringify(summaries, null, 2))
  } else {
    const summary = extractMsappSummary(target, options)
    console.log(JSON.stringify(summary, null, 2))
  }
}

module.exports = { extractMsappSummary, extractAllMsappSummaries }
