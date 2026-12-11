import { MAX_INPUT_CHARACTERS, normalizeSettings } from '../src/lib/layout'
import { BadRequest, json } from './http'

export const MAX_LISTS_PER_PERSON = 200
export const MAX_NAME_LENGTH = 120

interface Row {
  id: string
  name: string
  addresses: string
  settings: string
  version: number
  created_at: string
  updated_at: string
}

type Summary = Omit<Row, 'addresses' | 'settings'>

function summary(row: Summary) {
  return { id: row.id, name: row.name, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at }
}

function full(row: Row) {
  let settings: unknown = null
  try {
    settings = JSON.parse(row.settings)
  } catch {
    // Unreadable stored settings fall back to the defaults below.
  }

  return { ...summary(row), addresses: row.addresses, settings: normalizeSettings(settings) }
}

interface ListInput {
  name: string
  addresses: string
  settings: string
}

function validate(body: unknown): ListInput {
  const input = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : ''
  if (name === '' || name.length > MAX_NAME_LENGTH) {
    throw new BadRequest('invalid_name', `Give the list a name of 1 to ${MAX_NAME_LENGTH} characters.`)
  }
  if (typeof input.addresses !== 'string' || input.addresses.length > MAX_INPUT_CHARACTERS) {
    throw new BadRequest('invalid_addresses', `The address list must be text of at most ${MAX_INPUT_CHARACTERS.toLocaleString('en-US')} characters.`)
  }

  return { name, addresses: input.addresses, settings: JSON.stringify(normalizeSettings(input.settings)) }
}

function expectedVersion(body: unknown): number {
  const version = (body as Record<string, unknown> | null)?.version
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new BadRequest('invalid_version', 'Send the version of the list you edited.')
  }

  return version
}

const notFound = () => json({ error: 'not_found', message: 'No such list.' }, 404)

export async function index(db: D1Database, subject: string): Promise<Response> {
  const { results } = await db
    .prepare('SELECT id, name, version, created_at, updated_at FROM address_lists WHERE subject = ? ORDER BY updated_at DESC')
    .bind(subject)
    .all<Summary>()

  return json({ lists: results.map(summary) })
}

export async function show(db: D1Database, subject: string, id: string): Promise<Response> {
  const row = await db.prepare('SELECT * FROM address_lists WHERE id = ? AND subject = ?').bind(id, subject).first<Row>()

  return row ? json({ list: full(row) }) : notFound()
}

export async function create(db: D1Database, subject: string, body: unknown): Promise<Response> {
  const input = validate(body)
  const id = crypto.randomUUID()
  const at = new Date().toISOString()
  // The cap is checked inside the insert itself, so two concurrent saves cannot both slip past it.
  const result = await db
    .prepare(`INSERT INTO address_lists (id, subject, name, addresses, settings, version, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, 1, ?, ? WHERE (SELECT COUNT(*) FROM address_lists WHERE subject = ?) < ?`)
    .bind(id, subject, input.name, input.addresses, input.settings, at, at, subject, MAX_LISTS_PER_PERSON)
    .run()
  if (result.meta.changes !== 1) {
    return json({ error: 'too_many_lists', message: `You can keep up to ${MAX_LISTS_PER_PERSON} lists. Delete one to save another.` }, 409)
  }

  return show(db, subject, id).then((response) => new Response(response.body, { status: 201, headers: response.headers }))
}

/** Replace a list, only if it is still at the version the editor loaded (no lost updates). */
export async function update(db: D1Database, subject: string, id: string, body: unknown): Promise<Response> {
  const input = validate(body)
  const version = expectedVersion(body)
  const result = await db
    .prepare(`UPDATE address_lists SET name = ?, addresses = ?, settings = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND subject = ? AND version = ?`)
    .bind(input.name, input.addresses, input.settings, new Date().toISOString(), id, subject, version)
    .run()
  if (result.meta.changes === 1) {
    return show(db, subject, id)
  }

  const current = await db.prepare('SELECT * FROM address_lists WHERE id = ? AND subject = ?').bind(id, subject).first<Row>()

  return current
    ? json({ error: 'conflict', message: 'This list was changed somewhere else since you opened it.', list: full(current) }, 409)
    : notFound()
}

export async function destroy(db: D1Database, subject: string, id: string): Promise<Response> {
  const result = await db.prepare('DELETE FROM address_lists WHERE id = ? AND subject = ?').bind(id, subject).run()

  return result.meta.changes === 1 ? new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } }) : notFound()
}

export async function deleteEverythingFor(db: D1Database, subject: string): Promise<void> {
  await db.prepare('DELETE FROM address_lists WHERE subject = ?').bind(subject).run()
}
