import { base64url } from './crypto'
import type { InvitationConfig } from './env'
import { json } from './http'

/**
 * Invitations to labelmerge, sent by the identity provider at a list owner's request
 * (the provider's docs/application-invitations.md). labelmerge authenticates as its own client
 * (client credentials, scope `invitations:admit`) and names the owner in an RS256 actor
 * assertion bound to the exact URL and body. The provider decides who may invite and how many
 * invitations they have left (the `invite` verb on labelmerge's access list), sends the email,
 * and admits the person to labelmerge, with no roles, when they accept. Their access to a list
 * is still the share, claimed when they first sign in with the invited address.
 */

const TIMEOUT_MS = 10_000
const ASSERTION_TYPE = 'application-invitation+jwt'
const ASSERTION_SECONDS = 60
/** Revocations attempted in one request, so a large clean-up stays within the Worker's CPU budget. */
const MAX_REVOCATIONS_PER_REQUEST = 3
const encoder = new TextEncoder()

export class InvitationError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

export interface Authority {
  /** The provider's access list has invite rules. Without them labelmerge sends no invitations. */
  inForce: boolean
  /** May send a new invitation now. */
  allowed: boolean
  /**
   * May ask to resend one already sent: the access list lets them invite, even with no allowance
   * left. A resend spends none, unless the provider gave the invitation back when it expired; it
   * then refuses with `invite_allowance_spent` itself.
   */
  mayResend: boolean
  /** Null when the inviter's invitations are not limited. */
  allowance: { remaining: number, expiresAt: string | null } | null
}

export interface Issued {
  id: number
  expiresAt: string
  /** The single-use acceptance link. Shown once, to the owner who asked; never stored or logged. */
  link: string
  emailSent: boolean
}

/** What a provider refusal means to the owner. Anything else is reported as unavailable. */
const REFUSALS: Record<string, { status: number, message: string }> = {
  invite_not_permitted: { status: 403, message: 'Your account is not allowed to invite people to labelmerge.' },
  invite_allowance_spent: { status: 403, message: 'You have no invitations left.' },
  invite_allowance_expired: { status: 403, message: 'Your invitations have expired.' },
  actor_not_eligible: { status: 403, message: 'Your account cannot send invitations right now.' },
  rate_limited: { status: 429, message: 'Too many invitations for now. Try again later.' },
  concurrent_invitation: { status: 409, message: 'Another invitation to that address is being sent. Try again.' },
  invalid_request: { status: 422, message: 'The sign-in service does not accept that address.' },
  mail_unavailable: { status: 503, message: 'The sign-in service cannot send email right now.' },
}

const unavailable = () => new InvitationError(502, 'invitation_unavailable', 'The invitation could not be sent right now. Try again later.')

function hex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function fetchProvider(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw unavailable()
  }
}

let cachedToken: { key: string, token: string, until: number } | null = null

/** A client credentials token for `invitations:admit`, reused until shortly before it expires. */
async function clientToken(config: InvitationConfig, fresh: boolean): Promise<string> {
  const key = `${config.issuer}\n${config.clientId}`
  if (!fresh && cachedToken?.key === key && cachedToken.until > Date.now()) {
    return cachedToken.token
  }
  cachedToken = null
  const response = await fetchProvider(`${config.issuer}/oauth/token`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: config.clientId, client_secret: config.clientSecret, scope: 'invitations:admit' }),
  })
  const body = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok || typeof body?.access_token !== 'string' || body.access_token === '' || String(body.token_type).toLowerCase() !== 'bearer') {
    console.error('invitation token refused', response.status)
    throw unavailable()
  }
  const lifetime = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 60
  cachedToken = { key, token: body.access_token, until: Date.now() + Math.max(0, lifetime - 30) * 1000 }

  return body.access_token
}

const signingKeys = new Map<string, Promise<CryptoKey>>()

function signingKey(pem: string): Promise<CryptoKey> {
  let key = signingKeys.get(pem)
  if (!key) {
    const base64 = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '')
    key = crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
    key.catch(() => signingKeys.delete(pem))
    signingKeys.set(pem, key)
  }

  return key
}

