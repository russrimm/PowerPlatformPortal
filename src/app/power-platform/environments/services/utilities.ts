/**
 * Utility functions for Power Platform Environments page
 */

import { saveAs } from 'file-saver'
import { showResultDialog } from '@/app/components/Toast'

type StateUpdater = (updater: (prev: any) => any) => void
type FetchJson = (url: string) => Promise<any>

/**
 * Opens the members modal for a team
 * Fetches team members if not already loaded and caches them
 */
export async function openMembersModal(
  envKey: string,
  team: any,
  instanceUrl: string,
  envTransient: any,
  setEnvTransient: StateUpdater,
  setMembersModal: (state: any) => void,
  fetchJson: FetchJson
) {
  try {
    if (!envTransient[envKey]?.members?.[team.teamid]) {
      const p = new URLSearchParams({
        instanceUrl,
        teamId: team.teamid,
        '$top': '100',
        '$select': 'systemuserid,fullname,internalemailaddress,title',
        '$orderby': 'fullname asc'
      })
      const m = await fetchJson(`/api/power-platform/dataverse/teams/members?${p.toString()}`)
      setEnvTransient((prev: any) => ({
        ...prev,
        [envKey]: {
          ...(prev[envKey] || {}),
          members: {
            ...(prev[envKey]?.members || {}),
            [team.teamid]: m?.value || []
          }
        }
      }))
    }
  } catch (e: any) {
    showResultDialog({
      type: 'error',
      title: 'Couldn\u2019t load team members',
      message: 'We weren\u2019t able to load the members of this team.',
      details: [{ label: 'Reason', value: e?.message ?? String(e) }],
    })
  }
  setMembersModal({ open: true, envKey, team, instanceUrl })
}

/**
 * Fetches user display name from Microsoft Graph
 * Implements caching and prevents duplicate in-flight requests
 */
export async function fetchUserDisplayName(
  userId: string,
  userDisplayNames: Record<string, string | null>,
  userFetchInProgress: React.MutableRefObject<Set<string>>,
  setUserDisplayNames: StateUpdater,
  fetchJson: FetchJson
) {
  // Skip if no userId, already cached, or fetch already in progress
  if (!userId || userDisplayNames[userId] !== undefined || userFetchInProgress.current.has(userId)) return

  // Mark as in progress
  userFetchInProgress.current.add(userId)

  try {
    const response = await fetchJson(`/api/graph/users/${userId}?$select=displayName,userPrincipalName`)
    if (response?.displayName) {
      setUserDisplayNames((prev: any) => ({ ...prev, [userId]: response.displayName }))
    }
  } catch (e) {
    console.error(`Failed to fetch user ${userId}:`, e)
    // Cache as failed to avoid repeated lookups
    setUserDisplayNames((prev: any) => ({ ...prev, [userId]: null }))
  } finally {
    // Remove from in-progress set
    userFetchInProgress.current.delete(userId)
  }
}

/**
 * Generates a Word document report of all environments
 * Includes summary statistics and detailed environment information
 */
