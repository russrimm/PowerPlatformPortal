export class CsvLimitError extends Error {}

/** RFC 4180 records, preserving cell text rather than coercing identifiers or decimals. */
export function parseCsvRecords(text: string, limits: { maxRecords: number; maxFields: number }): string[][] {
  const records: string[][] = []
  let record: string[] = []
  let fieldStart = text.charCodeAt(0) === 0xFEFF ? 1 : 0
  let fieldEnd = fieldStart
  let fragments: string[] | undefined
  let quoted = false
  let closedQuote = false
  const endField = (end: number) => {
    if (record.length >= limits.maxFields) throw new CsvLimitError('CSV column limit exceeded.')
    const tail = text.slice(fieldStart, closedQuote ? fieldEnd : end)
    if (fragments) {
      fragments.push(tail)
      record.push(fragments.join(''))
      fragments = undefined
    } else {
      record.push(tail)
    }
    closedQuote = false
  }
  for (let i = fieldStart; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        // Include one quote from each escaped pair; join spans only when the field ends.
        fragments ??= []
        fragments.push(text.slice(fieldStart, i + 1))
        i++
        fieldStart = i + 1
      } else if (char === '"') {
        quoted = false
        closedQuote = true
        fieldEnd = i
      }
    } else if (char === ',') {
      endField(i)
      fieldStart = i + 1
    } else if (char === '\r' || char === '\n') {
      endField(i)
      if (records.length >= limits.maxRecords) throw new CsvLimitError('CSV row limit exceeded.')
      records.push(record)
      record = []
      if (char === '\r' && text[i + 1] === '\n') i++
      fieldStart = i + 1
    } else if (char === '"' && i === fieldStart && !closedQuote) {
      quoted = true
      fieldStart = i + 1
    } else if (char === '"' || closedQuote) {
      throw new Error('Malformed CSV quoting.')
    }
  }
  if (quoted) throw new Error('Unterminated CSV field.')
  if (record.length || fieldStart < text.length || closedQuote) {
    endField(text.length)
    if (records.length >= limits.maxRecords) throw new CsvLimitError('CSV row limit exceeded.')
    records.push(record)
  }
  return records
}
