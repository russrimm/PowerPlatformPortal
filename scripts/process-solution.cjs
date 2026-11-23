/**
 * Pre-process Power Platform solution for AI analysis
 * Reduces token count by 80-95% while preserving critical information
 */

const fs = require('fs')
const path = require('path')
const { extractFlowSummary, extractSecurityReview } = require('./extract-flow-summary.cjs')
const { extractMsappSummary } = require('./extract-msapp-summary.cjs')

/**
 * Process an entire solution directory
 * @param {string} solutionPath - Path to solution directory
 * @param {Object} options - Processing options
 * @returns {Object} Compact solution summary
 */
function processSolution(solutionPath, options = {}) {
  const {
    mode = 'balanced',              // 'fast', 'balanced', or 'deep'
    includeSecurityReview = true,
    maxFlowActionCount = 50         // Skip flows with more than N actions
  } = options;
  
  // Mode configurations
  const modeConfig = {
    fast: {
      includeExpressions: false,
      description: 'Metadata only - fastest'
    },
    balanced: {
      includeExpressions: true,     // Smart expression analysis (risks only)
      description: 'Critical patterns + metadata - recommended'
    },
    deep: {
      includeExpressions: true,
      maxFlowActionCount: 100,      // Allow more complex flows
      description: 'Full analysis - may timeout on large solutions'
    }
  };
  
  const config = modeConfig[mode] || modeConfig.balanced;
  
  const summary = {
    solutionPath: path.basename(solutionPath),
    processedAt: new Date().toISOString(),
    mode: mode,
    modeDescription: config.description,
    stats: {
      totalFiles: 0,
      flowFiles: 0,
      msappFiles: 0,
      otherFiles: 0,
      totalSize: 0
    },
    flows: [],
    apps: [],
    otherFiles: [],
    warnings: []
  }
  
  function walkDir(dir) {
    try {
      const files = fs.readdirSync(dir)
      
      files.forEach(file => {
        const filePath = path.join(dir, file)
        const stat = fs.statSync(filePath)
        
        summary.stats.totalFiles++
        summary.stats.totalSize += stat.size
        
        if (stat.isDirectory()) {
          walkDir(filePath)
        } else if (file.endsWith('.json') && !file.includes('package')) {
          // Likely a flow definition
          try {
            const content = fs.readFileSync(filePath, 'utf8')
            const json = JSON.parse(content)
            
            // Check if it's a flow definition
            if (json.properties && json.properties.definition) {
              summary.stats.flowFiles++
              
              const flowSummary = extractFlowSummary(json, {
                includeExpressions: config.includeExpressions
              })
              
              // Skip very large flows (too many actions)
              const actionLimit = config.maxFlowActionCount || maxFlowActionCount;
              if (flowSummary.metadata.totalActions > actionLimit) {
                summary.warnings.push({
                  file: path.relative(solutionPath, filePath),
                  reason: `Flow has ${flowSummary.metadata.totalActions} actions (exceeds limit of ${actionLimit})`
                })
                return
              }
              
              const flowData = {
                file: path.relative(solutionPath, filePath),
                summary: flowSummary
              }
              
              if (includeSecurityReview) {
                flowData.security = extractSecurityReview(json)
              }
              
              summary.flows.push(flowData)
            }
          } catch (e) {
            summary.warnings.push({
              file: path.relative(solutionPath, filePath),
              error: `JSON parse error: ${e.message}`
            })
          }
        } else if (file.endsWith('.msapp')) {
          summary.stats.msappFiles++
          // Pass mode configuration to .msapp analyzer
          const msappOptions = {
            includeFormulas: config.includeExpressions,
            maxFormulaSamples: mode === 'security' ? 50 : 20
          };
          const appSummary = extractMsappSummary(filePath, msappOptions)
          summary.apps.push({
            file: path.relative(solutionPath, filePath),
            summary: appSummary
          })
        } else {
          summary.stats.otherFiles++
          summary.otherFiles.push({
            file: path.relative(solutionPath, filePath),
            size: stat.size,
            extension: path.extname(file)
          })
        }
      })
    } catch (error) {
      summary.warnings.push({
        directory: dir,
        error: error.message
      })
    }
  }
  
  walkDir(solutionPath)
  
  // Calculate reduction percentage
  const originalSize = summary.stats.totalSize
  const processedSize = JSON.stringify(summary).length
  summary.stats.reductionPercent = ((1 - processedSize / originalSize) * 100).toFixed(2)
  
  return summary
}

/**
 * Generate a concise text summary for AI prompt
 */