export async function generateEnvironmentReport(
  environmentsData: any,
  envResourceCounts: Record<string, any>,
  flowCounts: Record<string, number>
) {
  if (!environmentsData?.value || environmentsData.value.length === 0) {
    showResultDialog({
      type: 'info',
      title: 'Nothing to export',
      message: 'There is no environment data available to include in the report.',
    })
    return
  }

  try {
    const { AlignmentType, BorderStyle, Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } = await import('docx')
    const environments = environmentsData.value
    const doc = new Document({
      sections: [
        {
          properties: {},
          children: [
            // Title Page
            new Paragraph({
              text: 'Power Platform Environments Report',
              heading: HeadingLevel.HEADING_1,
              alignment: AlignmentType.CENTER,
              spacing: { after: 400 }
            }),
            new Paragraph({
              children: [
                new TextRun({
                  text: `Generated: ${new Date().toLocaleString()}`,
                  italics: true
                })
              ],
              alignment: AlignmentType.CENTER,
              spacing: { after: 200 }
            }),
            new Paragraph({
              children: [
                new TextRun({
                  text: `Total Environments: ${environments.length}`,
                  bold: true
                })
              ],
              alignment: AlignmentType.CENTER,
              spacing: { after: 600 }
            }),

            // Summary Section
            new Paragraph({
              text: 'Environment Summary',
              heading: HeadingLevel.HEADING_2,
              spacing: { before: 400, after: 200 }
            }),

            // Summary by type
            new Paragraph({
              text: 'Environments by Type:',
              heading: HeadingLevel.HEADING_3,
              spacing: { before: 200, after: 100 }
            }),

            ...(() => {
              const typeCounts = environments.reduce((acc: any, env: any) => {
                const sku = env.properties?.environmentSku || 'Unknown'
                acc[sku] = (acc[sku] || 0) + 1
                return acc
              }, {})
              return Object.entries(typeCounts).map(([type, count]) =>
                new Paragraph({
                  text: `  • ${type}: ${count}`,
                  spacing: { after: 50 }
                })
              )
            })(),

            // Total Capacity Consumption
            new Paragraph({
              text: 'Total Capacity Consumption:',
              heading: HeadingLevel.HEADING_3,
              spacing: { before: 200, after: 100 }
            }),

            ...(() => {
              // Calculate total capacity across all environments
              let totalDatabase = 0, totalLog = 0, totalFile = 0
              environments.forEach((env: any) => {
                if (Array.isArray(env.properties?.capacity)) {
                  env.properties.capacity.forEach((cap: any) => {
                    const type = String(cap.capacityType || '').toLowerCase()
                    const actual = Number(cap.actualConsumption) || 0
                    if (type.includes('database')) {
                      totalDatabase += actual
                    } else if (type.includes('log')) {
                      totalLog += actual
                    } else if (type.includes('file')) {
                      totalFile += actual
                    }
                  })
                }
              })

              // Format bytes helper (MB to GB conversion)
              const formatBytes = (mb: number) => {
                if (mb === 0) return '0 MB'
                const gb = mb / 1024
                if (gb < 1) {
                  return `${mb.toFixed(2)} MB`
                } else {
                  return `${gb.toFixed(2)} GB`
                }
              }

              return [
                new Paragraph({
                  text: `  • Database: ${formatBytes(totalDatabase)}`,
                  spacing: { after: 50 }
                }),
                new Paragraph({
                  text: `  • Log: ${formatBytes(totalLog)}`,
                  spacing: { after: 50 }
                }),
                new Paragraph({
                  text: `  • File: ${formatBytes(totalFile)}`,
                  spacing: { after: 50 }
                })
              ]
            })(),

            // Page break before detailed sections
            new Paragraph({
              text: '',
              pageBreakBefore: true
            }),

            // Detailed Environments Section
            new Paragraph({
              text: 'Detailed Environment Information',
              heading: HeadingLevel.HEADING_2,
              spacing: { before: 400, after: 200 }
            }),

            // Individual environment sections
            ...environments.flatMap((env: any, index: number) => {
              const props = env.properties || {}
              const displayName = props.displayName || env.name || 'Unnamed Environment'
              const sku = props.environmentSku || 'Unknown'
              const region = props.azureRegion || props.location || 'Unknown'
              const databaseType = props.databaseType || 'Unknown'
              const isDefault = props.isDefault ? 'Yes' : 'No'
              
              // Get base environment ID (without any prefixes)
              const baseEnvId = env.name || env.id
              
              // Get environment ID for flow counts - ensure Default environments keep their "Default-" prefix (matching UI logic)
              let envIdForFlowCounts = baseEnvId
              if (props.isDefault && envIdForFlowCounts && !envIdForFlowCounts.startsWith('Default-')) {
                envIdForFlowCounts = `Default-${envIdForFlowCounts}`
              }
              
              // Extract just the GUID from the environment ID (remove prefix) - used for envResourceCounts lookup
              const envIdGuid = (env.id || env.name || 'N/A').split('/').pop()
              
              // Capacity information
              const capacity = props.capacity || []
              const dbCapacity = capacity.find((c: any) => c.capacityType === 'Database')
              const logCapacity = capacity.find((c: any) => c.capacityType === 'Log')
              const fileCapacity = capacity.find((c: any) => c.capacityType === 'File')

              const formatCapacity = (cap: any) => {
                if (!cap) return 'N/A'
                const actualMB = cap.actualConsumption || 0
                const ratedMB = cap.ratedCapacity || 0
                const actualGB = (actualMB / 1024).toFixed(2)
                const ratedGB = (ratedMB / 1024).toFixed(2)
                const percent = ratedMB > 0 ? ((actualMB / ratedMB) * 100).toFixed(1) : '0.0'
                return `${actualGB} GB / ${ratedGB} GB (${percent}%)`
              }

              // Resource counts - use GUID for lookup (envResourceCounts is keyed by raw GUID from API)
              const resourceCounts = envResourceCounts[envIdGuid] || { canvasApps: 0, modelDrivenApps: 0, agents: 0, flows: 0 }
              // Flow count - use the prefixed ID for default environments (flowCounts stores the count directly as a number)
              const flowCount = flowCounts[envIdForFlowCounts] || 0

              return [
                // Environment name as heading
                new Paragraph({
                  text: `${index + 1}. ${displayName}`,
                  heading: HeadingLevel.HEADING_3,
                  spacing: { before: 300, after: 150 }
                }),

                // Basic information table
                new Table({
                  width: { size: 100, type: WidthType.PERCENTAGE },
                  borders: {
                    top: { style: BorderStyle.SINGLE, size: 1 },
                    bottom: { style: BorderStyle.SINGLE, size: 1 },
                    left: { style: BorderStyle.SINGLE, size: 1 },
                    right: { style: BorderStyle.SINGLE, size: 1 },
                    insideHorizontal: { style: BorderStyle.SINGLE, size: 1 },
                    insideVertical: { style: BorderStyle.SINGLE, size: 1 }
                  },
                  rows: [
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Environment ID', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(envIdGuid)] })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Environment Type', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(sku)] })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Region', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(region)] })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Database Type', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(databaseType)] })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Default Environment', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(isDefault)] })
                      ]
                    })
                  ]
                }),

                // Resources section
                new Paragraph({
                  text: 'Resources',
                  heading: HeadingLevel.HEADING_4,
                  spacing: { before: 200, after: 100 }
                }),

                new Table({
                  width: { size: 100, type: WidthType.PERCENTAGE },
                  borders: {
                    top: { style: BorderStyle.SINGLE, size: 1 },
                    bottom: { style: BorderStyle.SINGLE, size: 1 },
                    left: { style: BorderStyle.SINGLE, size: 1 },
                    right: { style: BorderStyle.SINGLE, size: 1 },
                    insideHorizontal: { style: BorderStyle.SINGLE, size: 1 },
                    insideVertical: { style: BorderStyle.SINGLE, size: 1 }
                  },
                  rows: [
                    new TableRow({
                      children: [
                        new TableCell({
                          children: [new Paragraph({ children: [new TextRun({ text: 'Resource Type', bold: true })] })],
                          width: { size: 50, type: WidthType.PERCENTAGE }
                        }),
                        new TableCell({
                          children: [new Paragraph({ children: [new TextRun({ text: 'Count', bold: true })] })],
                          width: { size: 50, type: WidthType.PERCENTAGE }
                        })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Canvas Apps', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(String(resourceCounts.canvasApps))] })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Model-Driven Apps', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(String(resourceCounts.modelDrivenApps))] })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Agents (Copilot Studio)', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(String(resourceCounts.agents))] })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Flows (Power Automate)', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(String(flowCount > 0 ? flowCount : resourceCounts.flows))] })
                      ]
                    })
                  ]
                }),

                // Storage capacity section (renamed for clarity)
                new Paragraph({
                  text: 'Environment Storage Capacity',
                  heading: HeadingLevel.HEADING_4,
                  spacing: { before: 200, after: 100 }
                }),

                new Table({
                  width: { size: 100, type: WidthType.PERCENTAGE },
                  borders: {
                    top: { style: BorderStyle.SINGLE, size: 1 },
                    bottom: { style: BorderStyle.SINGLE, size: 1 },
                    left: { style: BorderStyle.SINGLE, size: 1 },
                    right: { style: BorderStyle.SINGLE, size: 1 },
                    insideHorizontal: { style: BorderStyle.SINGLE, size: 1 },
                    insideVertical: { style: BorderStyle.SINGLE, size: 1 }
                  },
                  rows: [
                    new TableRow({
                      children: [
                        new TableCell({
                          children: [new Paragraph({ children: [new TextRun({ text: 'Storage Type', bold: true })] })],
                          width: { size: 30, type: WidthType.PERCENTAGE }
                        }),
                        new TableCell({
                          children: [new Paragraph({ children: [new TextRun({ text: 'Usage', bold: true })] })],
                          width: { size: 70, type: WidthType.PERCENTAGE }
                        })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Database', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(formatCapacity(dbCapacity))] })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Log', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(formatCapacity(logCapacity))] })
                      ]
                    }),
                    new TableRow({
                      children: [
                        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'File', bold: true })] })] }),
                        new TableCell({ children: [new Paragraph(formatCapacity(fileCapacity))] })
                      ]
                    })
                  ]
                }),

                // Spacing between environments
                new Paragraph({ text: '', spacing: { after: 200 } })
              ]
            }),

            // Footer
            new Paragraph({
              text: '',
              pageBreakBefore: true
            }),
            new Paragraph({
              children: [
                new TextRun({
                  text: 'Generated by Portal 360°',
                  italics: true,
                  size: 20
                })
              ],
              alignment: AlignmentType.CENTER,
              spacing: { before: 400 }
            })
          ]
        }
      ]
    })

    // Generate and save the document
    const blob = await Packer.toBlob(doc)
    const filename = `Power_Platform_Environments_Report_${new Date().toISOString().split('T')[0]}.docx`
    saveAs(blob, filename)
  } catch (error: any) {
    console.error('Error generating report:', error)
    showResultDialog({
      type: 'error',
      title: 'Report generation failed',
      message: 'We weren\u2019t able to generate the environments report.',
      details: [{ label: 'Reason', value: error?.message ?? String(error) }],
    })
  }
}
