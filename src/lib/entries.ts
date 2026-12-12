import { DEFAULT_SETTINGS, type LabelSettings, MAX_LINES_PER_LABEL, normalizeSettings } from './layout'

/**
 * A saved list is one JSON document: a name, its print layout and an ordered array of entries.
 * Both the browser and the Worker change it only through `applyOps`, so an edit made in one tab
 * and replayed by the server (or from history) gives the same result.
 */

export const MAX_ENTRIES = 1000
export const MAX_LINE_LENGTH = 200
export const MAX_NAME_LENGTH = 120
export const MAX_OPS = 2000
const ENTRY_ID = /^[A-Za-z0-9_-]{8,32}$/

export interface Entry {
  id: string
  lines: string[]
  /** Unticked entries stay in the list but are left out when printing. */
  include: boolean
  /** Bumped on every change to this entry; an edit names the revision it started from. */
  rev: number
  updatedBy: string
  updatedAt: string
}

/** The layout saved with a list. Skip and copies are chosen per print, so they are not saved. */
export type ListSettings = Pick<LabelSettings, 'sheet' | 'horizontalMargin' | 'verticalMargin' | 'fontSize' | 'verticalAlign' | 'boldFirstLine'>

export function normalizeListSettings(value: unknown): ListSettings {
  const { sheet, horizontalMargin, verticalMargin, fontSize, verticalAlign, boldFirstLine } = normalizeSettings({ ...DEFAULT_SETTINGS, ...(typeof value === 'object' && value !== null ? value : {}) })

  return { sheet, horizontalMargin, verticalMargin, fontSize, verticalAlign, boldFirstLine }
}

export interface ListDocument {
  name: string
  settings: ListSettings
  entries: Entry[]
}

export type Op =
  | { op: 'add', id: string, after: string | null, lines: string[], include?: boolean }
  | { op: 'update', id: string, rev: number, lines?: string[], include?: boolean }
  | { op: 'remove', id: string, rev: number }
  | { op: 'move', id: string, after: string | null }
  | { op: 'rename', name: string }
  | { op: 'settings', settings: ListSettings }

export interface Conflict {
  entryId: string | null
  reason: 'changed' | 'missing' | 'exists' | 'too_many'
}

export type ApplyResult = { ok: true, document: ListDocument } | { ok: false, conflict: Conflict }

export function newEntryId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function cleanName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''

  return name === '' || name.length > MAX_NAME_LENGTH ? null : name
}

/** Trim each line and drop trailing blank lines; inner blank lines are kept on purpose. */
export function cleanLines(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_LINES_PER_LABEL || !value.every((line) => typeof line === 'string' && line.length <= MAX_LINE_LENGTH)) {
    return null
  }
  const lines = (value as string[]).map((line) => line.replace(/[\u0000-\u001f\u007f]/g, ' ').trim())
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }

  return lines.length === 0 ? null : lines
}

export function isEntryId(value: unknown): value is string {
  return typeof value === 'string' && ENTRY_ID.test(value)
}

/**
 * Apply operations in order to a copy of the document. Any conflict aborts the whole set:
 * an update or removal of an entry someone else changed since (`rev` differs) or removed, an
 * add whose id is taken, or more than `MAX_ENTRIES` entries. Operations on different entries
 * never conflict, which is what lets two people edit one list at once.
 */
