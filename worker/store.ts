import { type Entry, type ListDocument, type ListSettings, MAX_ENTRIES, type Op, applyOps, newEntryId, normalizeListSettings } from '../src/lib/entries'
import { randomToken } from './crypto'

export type Role = 'owner' | 'editor' | 'viewer'

export const MAX_OWNED_LISTS = 200
/** A list document's stored JSON is kept well under D1's 2 MB row limit. */
export const MAX_DOCUMENT_BYTES = 1_000_000
/** A full copy of the entries is kept in the change log every this many versions. */
export const SNAPSHOT_EVERY = 20
const WRITE_ATTEMPTS = 3
export const KEEP_CHANGES_DAYS = 90
const PRUNE_ROWS_PER_RUN = 1000

export interface ListRow {
  id: string
  owner_subject: string
  name: string
  settings: string
  entries: string
  entry_count: number
  version: number
  created_at: string
  updated_at: string
  updated_by: string
}

export class StoreError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly detail: Record<string, unknown> = {}) {
    super(message)
  }
}

function now(): string {
  return new Date().toISOString()
}

export function documentOf(row: ListRow): ListDocument {
  return { name: row.name, settings: normalizeListSettings(JSON.parse(row.settings)), entries: JSON.parse(row.entries) as Entry[] }
}

function serialize(document: ListDocument): { settings: string, entries: string } {
  const entries = JSON.stringify(document.entries)
  if (new TextEncoder().encode(entries).length > MAX_DOCUMENT_BYTES) {
    throw new StoreError(422, 'list_too_large', 'This list is too large to save. Shorten some addresses or split the list.')
  }

  return { settings: JSON.stringify(document.settings), entries }
}

/** The list and the caller's role in it, or null when it does not exist or is not theirs to see. */
export async function access(db: D1Database, id: string, subject: string): Promise<{ row: ListRow, role: Role, memberId: string | null } | null> {
  const row = await db
    .prepare('SELECT l.*, m.role AS member_role, m.id AS member_id FROM lists l LEFT JOIN list_members m ON m.list_id = l.id AND m.subject = ?2 WHERE l.id = ?1')
    .bind(id, subject)
    .first<ListRow & { member_role: 'editor' | 'viewer' | null, member_id: string | null }>()
  if (!row) {
    return null
  }
  const role: Role | null = row.owner_subject === subject ? 'owner' : row.member_role

  return role ? { row, role, memberId: row.owner_subject === subject ? null : row.member_id } : null
}

export interface ListSummary {
  id: string
  name: string
  role: Role
  ownerName: string | null
  entryCount: number
  memberCount: number
  /** The caller's own membership, for leaving a list shared with them. */
  membershipId: string | null
  version: number
  updatedAt: string
}

export async function index(db: D1Database, subject: string): Promise<ListSummary[]> {
  const { results } = await db
    .prepare(`SELECT l.id, l.name, l.entry_count, l.version, l.updated_at, p.name AS owner_name, m.id AS membership_id,
        CASE WHEN l.owner_subject = ?1 THEN 'owner' ELSE m.role END AS role,
        (SELECT COUNT(*) FROM list_members x WHERE x.list_id = l.id) AS member_count
      FROM lists l
      LEFT JOIN list_members m ON m.list_id = l.id AND m.subject = ?1
      LEFT JOIN people p ON p.subject = l.owner_subject
      WHERE l.owner_subject = ?1 OR m.subject = ?1
      ORDER BY l.updated_at DESC`)
    .bind(subject)
    .all<{ id: string, name: string, entry_count: number, version: number, updated_at: string, owner_name: string | null, membership_id: string | null, role: Role, member_count: number }>()

  return results.map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role,
    ownerName: row.owner_name,
    entryCount: row.entry_count,
    memberCount: row.member_count,
    membershipId: row.role === 'owner' ? null : row.membership_id,
    version: row.version,
    updatedAt: row.updated_at,
  }))
}

/**
 * Write a new version, only if the row is still at `row.version`. The change-log row goes in the
 * same batch (one transaction) and is inserted only when this write's random token is the one
 * stored, so a lost race leaves no stray log row. Returns false when someone else wrote first.
 */
