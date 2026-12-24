import { type Env, type InvitationConfig, providerConfig } from './env'
import { BadRequest, json } from './http'
import { InvitationError, invitationErrorResponse, invite, revokeUnshared } from './invitations'
import { type SignedInAs, identityStatus, stillVouched } from './provider'
import { overSubjectLimit } from './session'
import { access } from './store'

export const MAX_MEMBERS = 25
export const TOO_MANY = `A list can be shared with at most ${MAX_MEMBERS} people, unused links included.`
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/

/** Places taken on a list: people, and links that may still bring one. Binds the list id and the time. */
export const PLACES_TAKEN = `((SELECT COUNT(*) FROM list_members WHERE list_id = ?1)
  + (SELECT COUNT(*) FROM list_links WHERE list_id = ?1 AND expires_at > ?2 AND (held_by IS NULL OR held_by <> created_by)))`

export interface Member {
  id: string
  email: string
  role: 'viewer' | 'editor'
  /** Null until someone signs in with this address, verified by the provider. */
  name: string | null
  pending: boolean
  addedAt: string
  /** For a pending share: the invitation to labelmerge the provider sent to this address, if any. */
  invitation: { expiresAt: string } | null
}

/** What a share or an invitation answers about the invitation it sent; the link is for the owner alone. */
type InvitationResult = { link: string, emailSent: boolean, expiresAt: string } | { error: string, message: string }

export function fields(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {}
}

export function role(value: unknown): 'viewer' | 'editor' {
  if (value !== 'viewer' && value !== 'editor') {
    throw new BadRequest('invalid_role', 'Choose “can view” or “can edit”.')
  }

  return value
}

export async function membersOf(db: D1Database, listId: string): Promise<Member[]> {
  const { results } = await db
    .prepare(`SELECT m.id, m.email, m.role, m.subject, m.added_at, p.name, i.expires_at AS invitation_expires_at
      FROM list_members m LEFT JOIN people p ON p.subject = m.subject
        LEFT JOIN invitations i ON i.email = m.email AND m.subject IS NULL
      WHERE m.list_id = ? ORDER BY m.added_at, m.email`)
    .bind(listId)
    .all<{ id: string, email: string, role: 'viewer' | 'editor', subject: string | null, added_at: string, name: string | null, invitation_expires_at: string | null }>()

  return results.map((row) => ({
    id: row.id,
    email: row.email,
    role: row.role,
    name: row.subject ? (row.name ?? '') : null,
    pending: row.subject === null,
    addedAt: row.added_at,
    invitation: row.invitation_expires_at ? { expiresAt: row.invitation_expires_at } : null,
  }))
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
  // Whoever was invited at this address has arrived; the invitation has nothing left to do.
  await db.prepare('DELETE FROM invitations WHERE email = ?').bind(email.toLowerCase()).run()
}

/**
 * Claim shares for someone who signed in earlier. Their address may have gone to someone else since,
 * and a claim is permanent, so when a share is waiting the provider is asked again first. Without a
 * yes the share keeps waiting and the person still sees the lists they already have.
 */
export async function claimWaitingShares(env: Env, person: SignedInAs & { email: string, ev: boolean }): Promise<void> {
  if (!person.ev || person.email === '') {
    return
  }
  const waiting = await env.DB
    .prepare(`SELECT 1 FROM list_members
      WHERE subject IS NULL AND email = ?2
        AND list_id NOT IN (SELECT id FROM lists WHERE owner_subject = ?1)
        AND list_id NOT IN (SELECT list_id FROM list_members WHERE subject = ?1)
      LIMIT 1`)
    .bind(person.sub, person.email.toLowerCase())
    .first()
  const config = providerConfig(env)
  if (!waiting || !config || await overSubjectLimit(env, person.sub)) {
    return
  }
  try {
    if (!stillVouched(await identityStatus(config, person.sub), person)) {
      return
    }
  } catch (cause) {
    console.warn('identity status check failed', cause instanceof Error ? cause.message : 'unknown')
    return
  }
  await claimShares(env.DB, person.sub, person.email, person.ev)
}

export async function ownedList(db: D1Database, id: string, subject: string): Promise<Response | null> {
  const found = await access(db, id, subject)
  if (!found) {
    return json({ error: 'not_found', message: 'No such list.' }, 404)
  }
  if (found.role !== 'owner') {
    return json({ error: 'not_owner', message: 'Only the owner can change who this list is shared with.' }, 403)
  }

  return null
}

