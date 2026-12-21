import { seal, unseal } from './crypto'
import { type Env, type ProviderConfig, sessionSecret } from './env'
import { clearCookie, cookie, readCookie } from './http'
import { type ApplicationLink, type ProviderIdentity, identityStatus } from './provider'

export const SESSION_COOKIE = '__Host-labelmerge_session'
export const STATUS_COOKIE = '__Host-labelmerge_status'
const PURPOSE = 'session.v1'
const SESSION_LIFETIME_SECONDS = 14 * 24 * 60 * 60
/** How long a provider status answer is trusted before it is asked again (the provider's ceiling). */
export const STATUS_FRESHNESS_SECONDS = 5 * 60

/**
 * The whole session lives in a signed cookie; the server keeps no session rows. It records the
 * provider subject with the credential generation and recovery epoch it signed in with, so a
 * password reset, disablement or deletion at the provider ends it at the next status check.
 */
export interface Session {
  /** Derived from the original sign-in. Older sessions remain website-only. */
  canGrant?: boolean
  /** Optional navigation snapshot. Sessions issued before the switcher have none. */
  apps?: ApplicationLink[]
  sub: string
  name: string
  email: string
  /** The provider vouched for `email` (shares made to that address may be claimed). */
  ev: boolean
  cv: number
  re: number
  iat: number
  exp: number
  /** Initial confirmation in epoch seconds. Later checks use a separate status cookie. */
  chk: number
}

function now(): number {
  return Math.floor(Date.now() / 1000)
}

function isSession(value: unknown): value is Session {
  const s = value as Partial<Session> | null
  return typeof s === 'object' && s !== null && typeof s.sub === 'string' && typeof s.name === 'string' && typeof s.email === 'string' && typeof s.ev === 'boolean'
    && [s.cv, s.re, s.iat, s.exp, s.chk].every((n) => typeof n === 'number' && Number.isInteger(n))
}

export async function sessionCookie(env: Env, session: Session): Promise<string> {
  const secret = sessionSecret(env)
  if (!secret) {
    throw new Error('SESSION_SECRET is not configured')
  }

  return cookie(SESSION_COOKIE, await seal(secret, PURPOSE, session), Math.max(0, session.exp - now()))
}

export function newSession(identity: ProviderIdentity): Session {
  const issued = now()

  const session: Session = {
    sub: identity.sub,
    name: identity.name,
    email: identity.email,
    ev: identity.emailVerified,
    canGrant: identity.canGrant,
    cv: identity.credentialVersion,
    re: identity.recoveryEpoch,
    iat: issued,
    exp: issued + SESSION_LIFETIME_SECONDS,
    chk: issued,
  }
  // Budget the UTF-8 payload before base64 expansion. Leave room for the signature,
  // cookie attributes and a later status refresh. The full launcher is always available.
  const encoder = new TextEncoder()
  let remaining = 2700 - encoder.encode(JSON.stringify(session)).length - 10
  for (const app of identity.apps) {
    const bytes = encoder.encode(JSON.stringify(app)).length + 1
    if (bytes > remaining) continue
    session.apps ??= []
    session.apps.push(app)
    remaining -= bytes
  }

  return session
}

export type Authenticated =
  | { kind: 'user', session: Session, setCookie: string | null }
  | { kind: 'anonymous', setCookie: string | null }
  | { kind: 'unavailable' }
  | { kind: 'limited' }

/**
 * Whether this person has made too many changes in the last minute, on the website and through
 * assistants together. The prefix keeps the count separate if another Worker in the account uses
 * the same rate-limit namespace.
 */
export async function overSubjectLimit(env: Env, subject: string): Promise<boolean> {
  const { success } = await env.SUBJECT_LIMIT.limit({ key: `labelmerge:${subject}` })

  return !success
}

/**
 * Who is asking, revalidated with the provider when the last answer is older than
 * `STATUS_FRESHNESS_SECONDS`, or always when `fresh` (before a write). An inactive, changed or
 * rolled-back identity ends the session. If the provider cannot answer when it must, the result
 * is `unavailable`: an outage never stretches how long an old answer is trusted. Status checks
 * are a budget shared by everyone, so one person asking for too many is `limited` before the call.
 */
export async function authenticate(request: Request, env: Env, config: ProviderConfig | null, fresh = false): Promise<Authenticated> {
  const signed = readCookie(request, SESSION_COOKIE)
  const secret = sessionSecret(env)
  const session = config && secret && signed ? await unseal(secret, PURPOSE, signed) : null
  const checkedAt = now()
  if (!config || !secret || !signed || !isSession(session) || session.exp <= checkedAt) {
    return { kind: 'anonymous', setCookie: signed !== undefined ? clearCookie(SESSION_COOKIE) : null }
  }

  // A delayed response must never sign a browser back in after logout. Only the callback
  // issues a session. Bind the timestamp's MAC to this exact session without copying its data.
  const statusPurpose = 'status.v1.' + signed
  if (!fresh) {
    if (checkedAt - session.chk < STATUS_FRESHNESS_SECONDS) {
      return { kind: 'user', session, setCookie: null }
    }
    const last = await unseal(secret, statusPurpose, readCookie(request, STATUS_COOKIE))
    if (typeof last === 'number' && last <= checkedAt && checkedAt - last < STATUS_FRESHNESS_SECONDS) {
      return { kind: 'user', session, setCookie: null }
    }
  }

  if (await overSubjectLimit(env, session.sub)) {
    return { kind: 'limited' }
  }

  let status
  try {
    status = await identityStatus(config, session.sub)
  } catch (cause) {
    console.warn('identity status check failed', cause instanceof Error ? cause.message : 'unknown')
    return { kind: 'unavailable' }
  }

  const valid = status.active && status.subject === session.sub && status.credentialVersion === session.cv && status.recoveryEpoch <= session.re
  if (!valid) {
    return { kind: 'anonymous', setCookie: clearCookie(SESSION_COOKIE) }
  }

  const stamp = await seal(secret, statusPurpose, checkedAt)
  const ttl = Math.min(STATUS_FRESHNESS_SECONDS, session.exp - checkedAt)

  return { kind: 'user', session, setCookie: cookie(STATUS_COOKIE, stamp, ttl) }
}
