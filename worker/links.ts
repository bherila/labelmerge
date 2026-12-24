import { sha256base64url } from './crypto'
import { type Env, type InvitationConfig, invitationConfig, providerConfig } from './env'
import { BadRequest, json } from './http'
import { InvitationError, authority, createLink, invitationErrorResponse, revokeLink } from './invitations'
import { MAX_MEMBERS, PLACES_TAKEN, TOO_MANY, fields, ownedList, role } from './members'
import { codeRedemptions } from './provider'
import type { Session } from './session'
import { access } from './store'

/**
 * Links an owner shares themselves, for one person each. The provider owns the link (see
 * README, "Invitations"); this side knows which list it is for.
 *
 * - Someone who has never used labelmerge signs up at the provider with it. Their first sign-in
 *   here finds, in the provider's record of who used which link, the lists they came for.
 * - Someone who already signs in here joins at /join/{code}: the link is revoked at the provider
 *   first, so nobody else can use it as well.
 */

/** Longer than the slowest provider exchange, so a hold is only taken over from a request that died. */
const HOLD_SECONDS = 120
/** How long an expired link is remembered, for someone who used it in time and signs in later. */
const KEEP_EXPIRED_DAYS = 30
/** Provider calls per request, to stay within the Worker's CPU budget. */
const MAX_REVOCATIONS = 3
const CODE = /^[A-Z0-9]{8,32}$/

export interface ListLink {
  id: string
  label: string | null
  role: 'viewer' | 'editor'
  expiresAt: string
}

interface LinkRow {
  id: string
  list_id: string
  provider_id: number
  signup_base: string
  created_by: string
  expires_at: string
}

const now = () => new Date().toISOString()
const ended = () => json({ error: 'link_ended', message: 'This link has ended. Ask the person who sent it for a new one.' }, 404)

/** The links to a list that still work, for its owner. Their addresses are not known here. */
export async function linksOf(db: D1Database, listId: string): Promise<ListLink[]> {
  const { results } = await db
    .prepare('SELECT id, label, role, expires_at FROM list_links WHERE list_id = ? AND expires_at > ? AND (held_by IS NULL OR held_by <> created_by) ORDER BY created_at')
    .bind(listId, now())
    .all<{ id: string, label: string | null, role: 'viewer' | 'editor', expires_at: string }>()

  return results.map((row) => ({ id: row.id, label: row.label, role: row.role, expiresAt: row.expires_at }))
}

/** The owner makes a link. Its address is in this answer only. */
export async function make(env: Env, subject: string, listId: string, body: unknown): Promise<Response> {
  const refused = await ownedList(env.DB, listId, subject)
  if (refused) {
    return refused
  }
  const input = fields(body)
  const linkRole = role(input.role ?? 'viewer')
  const label = typeof input.label === 'string' ? input.label.trim() : ''
  if (label.length > 100) {
    throw new BadRequest('invalid_label', 'Use at most 100 characters.')
  }
  const config = invitationConfig(env)
  if (!config) {
    return json({ error: 'invitations_unavailable', message: 'labelmerge cannot make links.' }, 404)
  }
  const room = await env.DB
    .prepare(`SELECT ${PLACES_TAKEN} AS taken`)
    .bind(listId, now()).first<{ taken: number }>()
  const full = () => json({ error: 'too_many_members', message: TOO_MANY }, 409)
  if ((room?.taken ?? 0) >= MAX_MEMBERS) {
    return full()
  }
  try {
    // As for an email invitation: without invite rules at the provider, nobody invites.
    if (!(await authority(config, subject)).inForce) {
      throw new InvitationError(403, 'invitations_not_enabled', 'Inviting new people to labelmerge is not turned on.')
    }
    const link = await createLink(config, subject)
    const saved = await env.DB
      .prepare(`INSERT INTO list_links (id, list_id, code_hash, provider_id, signup_base, role, label, created_by, created_at, expires_at)
        SELECT ?3, id, ?4, ?5, ?6, ?7, ?8, ?9, ?2, ?10 FROM lists WHERE id = ?1 AND ${PLACES_TAKEN} < ?11`)
      .bind(listId, now(), crypto.randomUUID(), await sha256base64url(normalize(link.code)), link.id, link.signupBase, linkRole, label || null, subject, link.expiresAt, MAX_MEMBERS)
      .run()
    if (saved.meta.changes !== 1) {
      // The list went, or filled up, while the provider made it.
      await revokeLink(config, subject, link.id)
      return await ownedList(env.DB, listId, subject) ?? full()
    }

    return json({ links: await linksOf(env.DB, listId), created: { url: new URL(`/join/${link.code}`, env.APP_URL).toString(), expiresAt: link.expiresAt } }, 201)
  } catch (cause) {
    return failure(cause)
  }
}