const membersResponse = async (db: D1Database, id: string, status = 200, extra: Record<string, unknown> = {}) => json({ members: await membersOf(db, id), ...extra }, status)

async function inviteResult(db: D1Database, config: InvitationConfig | null, subject: string, email: string): Promise<InvitationResult> {
  if (!config) {
    return { error: 'invitations_unavailable', message: 'labelmerge cannot send invitations.' }
  }
  try {
    const sent = await invite(db, config, subject, email)
    return { link: sent.link, emailSent: sent.emailSent, expiresAt: sent.expiresAt }
  } catch (cause) {
    if (cause instanceof InvitationError) {
      return { error: cause.code, message: cause.message }
    }
    throw cause
  }
}

/**
 * Share with an address. With `invite: true` the provider also invites that address to
 * labelmerge; the share stands even if the invitation is refused, and the answer says why.
 */
export async function add(db: D1Database, subject: string, ownEmail: string, id: string, body: unknown, invitations: InvitationConfig | null = null): Promise<Response> {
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
      SELECT ?3, ?1, ?4, NULL, ?5, ?6, ?2 WHERE ${PLACES_TAKEN} < ?7
      ON CONFLICT (list_id, email) DO NOTHING`)
    .bind(id, new Date().toISOString(), crypto.randomUUID(), email, memberRole, subject, MAX_MEMBERS)
    .run()
  if (result.meta.changes !== 1) {
    const existing = await db.prepare('SELECT 1 FROM list_members WHERE list_id = ? AND email = ?').bind(id, email).first()
    return existing
      ? json({ error: 'already_shared', message: 'This list is already shared with that address.' }, 409)
      : json({ error: 'too_many_members', message: TOO_MANY }, 409)
  }
  if (input.invite === true) {
    return membersResponse(db, id, 201, { invitation: await inviteResult(db, invitations, subject, email) })
  }

  return membersResponse(db, id, 201)
}

/** The owner invites (or invites again) someone a list is shared with who has not signed in yet. */
export async function sendInvitation(db: D1Database, invitations: InvitationConfig | null, subject: string, id: string, memberId: string): Promise<Response> {
  const refused = await ownedList(db, id, subject)
  if (refused) {
    return refused
  }
  const member = await db.prepare('SELECT email, subject FROM list_members WHERE id = ? AND list_id = ?').bind(memberId, id).first<{ email: string, subject: string | null }>()
  if (!member) {
    return json({ error: 'not_found', message: 'That person no longer has this list.' }, 404)
  }
  if (member.subject !== null) {
    return json({ error: 'already_joined', message: 'They have already signed in and have the list.' }, 409)
  }
  if (!invitations) {
    return json({ error: 'invitations_unavailable', message: 'labelmerge cannot send invitations.' }, 404)
  }
  try {
    const sent = await invite(db, invitations, subject, member.email)
    return membersResponse(db, id, 200, { invitation: { link: sent.link, emailSent: sent.emailSent, expiresAt: sent.expiresAt } })
  } catch (cause) {
    if (cause instanceof InvitationError) {
      return invitationErrorResponse(cause)
    }
    throw cause
  }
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
export async function remove(db: D1Database, subject: string, id: string, memberId: string, invitations: InvitationConfig | null = null): Promise<Response> {
  const found = await access(db, id, subject)
  if (!found) {
    return json({ error: 'not_found', message: 'No such list.' }, 404)
  }
  const removed = found.role === 'owner'
    ? await db.prepare('SELECT email FROM list_members WHERE id = ? AND list_id = ? AND subject IS NULL').bind(memberId, id).first<{ email: string }>()
    : null
  const result = found.role === 'owner'
    ? await db.prepare('DELETE FROM list_members WHERE id = ? AND list_id = ?').bind(memberId, id).run()
    : await db.prepare('DELETE FROM list_members WHERE id = ? AND list_id = ? AND subject = ?').bind(memberId, id, subject).run()
  if (result.meta.changes !== 1) {
    return found.role === 'owner'
      ? json({ error: 'not_found', message: 'That person no longer has this list.' }, 404)
      : json({ error: 'not_owner', message: 'Only the owner can remove other people.' }, 403)
  }

  if (found.role !== 'owner') {
    return new Response(null, { status: 204 })
  }
  await revokeUnshared(db, invitations, subject, removed ? [removed.email] : [])

  return membersResponse(db, id)
}
