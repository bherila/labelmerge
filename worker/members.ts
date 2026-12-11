import { BadRequest, json } from './http'
import { access } from './store'

export const MAX_MEMBERS = 25
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/

export interface Member {
  id: string
  email: string
  role: 'viewer' | 'editor'
  /** Null until someone signs in with this address, verified by the provider. */
  name: string | null
  pending: boolean
  addedAt: string
}

function fields(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {}
}

function role(value: unknown): 'viewer' | 'editor' {
  if (value !== 'viewer' && value !== 'editor') {
    throw new BadRequest('invalid_role', 'Choose “can view” or “can edit”.')
  }

  return value
}

export async function membersOf(db: D1Database, listId: string): Promise<Member[]> {
  const { results } = await db
    .prepare(`SELECT m.id, m.email, m.role, m.subject, m.added_at, p.name
      FROM list_members m LEFT JOIN people p ON p.subject = m.subject
      WHERE m.list_id = ? ORDER BY m.added_at, m.email`)
    .bind(listId)
    .all<{ id: string, email: string, role: 'viewer' | 'editor', subject: string | null, added_at: string, name: string | null }>()

  return results.map((row) => ({ id: row.id, email: row.email, role: row.role, name: row.subject ? (row.name ?? '') : null, pending: row.subject === null, addedAt: row.added_at }))
}

/**
 * Turn shares made to this address into memberships. Only an address the provider says the person
 * proved they receive mail at counts; a share is never claimed by the list's owner or by someone
 * already a member under another address.
 */
export async function claimShares(db: D1Database, subject: string, email: string, verified: boolean): Promise<void> {
  if (!verified || email === '') {
    return
  }
  await db
    .prepare(`UPDATE list_members SET subject = ?1, claimed_at = ?2
      WHERE subject IS NULL AND email = ?3
        AND list_id NOT IN (SELECT id FROM lists WHERE owner_subject = ?1)
        AND list_id NOT IN (SELECT list_id FROM list_members WHERE subject = ?1)`)
    .bind(subject, new Date().toISOString(), email.toLowerCase())
    .run()
}

async function ownedList(db: D1Database, id: string, subject: string): Promise<Response | null> {
  const found = await access(db, id, subject)
  if (!found) {
    return json({ error: 'not_found', message: 'No such list.' }, 404)
  }
  if (found.role !== 'owner') {
    return json({ error: 'not_owner', message: 'Only the owner can change who this list is shared with.' }, 403)
  }

  return null
}

const membersResponse = async (db: D1Database, id: string, status = 200) => json({ members: await membersOf(db, id) }, status)

export async function add(db: D1Database, subject: string, ownEmail: string, id: string, body: unknown): Promise<Response> {
  const refused = await ownedList(db, id, subject)
  if (refused) {
    return refused
  }
  const input = fields(body)
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  if (email.length > 254 || !EMAIL.test(email)) {
    throw new BadRequest('invalid_email', 'Enter an email address.')
  }
  if (email === ownEmail.toLowerCase()) {
    throw new BadRequest('own_email', 'That is your own address; you already own this list.')
  }
  const memberRole = role(input.role ?? 'viewer')
  // The cap and the duplicate check are inside the insert, so concurrent adds cannot pass them.
  const result = await db
    .prepare(`INSERT INTO list_members (id, list_id, email, subject, role, added_by, added_at)
      SELECT ?, ?, ?, NULL, ?, ?, ? WHERE (SELECT COUNT(*) FROM list_members WHERE list_id = ?) < ?
      ON CONFLICT (list_id, email) DO NOTHING`)
    .bind(crypto.randomUUID(), id, email, memberRole, subject, new Date().toISOString(), id, MAX_MEMBERS)
    .run()
  if (result.meta.changes !== 1) {
    const existing = await db.prepare('SELECT 1 FROM list_members WHERE list_id = ? AND email = ?').bind(id, email).first()
    return existing
      ? json({ error: 'already_shared', message: 'This list is already shared with that address.' }, 409)
      : json({ error: 'too_many_members', message: `A list can be shared with at most ${MAX_MEMBERS} people.` }, 409)
  }

  return membersResponse(db, id, 201)
}

export async function update(db: D1Database, subject: string, id: string, memberId: string, body: unknown): Promise<Response> {
  const refused = await ownedList(db, id, subject)
  if (refused) {
    return refused
  }
  const result = await db.prepare('UPDATE list_members SET role = ? WHERE id = ? AND list_id = ?').bind(role(fields(body).role), memberId, id).run()
  if (result.meta.changes !== 1) {
    return json({ error: 'not_found', message: 'That person no longer has this list.' }, 404)
  }

  return membersResponse(db, id)
}

/** The owner removes someone, or a member leaves. */
export async function remove(db: D1Database, subject: string, id: string, memberId: string): Promise<Response> {
  const found = await access(db, id, subject)
  if (!found) {
    return json({ error: 'not_found', message: 'No such list.' }, 404)
  }
  const result = found.role === 'owner'
    ? await db.prepare('DELETE FROM list_members WHERE id = ? AND list_id = ?').bind(memberId, id).run()
    : await db.prepare('DELETE FROM list_members WHERE id = ? AND list_id = ? AND subject = ?').bind(memberId, id, subject).run()
  if (result.meta.changes !== 1) {
    return found.role === 'owner'
      ? json({ error: 'not_found', message: 'That person no longer has this list.' }, 404)
      : json({ error: 'not_owner', message: 'Only the owner can remove other people.' }, 403)
  }

  return found.role === 'owner' ? membersResponse(db, id) : new Response(null, { status: 204 })
}
