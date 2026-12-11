export type ParserMode = 'auto' | 'delimited' | 'blocks'

export const PARSER_MODES: readonly ParserMode[] = ['auto', 'delimited', 'blocks']

export function isParserMode(value: unknown): value is ParserMode {
  return typeof value === 'string' && (PARSER_MODES as readonly string[]).includes(value)
}

/** One label is its lines, top to bottom. */
export type Label = string[]

const BLANK_LINE = /\n[^\S\n]*\n/

/**
 * Turn pasted text into labels.
 *
 * - **Blocks:** labels separated by one or more blank lines, one address line per text line.
 * - **Delimited:** one label per CSV or TSV record, one address line per cell. A quoted cell may
 *   hold line breaks, which become extra lines of that label.
 * - **Auto:** blocks when the text contains a blank line, delimited otherwise.
 *
 * Tab is the delimiter when the text has at least as many tabs as commas; otherwise comma.
 * Records with no non-blank cell are skipped. Blank cells inside a record are kept as blank
 * lines, so a column layout (name, company, street…) keeps its shape.
 */
export function parseLabels(input: string, mode: ParserMode = 'auto'): Label[] {
  const normalized = input.replace(/\r\n?/g, '\n').trim()
  if (normalized === '') {
    return []
  }

  if (mode === 'blocks' || (mode === 'auto' && BLANK_LINE.test(normalized))) {
    return parseBlocks(normalized)
  }

  return parseDelimited(normalized)
}

function parseBlocks(input: string): Label[] {
  return input
    .split(/\n\s*\n/)
    .map((block) => block.split('\n').map((line) => line.trim()).filter((line) => line !== ''))
    .filter((lines) => lines.length > 0)
}

function countOf(input: string, character: string): number {
  let count = 0
  for (const c of input) {
    if (c === character) {
      count += 1
    }
  }

  return count
}

function parseDelimited(input: string): Label[] {
  const tabs = countOf(input, '\t')
  const delimiter = tabs > 0 && tabs >= countOf(input, ',') ? '\t' : ','

  return readRecords(input, delimiter)
    .map((cells) => cells.flatMap((cell) => cell.trim().split('\n').map((line) => line.trim())))
    .filter((lines) => lines.some((line) => line !== ''))
}

/** RFC 4180 records: `"` quotes a cell, `""` inside quotes is a literal quote. */
export function readRecords(input: string, delimiter: string): string[][] {
  const records: string[][] = []
  let record: string[] = []
  let cell = ''
  let inQuotes = false

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index]

    if (inQuotes) {
      if (character === '"') {
        if (input[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += character
      }
      continue
    }

    if (character === '"' && cell.trim() === '') {
      cell = ''
      inQuotes = true
    } else if (character === delimiter) {
      record.push(cell)
      cell = ''
    } else if (character === '\n') {
      record.push(cell)
      records.push(record)
      record = []
      cell = ''
    } else {
      cell += character
    }
  }

  record.push(cell)
  records.push(record)

  return records
}
