import { reportPlainText, type AnalysisReport, type ReportBlock } from './report'

interface ReportFonts {
  regular: string
  bold: string
}

/** Paginate text instead of taking a screenshot of the visible/scrollable UI. */
export async function buildAnalysisPdf(report: AnalysisReport, fonts: ReportFonts) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'pt', format: 'a4', putOnlyUsedFonts: true })
  doc.addFileToVFS('Analysis-Regular.ttf', fonts.regular)
  doc.addFont('Analysis-Regular.ttf', 'Analysis', 'normal')
  doc.addFileToVFS('Analysis-Bold.ttf', fonts.bold)
  doc.addFont('Analysis-Bold.ttf', 'Analysis', 'bold')
  doc.setProperties({ title: `${report.title} - Solution analysis`, creator: 'Portal 360' })
  const margin = 44
  const width = doc.internal.pageSize.getWidth() - margin * 2
  const bottom = doc.internal.pageSize.getHeight() - margin
  let y = margin
  const ensureSpace = (height: number) => {
    if (y + height > bottom) { doc.addPage(); y = margin }
  }
  const text = (value: string, size = 10, bold = false, indent = 0) => {
    doc.setFont('Analysis', bold ? 'bold' : 'normal')
    doc.setFontSize(size)
    doc.setTextColor(30, 41, 59)
    const lines: string[] = doc.splitTextToSize(value, Math.max(80, width - indent))
    for (const line of lines) {
      ensureSpace(size * 1.5)
      doc.text(line, margin + indent, y + size)
      y += size * 1.5
    }
    y += 5
  }
  const blocks = (values: ReportBlock[], formatted: boolean, indent = 0) => {
    const plain = (value: string) => formatted ? reportPlainText(value, true) : value
    for (const block of values) {
      if (block.type === 'heading') {
        ensureSpace(40)
        text(plain(block.text), 12, true, indent)
      } else if (block.type === 'list') {
        block.items.forEach((item, index) => {
          const marker = block.ordered ? `${block.start + index}.` : '\u2022'
          const [first, ...rest] = item
          if (first?.type === 'paragraph') {
            text(`${marker} ${plain(first.text)}`, 10, false, indent)
            blocks(rest, formatted, Math.min(indent + 14, 100))
          } else {
            text(marker, 10, false, indent)
            blocks(item, formatted, Math.min(indent + 14, 100))
          }
        })
      } else if (block.type === 'table') {
        // Labeled rows remain legible even for wide tables and page-tall cells.
        // Never slice rows or truncate cell text to fit a fixed-height rectangle.
        for (const row of block.rows) {
          ensureSpace(28)
          for (let cell = 0; cell < Math.max(row.length, block.headers.length); cell += 1) {
            text(`${plain(block.headers[cell] ?? `Column ${cell + 1}`)}: ${plain(row[cell] ?? '')}`, 10, false, indent)
          }
          y += 5
        }
        if (!block.rows.length) text(block.headers.map(plain).join(' | '), 10, true, indent)
      } else {
        text(block.type === 'code' ? block.text : plain(block.text), block.type === 'code' ? 9 : 10, false, indent)
      }
    }
  }
  text('Solution analysis report', 22, true)
  text(report.title, 16, true)
  text(`Exported: ${new Date().toLocaleString('en-US')}`, 9)
  text(Object.entries(report.findings).map(([severity, count]) => `${severity}: ${count}`).join('   |   '), 10, true)
  for (const section of report.sections) {
    ensureSpace(60)
    y += 12
    text(section.title, 16, true)
    text(section.kind === 'ai' ? 'AI recommendation' : section.kind === 'evidence' ? 'Deterministic evidence' : 'Report context', 9)
    blocks(section.blocks, section.kind === 'ai')
  }
  const pages = doc.getNumberOfPages()
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page)
    doc.setFont('Analysis', 'normal')
    doc.setFontSize(8)
    doc.text(`Portal 360 | Solution analysis | Page ${page} of ${pages}`, margin, bottom + 22)
  }
  return doc
}

async function fontData(url: URL): Promise<string> {
  const response = await fetch(url)
  if (!response.ok) throw new Error('Could not load the report font.')
  const bytes = new Uint8Array(await response.arrayBuffer())
  let binary = ''
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192))
  }
  return btoa(binary)
}

export async function downloadAnalysisPdf(report: AnalysisReport): Promise<void> {
  // Reuse the licensed fonts shipped with the existing PDF dependency. The
  // bundler serves these static assets locally; report data never leaves the browser.
  const regular = await fontData(new URL('pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url))
  const bold = await fontData(new URL('pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf', import.meta.url))
  const doc = await buildAnalysisPdf(report, { regular, bold })
  await doc.save(report.fileName, { returnPromise: true })
}