function generateAIPromptSummary(processedSolution) {
  const { stats, flows, apps, warnings, mode, modeDescription } = processedSolution
  
  let prompt = `# Power Platform Solution Analysis

## Overview
- Analysis Mode: ${mode} (${modeDescription})
- Total Files: ${stats.totalFiles}
- Flows: ${stats.flowFiles}
- Canvas Apps: ${stats.msappFiles}
- Size Reduction: ${stats.reductionPercent}%

`
  
  if (flows.length > 0) {
    prompt += `## Flows (${flows.length})\n`
    flows.forEach(flow => {
      const meta = flow.summary.metadata
      prompt += `\n### ${flow.file}
- Actions: ${meta.totalActions}
- Triggers: ${meta.totalTriggers}
- Connections: ${flow.summary.connectionReferences.join(', ')}
- Action Types: ${Object.entries(flow.summary.actionTypes).map(([k, v]) => `${k}(${v})`).join(', ')}
`
      
      // Include expression analysis if available
      if (flow.summary.expressionAnalysis) {
        const expr = flow.summary.expressionAnalysis;
        prompt += `- ⚠️  Expression Risks Detected: ${expr.riskyCount} out of ${expr.totalAnalyzed} analyzed\n`;
        
        expr.risks.forEach(risk => {
          prompt += `\n  **${risk.action}**\n`;
          risk.risks.forEach(r => {
            prompt += `  - ⚠️  ${r}\n`;
          });
          if (risk.sample) {
            prompt += `  - Sample: \`${risk.sample.replace(/\n/g, ' ')}\`\n`;
          }
        });
        prompt += '\n';
      }
      
      if (flow.security && flow.security.sensitiveParameters.length > 0) {
        prompt += `- ⚠️ Sensitive Parameters: ${flow.security.sensitiveParameters.map(p => p.name).join(', ')}\n`
      }
    })
  }
  
  if (apps.length > 0) {
    prompt += `\n## Canvas Apps (${apps.length})\n`
    apps.forEach(app => {
      const sum = app.summary
      prompt += `\n### ${app.file}
- Screens: ${sum.screensCount}
- Connections: ${sum.connections.join(', ')}
- File Size: ${(sum.fileSize / 1024).toFixed(2)} KB
`
      
      // Include formula analysis if available
      if (sum.formulaAnalysis) {
        const form = sum.formulaAnalysis;
        prompt += `- ⚠️  Formula Risks Detected: ${form.riskyCount} out of ${form.totalAnalyzed} analyzed\n`;
        
        form.risks.forEach(risk => {
          prompt += `\n  **${risk.context}**\n`;
          risk.risks.forEach(r => {
            prompt += `  - ⚠️  ${r}\n`;
          });
          if (risk.sample) {
            prompt += `  - Sample: \`${risk.sample.replace(/\n/g, ' ')}\`\n`;
          }
        });
        prompt += '\n';
      }
    })
  }
  
  if (warnings.length > 0) {
    prompt += `\n## Warnings (${warnings.length})\n`
    warnings.forEach(w => {
      prompt += `- ${w.file || w.directory}: ${w.reason || w.error}\n`
    })
  }
  
  return prompt
}

// CLI usage
if (require.main === module) {
  const solutionPath = process.argv[2]
  const outputFormat = process.argv[3] || 'json' // 'json' or 'prompt'
  const mode = process.argv[4] || 'balanced'      // 'fast', 'balanced', or 'deep'
  
  if (!solutionPath) {
    console.error('Usage: node process-solution.cjs <solution-directory> [json|prompt] [fast|balanced|deep]')
    console.error('\nOutput formats:')
    console.error('  json   - Full JSON summary')
    console.error('  prompt - AI-ready text prompt')
    console.error('\nAnalysis modes:')
    console.error('  fast     - Metadata only (fastest, no expression analysis)')
    console.error('  balanced - Smart analysis (security/performance risks only) [DEFAULT]')
    console.error('  deep     - Full analysis (all expressions, may timeout on large solutions)')
    console.error('\nExamples:')
    console.error('  node scripts/process-solution.cjs ./MySolution json > solution-summary.json')
    console.error('  node scripts/process-solution.cjs ./MySolution prompt > ai-prompt.txt')
    console.error('  node scripts/process-solution.cjs ./MySolution prompt fast > ai-prompt-fast.txt')
    process.exit(1)
  }
  
  const processed = processSolution(solutionPath, {
    mode: mode,
    includeSecurityReview: true
  })
  
  if (outputFormat === 'prompt') {
    console.log(generateAIPromptSummary(processed))
  } else {
    console.log(JSON.stringify(processed, null, 2))
  }
  
  // Log stats to stderr so it doesn't interfere with output
  console.error(`\n✓ Processed ${processed.stats.totalFiles} files`)
  console.error(`✓ Mode: ${processed.mode} (${processed.modeDescription})`)
  console.error(`✓ Reduced size by ${processed.stats.reductionPercent}%`)
  console.error(`✓ Found ${processed.flows.length} flows, ${processed.apps.length} apps`)
}

module.exports = { processSolution, generateAIPromptSummary }
