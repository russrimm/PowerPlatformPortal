import { Fragment } from 'react'
import { reportInline, type ReportBlock } from '@/lib/power-platform/solution-analysis/report'

function Inline({ text, formatted }: { text: string; formatted: boolean }) {
  if (!formatted) return text
  return reportInline(text).map((part, index) => {
    if (part.type === 'text') return <Fragment key={index}>{part.text}</Fragment>
    if (part.type === 'code') return <code key={index} className="portal-pill px-1 text-[0.9em]">{part.text}</code>
    if (part.type === 'link') return (
      <a key={index} href={part.href} target="_blank" rel="noreferrer" className="portal-chat-link underline">
        <Inline text={part.text} formatted />
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    )
    const Tag = part.type === 'strong' ? 'strong' : 'em'
    return <Tag key={index}><Inline text={part.text} formatted /></Tag>
  })
}

const HEADING_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const

export default function ReportBlocks({ blocks, formatted, title, headingLevel = 4, sourceHeadingLevel = 2 }: {
  blocks: ReportBlock[]
  formatted: boolean
  title: string
  headingLevel?: 4 | 5 | 6
  sourceHeadingLevel?: number
}) {
  return <div className="min-w-0 space-y-3 text-sm leading-7 [overflow-wrap:anywhere]">
    {blocks.map((block, index) => {
      if (block.type === 'heading') {
        const level = Math.min(6, headingLevel + Math.max(0, block.level - sourceHeadingLevel - 1))
        const Heading = HEADING_TAGS[level - 1]
        return <Heading key={index} className="pt-3 text-base font-semibold"><Inline text={block.text} formatted={formatted} /></Heading>
      }
      if (block.type === 'code') return (
        <pre key={index} className="portal-strip max-w-full whitespace-pre-wrap rounded-lg p-3 text-xs leading-6"><code>{block.text}</code></pre>
      )
      if (block.type === 'quote') return (
        <blockquote key={index} className="portal-strip rounded-lg p-4">
          <Inline text={block.text} formatted={formatted} />
        </blockquote>
      )
      if (block.type === 'list') {
        const Tag = block.ordered ? 'ol' : 'ul'
        return <Tag key={index} start={block.ordered ? block.start : undefined} className={`${block.ordered ? 'list-decimal' : 'list-disc'} space-y-2 pl-6`}>
          {block.items.map((item, itemIndex) => <li key={itemIndex}>
            <ReportBlocks blocks={item} formatted={formatted} title={title} headingLevel={headingLevel} sourceHeadingLevel={sourceHeadingLevel} />
          </li>)}
        </Tag>
      }
      if (block.type === 'table') {
        const columns = Math.max(block.headers.length, ...block.rows.map(row => row.length))
        return <div key={index} className="portal-standard-divider max-w-full overflow-x-auto rounded-lg border" role="region" aria-label={`${title} table`} tabIndex={0}>
          <table className={`w-full table-fixed border-collapse text-left text-sm ${columns > 3 ? 'min-w-[32rem]' : ''}`}>
            <caption className="sr-only">{title}</caption>
            <thead className="portal-strip">
              <tr>{Array.from({ length: columns }, (_, cell) => <th key={cell} scope="col" className="px-3 py-2 align-top font-semibold">
                <Inline text={block.headers[cell] ?? `Column ${cell + 1}`} formatted={formatted} />
              </th>)}</tr>
            </thead>
            <tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex} className="portal-standard-divider border-t">
              {Array.from({ length: columns }, (_, cell) => <td key={cell} className="px-3 py-2 align-top">
                <Inline text={row[cell] ?? ''} formatted={formatted} />
              </td>)}
            </tr>)}</tbody>
          </table>
        </div>
      }
      return <p key={index} className="whitespace-pre-line"><Inline text={block.text} formatted={formatted} /></p>
    })}
  </div>
}