/** The provider's actor assertion: this owner, this exact URL and body, used once, for a minute. */
export async function actorAssertion(config: InvitationConfig, subject: string, url: string, body: string): Promise<string> {
  const issuedAt = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', typ: ASSERTION_TYPE, kid: config.keyId }
  const claims = {
    iss: config.clientId,
    sub: subject,
    aud: url,
    iat: issuedAt,
    exp: issuedAt + ASSERTION_SECONDS,
    jti: hex(crypto.getRandomValues(new Uint8Array(32))),
    method: 'POST',
    body_sha256: hex(await crypto.subtle.digest('SHA-256', encoder.encode(body))),
  }
  const input = `${base64url(encoder.encode(JSON.stringify(header)))}.${base64url(encoder.encode(JSON.stringify(claims)))}`
  let key: CryptoKey
  try {
    key = await signingKey(config.privateKey)
  } catch {
    console.error('INVITATION_PRIVATE_KEY is not a usable RS256 PKCS #8 key')
    throw unavailable()
  }
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(input))

  return `${input}.${base64url(new Uint8Array(signature))}`
}

/** One call as `subject`. A token the provider no longer accepts is replaced once. */
async function send(config: InvitationConfig, subject: string, path: string, payload: Record<string, unknown>): Promise<{ status: number, body: Record<string, unknown> }> {
  const url = `${config.issuer}${path}`
  const text = JSON.stringify(payload)
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchProvider(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${await clientToken(config, attempt > 0)}`,
        'Actor-Assertion': await actorAssertion(config, subject, url, text),
      },
      body: text,
    })
    const parsed = await response.json().catch(() => null) as unknown
    const body = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
    if (response.status === 401 && body.error === 'invalid_token' && attempt === 0) {
      continue
    }

    return { status: response.status, body }
  }
}

function refusal(status: number, body: Record<string, unknown>): InvitationError {
  const code = typeof body.error === 'string' ? body.error : ''
  const known = REFUSALS[code]
  if (known) {
    return new InvitationError(known.status, code, known.message)
  }
  // Never the body: it can echo what was sent. The code says what to fix on either side.
  console.error('invitation refused', status, code || 'no error code')

  return unavailable()
}

function issued(config: InvitationConfig, body: Record<string, unknown>): Issued {
  const invitation = body.invitation as Record<string, unknown> | undefined
  const link = invitation?.link
  // The link is shown to the owner as a sign-up link, so it must lead to the provider itself.
  if (!invitation || typeof invitation.id !== 'number' || !Number.isInteger(invitation.id) || typeof invitation.expires_at !== 'string'
    || typeof link !== 'string' || !link.startsWith(`${config.issuer}/`)) {
    console.error('malformed invitation response')
    throw unavailable()
  }

  return { id: invitation.id, expiresAt: invitation.expires_at, link, emailSent: invitation.email_sent === true }
}

export async function authority(config: InvitationConfig, subject: string): Promise<Authority> {
  const { status, body } = await send(config, subject, '/api/application-invitations/authority', {})
  const answer = body.authority as Record<string, unknown> | undefined
  if (status !== 200 || !answer) {
    throw refusal(status, body)
  }
  const allowance = answer.allowance as Record<string, unknown> | null | undefined
  const allowed = answer.allowed === true

  return {
    inForce: answer.in_force === true,
    allowed,
    mayResend: allowed || answer.error === 'invite_allowance_spent' || answer.error === 'invite_allowance_expired',
    allowance: allowance && typeof allowance.remaining === 'number'
      ? { remaining: allowance.remaining, expiresAt: typeof allowance.expires_at === 'string' ? allowance.expires_at : null }
      : null,
  }
}

async function create(config: InvitationConfig, subject: string, email: string): Promise<Issued> {
  const { status, body } = await send(config, subject, '/api/application-invitations', { email })
  if (status !== 201) {
    throw refusal(status, body)
  }

  return issued(config, body)
}

/** A new link for an invitation; null when the provider no longer has it pending (make a new one). */
async function resend(config: InvitationConfig, subject: string, id: number): Promise<Issued | null> {
  const { status, body } = await send(config, subject, `/api/application-invitations/${id}/resend`, {})
  if (status === 404 || (status === 409 && body.error === 'invitation_not_pending')) {
    return null
  }
  if (status !== 200) {
    throw refusal(status, body)
  }

  return issued(config, body)
}

/** True once the provider holds no pending invitation under this id. */
async function revoke(config: InvitationConfig, subject: string, id: number): Promise<boolean> {
  const { status, body } = await send(config, subject, `/api/application-invitations/${id}/revoke`, {})

  return status === 200 || status === 404 || (status === 409 && body.error === 'invitation_accepted')
}

/** A link this person may pass to one other. The code is in this answer only. */
export async function createLink(config: InvitationConfig, subject: string): Promise<{ id: number, code: string, signupBase: string, expiresAt: string }> {
  const { status, body } = await send(config, subject, '/api/application-invite-links', {})
  if (status !== 201) {
    throw refusal(status, body)
  }
  const link = body.link as Record<string, unknown> | undefined
  const { code, url } = body
  // People are sent to `url` to sign up, so it must lead to the provider itself. It ends with the code.
  if (!link || typeof link.id !== 'number' || !Number.isInteger(link.id) || typeof link.expires_at !== 'string'
    || typeof code !== 'string' || !/^[A-Z0-9-]{8,48}$/.test(code)
    || typeof url !== 'string' || !url.startsWith(`${config.issuer}/`) || !url.endsWith(code)) {
    console.error('malformed link response')
    throw unavailable()
  }

  return { id: link.id, code, signupBase: url.slice(0, -code.length), expiresAt: link.expires_at }
}

/** Revoke a link of `subject`: how it stands at the provider now, or `gone` when it has no such link. */
export async function revokeLink(config: InvitationConfig, subject: string, id: number): Promise<string> {
  const { status, body } = await send(config, subject, `/api/application-invite-links/${id}/revoke`, {})
  if (status === 404 && body.error === 'code_not_found') {
    return 'gone'
  }
  const link = body.link as Record<string, unknown> | undefined
  if (status !== 200 || typeof link?.status !== 'string') {
    throw refusal(status, body)
  }

  return link.status
}

/**
 * Invite an address the owner has shared with. An earlier invitation to it is resent (a new link,
 * the old one stops working; it spends an invitation only if the provider gave that one back when it
 * expired); otherwise the provider makes a new one, which supersedes any other pending invitation
 * to that address.
 */
export async function invite(db: D1Database, config: InvitationConfig, subject: string, email: string): Promise<Issued> {
  // Without invite rules the provider leaves the decision to the application, and labelmerge has
  // no rule of its own: the operator turns inviting on by giving people `invite` on the list.
  const rules = await authority(config, subject)
  if (!rules.inForce) {
    throw new InvitationError(403, 'invitations_not_enabled', 'Inviting new people to labelmerge is not turned on.')
  }
  if (!rules.mayResend) {
    throw new InvitationError(403, 'invite_not_permitted', REFUSALS.invite_not_permitted!.message)
  }
  const existing = await db.prepare('SELECT provider_id FROM invitations WHERE email = ?').bind(email).first<{ provider_id: number }>()
  let result = existing ? await resend(config, subject, existing.provider_id) : null
  if (!result) {
    // A new invitation spends one; the provider refuses it too, but says so before any call.
    if (!rules.allowed) {
      throw refusal(403, { error: rules.mayResend ? 'invite_allowance_spent' : 'invite_not_permitted' })
    }
    result = await create(config, subject, email)
  }
  await db
    .prepare(`INSERT INTO invitations (email, provider_id, invited_by, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT (email) DO UPDATE SET provider_id = ?2, invited_by = ?3, created_at = ?4, expires_at = ?5`)
    .bind(email, result.id, subject, new Date().toISOString(), result.expiresAt)
    .run()
  // The share may have been removed while the provider answered: the removal found no
  // invitation to revoke then, so revoke it now rather than leave a working sign-up link.
  const waiting = await db.prepare('SELECT 1 FROM list_members WHERE email = ? AND subject IS NULL').bind(email).first()
  if (!waiting) {
    await revokeUnshared(db, config, subject, [email])
    throw new InvitationError(409, 'share_removed', 'That address no longer has a share waiting.')
  }

  return result
}

/** The addresses a list is still waiting on, read before the list or a share goes. */
export async function pendingAddresses(db: D1Database, listId: string): Promise<string[]> {
  const { results } = await db.prepare('SELECT email FROM list_members WHERE list_id = ? AND subject IS NULL').bind(listId).all<{ email: string }>()

  return results.map((row) => row.email)
}

/**
 * Revoke invitations whose address no list still has a pending share for, so a share removed by
 * mistake does not leave a working sign-up link: those to `emails` (the shares just removed),
 * whoever sent them, first, then this person's own. Best effort, a few at a time: one that fails
 * stays recorded and simply expires at the provider.
 */
export async function revokeUnshared(db: D1Database, config: InvitationConfig | null, subject: string, emails: string[] = []): Promise<void> {
  if (!config) {
    return
  }
  const { results } = await db
    .prepare(`SELECT email, provider_id FROM invitations i
      WHERE (invited_by = ?1 OR email IN (SELECT value FROM json_each(?2)))
        AND NOT EXISTS (SELECT 1 FROM list_members m WHERE m.email = i.email AND m.subject IS NULL)
      ORDER BY email IN (SELECT value FROM json_each(?2)) DESC LIMIT ?3`)
    .bind(subject, JSON.stringify(emails), MAX_REVOCATIONS_PER_REQUEST)
    .all<{ email: string, provider_id: number }>()
  for (const row of results) {
    try {
      if (await revoke(config, subject, row.provider_id)) {
        await db.prepare('DELETE FROM invitations WHERE email = ? AND provider_id = ?').bind(row.email, row.provider_id).run()
      }
    } catch (cause) {
      console.warn('invitation not revoked', cause instanceof Error ? cause.message : 'unknown')
    }
  }
}

/** Expired invitations nobody can use any more, whose address no list is waiting for. */
export async function pruneInvitations(db: D1Database): Promise<void> {
  await db
    .prepare(`DELETE FROM invitations WHERE expires_at < ? AND NOT EXISTS (SELECT 1 FROM list_members m WHERE m.email = invitations.email AND m.subject IS NULL)`)
    .bind(new Date().toISOString())
    .run()
}

export function invitationErrorResponse(cause: InvitationError): Response {
  return json({ error: cause.code, message: cause.message }, cause.status)
}

/** GET /api/invitations: whether this person may invite, for the sharing panel. */
export async function authorityResponse(config: InvitationConfig | null, subject: string): Promise<Response> {
  if (!config) {
    return json({ available: false, allowed: false, canResend: false, remaining: null, expiresAt: null, reason: null })
  }
  try {
    const answer = await authority(config, subject)
    // labelmerge has no invite rule of its own: without rules on the provider's access list,
    // nobody invites. The operator turns inviting on by giving people `invite` there.
    const allowed = answer.inForce && answer.allowed

    return json({
      available: true,
      allowed,
      canResend: answer.inForce && answer.mayResend,
      remaining: answer.allowance?.remaining ?? null,
      expiresAt: answer.allowance?.expiresAt ?? null,
      reason: !answer.inForce ? 'not_enabled' : allowed ? null : answer.mayResend ? 'allowance_spent' : 'not_permitted',
    })
  } catch (cause) {
    if (cause instanceof InvitationError) {
      return json({ available: true, allowed: false, canResend: false, remaining: null, expiresAt: null, reason: 'unavailable' })
    }
    throw cause
  }
}
