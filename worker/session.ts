import { seal, unseal } from './crypto'
import { type Env, type ProviderConfig, sessionSecret } from './env'
import { clearCookie, cookie, readCookie } from './http'
import { type ApplicationLink, type ProviderIdentity, identityStatus } from './provider'

export const SESSION_COOKIE = '__Host-labelmerge_session'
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
  /** When the provider last confirmed this subject, in epoch seconds. */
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

export async function readSession(request: Request, env: Env): Promise<Session | null> {
  const secret = sessionSecret(env)
  const value = secret ? await unseal(secret, PURPOSE, readCookie(request, SESSION_COOKIE)) : null

  return isSession(value) && value.exp > now() ? value : null
}

export type Authenticated =
  | { kind: 'user', session: Session, setCookie: string | null }
  | { kind: 'anonymous', setCookie: string | null }
  | { kind: 'unavailable' }

/**
 * Who is asking, revalidated with the provider when the last answer is older than
 * `STATUS_FRESHNESS_SECONDS`, or always when `fresh` (before a write). An inactive, changed or
 * rolled-back identity ends the session. If the provider cannot answer when it must, the result
 * is `unavailable`: an outage never stretches how long an old answer is trusted.
 */
export async function authenticate(request: Request, env: Env, config: ProviderConfig | null, fresh = false): Promise<Authenticated> {
  const present = readCookie(request, SESSION_COOKIE) !== undefined
  const session = config ? await readSession(request, env) : null
  if (!session || !config) {
    return { kind: 'anonymous', setCookie: present ? clearCookie(SESSION_COOKIE) : null }
  }

  const checkedAt = now()
  if (!fresh && checkedAt - session.chk < STATUS_FRESHNESS_SECONDS) {
    return { kind: 'user', session, setCookie: null }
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

  const refreshed = { ...session, chk: checkedAt }

  return { kind: 'user', session: refreshed, setCookie: await sessionCookie(env, refreshed) }
}
