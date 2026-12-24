import { cleanName } from '../src/lib/entries'
import { type SavedDesign, parseSaved } from '../src/lib/upload'
import { BadRequest, error, json } from './http'

/** Labels a person designed, or uploaded as ZPL, and saved. They belong to one person; there is no sharing. */

export const MAX_OWNED_LABELS = 200

interface LabelRow {
  id: string
  name: string
  design: string
  version: number
  created_at: string
  updated_at: string
}

function parseLabel(body: unknown): { name: string, design: SavedDesign, version: unknown } {
  const input = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
  const name = cleanName(input.name)
  if (!name) {
    throw new BadRequest('invalid_name', 'Give the label a name of 1 to 120 characters.')
  }
  const design = parseSaved(input.design)
  if (!design) {
    throw new BadRequest('invalid_design', 'This label could not be read.')
  }

  return { name, design, version: input.version }
}

function shape(row: LabelRow) {
  return { id: row.id, name: row.name, design: JSON.parse(row.design) as SavedDesign, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at }
}

const notFound = () => error(404, 'not_found', 'No such label.')

function find(db: D1Database, subject: string, id: string): Promise<LabelRow | null> {
  return db.prepare('SELECT id, name, design, version, created_at, updated_at FROM labels WHERE id = ? AND owner_subject = ?').bind(id, subject).first<LabelRow>()
}

export async function index(db: D1Database, subject: string): Promise<Response> {
  const { results } = await db
    .prepare(`SELECT id, name, updated_at, json_extract(design, '$.width') AS width, json_extract(design, '$.height') AS height,
        json_extract(design, '$.kind') AS kind
      FROM labels WHERE owner_subject = ? ORDER BY updated_at DESC`)
    .bind(subject)
    .all<{ id: string, name: string, updated_at: string, width: number, height: number, kind: string | null }>()

  return json({ labels: results.map((row) => ({ id: row.id, name: row.name, width: row.width, height: row.height, zpl: row.kind === 'zpl', updatedAt: row.updated_at })) })
}

export async function show(db: D1Database, subject: string, id: string): Promise<Response> {
  const row = await find(db, subject, id)

  return row ? json({ label: shape(row) }) : notFound()
}

export async function create(db: D1Database, subject: string, body: unknown): Promise<Response> {
  const { name, design } = parseLabel(body)
  const at = new Date().toISOString()
  const row: LabelRow = { id: crypto.randomUUID(), name, design: JSON.stringify(design), version: 1, created_at: at, updated_at: at }
  // The cap is checked inside the insert, so two concurrent creates cannot both slip past it.
  const { meta } = await db
    .prepare(`INSERT INTO labels (id, owner_subject, name, design, version, created_at, updated_at)
      SELECT ?, ?, ?, ?, 1, ?, ? WHERE (SELECT COUNT(*) FROM labels WHERE owner_subject = ?) < ?`)
    .bind(row.id, subject, name, row.design, at, at, subject, MAX_OWNED_LABELS)
    .run()
  if (meta.changes !== 1) {
    return error(409, 'too_many_labels', `You can save up to ${MAX_OWNED_LABELS} labels. Delete one to save another.`)
  }

  return json({ label: shape(row) }, 201)
}

/** Replace a label, only if it is still at the version the editor loaded. */
export async function update(db: D1Database, subject: string, id: string, body: unknown): Promise<Response> {
  const { name, design, version } = parseLabel(body)
  if (typeof version !== 'number') {
    throw new BadRequest('invalid_version', 'Say which version of the label this changes.')
  }
  const { meta } = await db
    .prepare('UPDATE labels SET name = ?, design = ?, version = version + 1, updated_at = ? WHERE id = ? AND owner_subject = ? AND version = ?')
    .bind(name, JSON.stringify(design), new Date().toISOString(), id, subject, version)
    .run()
  const row = await find(db, subject, id)
  if (!row) {
    return notFound()
  }
  if (meta.changes !== 1) {
    return error(409, 'conflict', 'This label was changed in another tab or on another device since you opened it.')
  }

  return json({ label: shape(row) })
}

export async function destroy(db: D1Database, subject: string, id: string): Promise<Response> {
  const { meta } = await db.prepare('DELETE FROM labels WHERE id = ? AND owner_subject = ?').bind(id, subject).run()

  return meta.changes === 1 ? new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } }) : notFound()
}