async function writeVersion(db: D1Database, row: ListRow, document: ListDocument, ops: unknown, subject: string): Promise<boolean> {
  const { settings, entries } = serialize(document)
  const version = row.version + 1
  const token = randomToken(16)
  const at = now()
  const snapshot = version % SNAPSHOT_EVERY === 0 ? entries : null
  const [update] = await db.batch([
    db.prepare(`UPDATE lists SET name = ?, settings = ?, entries = ?, entry_count = ?, version = ?, write_token = ?, updated_at = ?, updated_by = ?
        WHERE id = ? AND version = ?`)
      .bind(document.name, settings, entries, document.entries.length, version, token, at, subject, row.id, row.version),
    db.prepare(`INSERT INTO list_changes (list_id, version, subject, at, ops, snapshot)
        SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM lists WHERE id = ? AND write_token = ?)`)
      .bind(row.id, version, subject, at, JSON.stringify(ops), snapshot, row.id, token),
  ])

  return update?.meta.changes === 1
}

/**
 * Delete changes older than the kept window. Nothing on the site reads the change log: people and
 * assistants always get the whole list from `lists`, and edits merge against the revisions there.
 * The log is kept so an operator can rebuild an earlier version, so each list keeps its newest
 * full copy from before the window and everything after it. A backlog is cleared over several runs.
 */
export async function pruneChanges(db: D1Database, maxRows = PRUNE_ROWS_PER_RUN): Promise<number> {
  const cutoff = new Date(Date.now() - KEEP_CHANGES_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const { meta } = await db
    .prepare(`DELETE FROM list_changes WHERE rowid IN (
        SELECT c.rowid
        FROM (SELECT list_id, MAX(version) AS version FROM list_changes WHERE snapshot IS NOT NULL AND at < ?1 GROUP BY list_id) kept
        JOIN list_changes c ON c.list_id = kept.list_id AND c.version < kept.version
        LIMIT ?2)`)
    .bind(cutoff, maxRows)
    .run()

  return meta.changes
}

export interface NewEntry {
  lines: string[]
  include: boolean
}

export async function create(db: D1Database, subject: string, name: string, settings: ListSettings, newEntries: NewEntry[]): Promise<string> {
  if (newEntries.length > MAX_ENTRIES) {
    throw new StoreError(422, 'too_many_entries', `A list can have at most ${MAX_ENTRIES} addresses.`)
  }
  const at = now()
  const entries: Entry[] = newEntries.map((entry) => ({ id: newEntryId(), lines: entry.lines, include: entry.include, rev: 1, updatedBy: subject, updatedAt: at }))
  const serialized = serialize({ name, settings, entries })
  const id = crypto.randomUUID()
  const token = randomToken(16)
  // The cap is checked inside the insert, so two concurrent creates cannot both slip past it.
  const [insert] = await db.batch([
    db.prepare(`INSERT INTO lists (id, owner_subject, name, settings, entries, entry_count, version, write_token, created_at, updated_at, updated_by)
        SELECT ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM lists WHERE owner_subject = ?) < ?`)
      .bind(id, subject, name, serialized.settings, serialized.entries, entries.length, token, at, at, subject, subject, MAX_OWNED_LISTS),
    db.prepare(`INSERT INTO list_changes (list_id, version, subject, at, ops, snapshot)
        SELECT ?, 1, ?, ?, '[]', ? WHERE EXISTS (SELECT 1 FROM lists WHERE id = ? AND write_token = ?)`)
      .bind(id, subject, at, serialized.entries, id, token),
  ])
  if (insert?.meta.changes !== 1) {
    throw new StoreError(409, 'too_many_lists', `You can own up to ${MAX_OWNED_LISTS} lists. Delete one to make another.`)
  }

  return id
}

/**
 * Apply operations to the current version. Changes to different entries merge: if someone else
 * wrote in between, the operations are re-applied to their version (up to a few times). Only a
 * change to the same entry since the caller loaded it is a conflict.
 */
export async function patch(db: D1Database, id: string, subject: string, ops: Op[]): Promise<void> {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const found = await access(db, id, subject)
    if (!found) {
      throw new StoreError(404, 'not_found', 'No such list.')
    }
    if (found.role === 'viewer') {
      throw new StoreError(403, 'read_only', 'You can view this list but not change it.')
    }
    const result = applyOps(documentOf(found.row), ops, subject, now())
    if (!result.ok) {
      const message = result.conflict.reason === 'too_many'
        ? `A list can have at most ${MAX_ENTRIES} addresses.`
        : 'Someone changed or removed this address since you opened the list.'
      throw new StoreError(409, result.conflict.reason === 'too_many' ? 'too_many_entries' : 'conflict', message, { entryId: result.conflict.entryId })
    }
    if (await writeVersion(db, found.row, result.document, ops, subject)) {
      return
    }
  }

  throw new StoreError(409, 'busy', 'This list is being changed by someone else right now. Try again.')
}