export function applyOps(document: ListDocument, ops: Op[], actor: string, at: string): ApplyResult {
  let { name, settings } = document
  // Index by ID and link neighbours so even a batch of moves needs no array scans or
  // reindexing. Only materialize the final order after every revision check has passed.
  interface Row {
    entry: Entry
    previous?: Row
    next?: Row
  }
  const rows = new Map<string, Row>()
  let first: Row | undefined
  let last: Row | undefined

  function insert(entry: Entry, previous: Row | undefined) {
    const next = previous ? previous.next : first
    const row: Row = { entry, previous, next }
    if (previous) previous.next = row
    else first = row
    if (next) next.previous = row
    else last = row
    rows.set(entry.id, row)
  }

  function detach(row: Row) {
    if (row.previous) row.previous.next = row.next
    else first = row.next
    if (row.next) row.next.previous = row.previous
    else last = row.previous
    rows.delete(row.entry.id)
  }

  // Explicit null means prepend. If another editor removed the anchor, append.
  const anchor = (after: string | null) => after === null ? undefined : rows.get(after) ?? last
  for (const entry of document.entries) insert({ ...entry }, last)

  for (const op of ops) {
    switch (op.op) {
      case 'add': {
        if (rows.has(op.id)) {
          return { ok: false, conflict: { entryId: op.id, reason: 'exists' } }
        }
        if (rows.size >= MAX_ENTRIES) {
          return { ok: false, conflict: { entryId: null, reason: 'too_many' } }
        }
        insert({ id: op.id, lines: op.lines, include: op.include ?? true, rev: 1, updatedBy: actor, updatedAt: at }, anchor(op.after))
        break
      }
      case 'update':
      case 'remove':
      case 'move': {
        const row = rows.get(op.id)
        if (!row) {
          if (op.op === 'remove') break // Already gone.
          return { ok: false, conflict: { entryId: op.id, reason: 'missing' } }
        }
        const { entry } = row
        if (op.op === 'move') {
          detach(row)
          insert(entry, anchor(op.after === op.id ? null : op.after))
          break
        }
        if (entry.rev !== op.rev) {
          return { ok: false, conflict: { entryId: op.id, reason: 'changed' } }
        }
        if (op.op === 'remove') {
          detach(row)
        } else {
          row.entry = { ...entry, lines: op.lines ?? entry.lines, include: op.include ?? entry.include, rev: entry.rev + 1, updatedBy: actor, updatedAt: at }
        }
        break
      }
      case 'rename':
        name = op.name
        break
      case 'settings':
        settings = op.settings
        break
    }
  }

  const entries: Entry[] = []
  for (let row = first; row; row = row.next) entries.push(row.entry)
  return { ok: true, document: { name, settings, entries } }
}

/** Check untrusted operations (from a request or a stored change) and clean their values. */
export function parseOps(value: unknown): Op[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_OPS) {
    return null
  }
  const ops: Op[] = []
  for (const raw of value) {
    const item = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    const after = item.after === null || item.after === undefined ? null : isEntryId(item.after) ? item.after : undefined
    const rev = typeof item.rev === 'number' && Number.isInteger(item.rev) && item.rev >= 1 ? item.rev : null
    const include = item.include === undefined ? undefined : typeof item.include === 'boolean' ? item.include : null
    switch (item.op) {
      case 'add': {
        const lines = cleanLines(item.lines)
        if (!isEntryId(item.id) || after === undefined || !lines || include === null) {
          return null
        }
        ops.push(include === undefined ? { op: 'add', id: item.id, after, lines } : { op: 'add', id: item.id, after, lines, include })
        break
      }
      case 'update': {
        const lines = item.lines === undefined ? undefined : cleanLines(item.lines)
        if (!isEntryId(item.id) || rev === null || lines === null || include === null || (lines === undefined && include === undefined)) {
          return null
        }
        ops.push({ op: 'update', id: item.id, rev, ...(lines ? { lines } : {}), ...(include !== undefined ? { include } : {}) })
        break
      }
      case 'remove':
        if (!isEntryId(item.id) || rev === null) {
          return null
        }
        ops.push({ op: 'remove', id: item.id, rev })
        break
      case 'move':
        if (!isEntryId(item.id) || after === undefined) {
          return null
        }
        ops.push({ op: 'move', id: item.id, after })
        break
      case 'rename': {
        const name = cleanName(item.name)
        if (!name) {
          return null
        }
        ops.push({ op: 'rename', name })
        break
      }
      case 'settings':
        ops.push({ op: 'settings', settings: normalizeListSettings(item.settings) })
        break
      default:
        return null
    }
  }

  return ops
}

/** Labels to print: the ticked entries, in list order. */
export function printableLabels(entries: Entry[]): string[][] {
  return entries.filter((entry) => entry.include).map((entry) => entry.lines)
}