/**
 * The owner cancels a link. It stops working here at once; if the provider cannot be reached, the
 * hourly job revokes it there. Someone who signed up with it but has not come here yet gets no list.
 */
export async function cancel(env: Env, subject: string, listId: string, linkId: string): Promise<Response> {
  const refused = await ownedList(env.DB, listId, subject)
  if (refused) {
    return refused
  }
  const link = await env.DB.prepare('SELECT id FROM list_links WHERE id = ? AND list_id = ?').bind(linkId, listId).first()
  if (link) {
    const held = await env.DB
      .prepare('UPDATE list_links SET held_by = created_by, held_at = ?2 WHERE id = ?1 AND (held_by IS NULL OR held_by = created_by OR held_at < ?3)')
      .bind(linkId, now(), staleHold()).run()
    if (held.meta.changes !== 1) {
      return json({ error: 'link_in_use', message: 'Someone is joining with this link right now. Try again in a moment.' }, 409)
    }
    await revokeEnded(env.DB, invitationConfig(env), subject)
  }

  return json({ links: await linksOf(env.DB, listId) })
}

/** GET /api/join/{code}: what a link is for, to whoever has it. Opening one uses nothing. */
export async function lookup(env: Env, code: string): Promise<Response> {
  const link = await find(env.DB, code)
  if (!link) {
    return ended()
  }
  const about = await env.DB
    .prepare('SELECT l.name AS list, p.name AS inviter FROM lists l LEFT JOIN people p ON p.subject = l.owner_subject WHERE l.id = ?')
    .bind(link.list_id).first<{ list: string, inviter: string | null }>()

  return json({ list: about?.list ?? '', inviter: about?.inviter || null, signUpUrl: link.signup_base + encodeURIComponent(code) })
}

/** POST /api/join/{code}: someone signed in here takes the list. */
export async function join(env: Env, person: Session, code: string): Promise<Response> {
  const link = await find(env.DB, code)
  if (!link) {
    return ended()
  }
  const has = async () => (await access(env.DB, link.list_id, person.sub)) !== null
  if (await has()) {
    // The owner trying their own link, or someone who has the list: the link stays for its person.
    return json({ listId: link.list_id })
  }
  if (!person.ev || person.email === '') {
    return json({ error: 'email_unverified', message: 'Confirm your email address with the sign-in service, sign in here again, then open the link.' }, 409)
  }
  const config = invitationConfig(env)
  if (!config) {
    return json({ error: 'invitations_unavailable', message: 'Links do not work right now. Try again later.' }, 503)
  }
  const full = () => json({ error: 'too_many_members', message: 'This list is shared with as many people as it can be. Ask its owner to make room.' }, 409)
  const count = await env.DB.prepare('SELECT COUNT(*) AS members FROM list_members WHERE list_id = ?').bind(link.list_id).first<{ members: number }>()
  if ((count?.members ?? 0) >= MAX_MEMBERS) {
    return full()
  }
  const held = await env.DB
    .prepare(`UPDATE list_links SET held_by = ?2, held_at = ?3 WHERE id = ?1
      AND (held_by IS NULL OR held_by = ?2 OR (held_by <> created_by AND held_at < ?4))`)
    .bind(link.id, person.sub, now(), staleHold()).run()
  if (held.meta.changes !== 1) {
    return ended()
  }
  let joined = false
  try {
    const status = await revokeLink(config, link.created_by, link.provider_id)
    if (status === 'revoked') {
      await admit(env.DB, link.id, person.sub, person.email)
    } else if (status === 'used') {
      // Perhaps by this very person, at the provider.
      await claimLinks(env, person.sub, person.email, person.ev)
    }
    joined = await has()

    return joined ? json({ listId: link.list_id }) : status === 'revoked' ? full() : ended()
  } catch (cause) {
    return failure(cause)
  } finally {
    if (!joined) {
      await env.DB.prepare('UPDATE list_links SET held_by = NULL, held_at = NULL WHERE id = ? AND held_by = ?').bind(link.id, person.sub).run()
    }
  }
}

/**
 * At sign-in: the lists of links this person used at the provider. Asked only while there are
 * links at all. Best effort for the caller: a failure leaves the link for the next sign-in.
 */