export async function copy(db: D1Database, id: string, subject: string, name: string | null): Promise<string> {
  const found = await access(db, id, subject)
  if (!found) {
    throw new StoreError(404, 'not_found', 'No such list.')
  }
  const document = documentOf(found.row)
  const copyName = name ?? `${document.name} (copy)`.slice(0, 120)

  return create(db, subject, copyName, document.settings, document.entries.map((entry) => ({ lines: entry.lines, include: entry.include })))
}

export async function remove(db: D1Database, id: string, subject: string): Promise<void> {
  const found = await access(db, id, subject)
  if (!found) {
    throw new StoreError(404, 'not_found', 'No such list.')
  }
  if (found.role !== 'owner') {
    throw new StoreError(403, 'not_owner', 'Only the owner can delete this list. You can leave it instead.')
  }
  // Members and the change log go with it (ON DELETE CASCADE).
  await db.prepare('DELETE FROM lists WHERE id = ? AND owner_subject = ?').bind(id, subject).run()
}

/** Display names for the subjects a list refers to (owner, members, whoever changed entries). */
export async function namesFor(db: D1Database, subjects: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(subjects)]
  if (unique.length === 0) {
    return {}
  }
  const { results } = await db
    .prepare('SELECT subject, name, email FROM people WHERE subject IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(unique))
    .all<{ subject: string, name: string, email: string }>()

  return Object.fromEntries(results.map((row) => [row.subject, row.name || row.email]))
}

export interface Person {
  subject: string
  name: string
  email: string
  emailVerified: boolean
}

/** Record who signed in, so others see their name; refreshed at every sign-in. */
export async function rememberPerson(db: D1Database, person: Person): Promise<void> {
  await db
    .prepare(`INSERT INTO people (subject, name, email, email_verified, last_seen_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (subject) DO UPDATE SET name = excluded.name, email = excluded.email, email_verified = excluded.email_verified, last_seen_at = excluded.last_seen_at`)
    .bind(person.subject, person.name, person.email.toLowerCase(), person.emailVerified ? 1 : 0, now())
    .run()
}

/** Everything a person deleted at the identity provider leaves here. */
export async function forgetPerson(db: D1Database, subject: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM lists WHERE owner_subject = ?').bind(subject),
    db.prepare('DELETE FROM shippo_connections WHERE owner_subject = ?').bind(subject),
    db.prepare('DELETE FROM labels WHERE owner_subject = ?').bind(subject),
    db.prepare('DELETE FROM list_members WHERE subject = ?').bind(subject),
    db.prepare('DELETE FROM invitations WHERE invited_by = ?').bind(subject),
    // The provider ends the links of someone it deletes.
    db.prepare('DELETE FROM list_links WHERE created_by = ?').bind(subject),
    db.prepare('DELETE FROM people WHERE subject = ?').bind(subject),
  ])
}

/** Whether the person has a record here: written at every sign-in, removed when the provider deletes them. */
export async function personExists(db: D1Database, subject: string): Promise<boolean> {
  return await db.prepare('SELECT 1 FROM people WHERE subject = ?').bind(subject).first() !== null
}