export async function claimLinks(env: Env, subject: string, email: string, verified: boolean): Promise<void> {
  const config = providerConfig(env)
  if (!config || !verified || email === '' || !await env.DB.prepare('SELECT 1 FROM list_links LIMIT 1').first()) {
    return
  }
  const used = await codeRedemptions(config, subject)
  const { results } = await env.DB
    .prepare('SELECT id FROM list_links WHERE provider_id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(used)).all<{ id: string }>()
  for (const link of results) {
    await admit(env.DB, link.id, subject, email)
  }
}

/** The list a link's page is for, when `path` is one, so signing in from it can lead to the list. */
export async function listOfJoinPath(db: D1Database, path: string): Promise<string | null> {
  const code = /^\/join\/([A-Za-z0-9-]{8,48})$/.exec(path)?.[1]

  return code ? (await find(db, code))?.list_id ?? null : null
}

/** Put someone on a link's list and end the link, together. A cancelled link admits nobody. */
async function admit(db: D1Database, linkId: string, subject: string, email: string): Promise<void> {
  const at = now()
  await db.batch([
    db.prepare(`INSERT INTO list_members (id, list_id, email, subject, role, added_by, added_at, claimed_at)
      SELECT ?1, k.list_id, ?2, ?3, k.role, k.created_by, ?4, ?4 FROM list_links k JOIN lists l ON l.id = k.list_id
      WHERE k.id = ?5 AND (k.held_by IS NULL OR k.held_by <> k.created_by) AND l.owner_subject <> ?3
        AND NOT EXISTS (SELECT 1 FROM list_members m WHERE m.list_id = k.list_id AND m.subject = ?3)
        AND (SELECT COUNT(*) FROM list_members m WHERE m.list_id = k.list_id) < ?6
      ON CONFLICT (list_id, email) DO UPDATE SET subject = excluded.subject, claimed_at = excluded.claimed_at WHERE list_members.subject IS NULL`)
      .bind(crypto.randomUUID(), email.toLowerCase(), subject, at, linkId, MAX_MEMBERS),
    db.prepare(`DELETE FROM list_links WHERE id = ?1 AND (held_by IS NULL OR held_by <> created_by)
      AND EXISTS (SELECT 1 FROM list_members m WHERE m.list_id = list_links.list_id AND m.subject = ?2)`).bind(linkId, subject),
  ])
}

/**
 * Revoke at the provider the links that ended here: cancelled ones, and those of deleted lists.
 * A few at a time; one that fails is tried again by the hourly job. `subject` limits it to one
 * person's links, whose request this is.
 */
export async function revokeEnded(db: D1Database, config: InvitationConfig | null, subject: string | null = null): Promise<void> {
  if (!config) {
    return
  }
  const { results } = await db
    .prepare(`SELECT id, provider_id, created_by FROM list_links k
      WHERE (?1 IS NULL OR created_by = ?1) AND (held_by = created_by OR NOT EXISTS (SELECT 1 FROM lists l WHERE l.id = k.list_id))
      ORDER BY held_at DESC LIMIT ?2`)
    .bind(subject, MAX_REVOCATIONS).all<{ id: string, provider_id: number, created_by: string }>()
  for (const link of results) {
    try {
      await revokeLink(config, link.created_by, link.provider_id)
      await db.prepare('DELETE FROM list_links WHERE id = ?').bind(link.id).run()
    } catch (cause) {
      console.warn('link not revoked', cause instanceof Error ? cause.message : 'unknown')
    }
  }
}

/** Forget links long expired. */
export async function pruneLinks(db: D1Database): Promise<void> {
  await db.prepare('DELETE FROM list_links WHERE expires_at < ?').bind(new Date(Date.now() - KEEP_EXPIRED_DAYS * 86_400_000).toISOString()).run()
}

const normalize = (code: string) => code.replace(/[\s-]+/g, '').toUpperCase()
const staleHold = () => new Date(Date.now() - HOLD_SECONDS * 1000).toISOString()

/** A link that works: known, not expired, not cancelled, its list still there. */
async function find(db: D1Database, code: string): Promise<LinkRow | null> {
  const normalized = normalize(code)
  if (!CODE.test(normalized)) {
    return null
  }

  return db
    .prepare(`SELECT k.id, k.list_id, k.provider_id, k.signup_base, k.created_by, k.expires_at FROM list_links k JOIN lists l ON l.id = k.list_id
      WHERE k.code_hash = ? AND k.expires_at > ? AND (k.held_by IS NULL OR k.held_by <> k.created_by)`)
    .bind(await sha256base64url(normalized), now()).first<LinkRow>()
}

function failure(cause: unknown): Response {
  if (cause instanceof InvitationError) {
    return invitationErrorResponse(cause)
  }
  throw cause
}
