import { randomToken, safeEqual, seal, sha256base64url, unseal } from './crypto'
import { type Env, providerConfig, sessionSecret } from './env'
import { clearCookie, cookie, error, isSameOrigin, navigate, readCookie, redirect, safeReturnPath } from './http'
import { ProviderError, authorizeUrl, exchangeCode, fetchIdentity, requiresResponseIssuer } from './provider'
import { SESSION_COOKIE, STATUS_COOKIE, newSession, sessionCookie } from './session'
import { claimLinks, listOfJoinPath } from './links'
import { claimShares } from './members'
import { access, rememberPerson } from './store'

const FLOW_COOKIE = '__Host-labelmerge_signin'
const FLOW_PURPOSE = 'signin.v1'
const FLOW_LIFETIME_SECONDS = 10 * 60

interface Flow {
  issuer: string
  requireIss: boolean
  state: string
  verifier: string
  ret: string
  iat: number
}

function isFlow(value: unknown): value is Flow {
  const f = value as Partial<Flow> | null
  return typeof f === 'object' && f !== null && typeof f.issuer === 'string' && typeof f.requireIss === 'boolean'
    && typeof f.state === 'string' && typeof f.verifier === 'string' && typeof f.ret === 'string' && typeof f.iat === 'number'
}

function backWith(problem: string, cookies: string[] = []): Response {
  return redirect(`/?signin=${encodeURIComponent(problem)}`, cookies)
}

/** GET /auth/login: start an authorization-code flow with PKCE (S256). */
export async function login(request: Request, env: Env): Promise<Response> {
  const config = providerConfig(env)
  const secret = sessionSecret(env)
  if (!config || !secret) {
    return error(503, 'sign_in_unavailable', 'Sign-in is not configured on this site.')
  }

  let requireIss: boolean
  try {
    requireIss = await requiresResponseIssuer(config)
  } catch (cause) {
    if (!(cause instanceof ProviderError)) throw cause
    return error(503, 'sign_in_unavailable', 'Sign-in is temporarily unavailable. Please try again later.')
  }

  const flow: Flow = {
    issuer: config.issuer,
    requireIss,
    state: randomToken(),
    verifier: randomToken(48),
    ret: safeReturnPath(new URL(request.url).searchParams.get('return')),
    iat: Math.floor(Date.now() / 1000),
  }
  const target = authorizeUrl(config, flow.state, await sha256base64url(flow.verifier))

  return redirect(target, [cookie(FLOW_COOKIE, await seal(secret, FLOW_PURPOSE, flow), FLOW_LIFETIME_SECONDS)])
}

/**
 * GET /auth/callback. Every check runs before the code is spent: a sign-in cookie this browser
 * was given, not expired, the same `state`, and no `iss` naming another server (RFC 9207).
 * The cookie is cleared whatever happens, so a response can be used once.
 */
export async function callback(request: Request, env: Env): Promise<Response> {
  const config = providerConfig(env)
  const secret = sessionSecret(env)
  if (!config || !secret) {
    return error(503, 'sign_in_unavailable', 'Sign-in is not configured on this site.')
  }

  const clear = clearCookie(FLOW_COOKIE)
  const params = new URL(request.url).searchParams
  const flow = await unseal(secret, FLOW_PURPOSE, readCookie(request, FLOW_COOKIE))
  if (!isFlow(flow) || Math.floor(Date.now() / 1000) - flow.iat > FLOW_LIFETIME_SECONDS) {
    return backWith('expired', [clear])
  }
  if (!safeEqual(params.get('state') ?? '', flow.state)) {
    return backWith('failed', [clear])
  }
  // RFC 9207 applies to successful and error responses. Use the policy from this flow.
  const issuers = params.getAll('iss')
  if (flow.issuer !== config.issuer || (issuers.length === 0 ? flow.requireIss : issuers.length !== 1 || issuers[0] !== flow.issuer)) {
    return backWith('failed', [clear])
  }
  if (params.has('error')) {
    return backWith(params.get('error') === 'access_denied' ? 'denied' : 'failed', [clear])
  }
  const code = params.get('code')
  if (!code) {
    return backWith('failed', [clear])
  }

  try {
    const token = await exchangeCode(config, code, flow.verifier)
    const identity = await fetchIdentity(config, token)
    // Best effort: a sign-in should not fail because a display name could not be stored.
    await rememberPerson(env.DB, { subject: identity.sub, name: identity.name, email: identity.email, emailVerified: identity.emailVerified })
      .catch((cause: unknown) => console.error('could not record person', cause instanceof Error ? cause.message : 'unknown'))
    await claimShares(env.DB, identity.sub, identity.email, identity.emailVerified)
      .catch((cause: unknown) => console.error('could not claim shares', cause instanceof Error ? cause.message : 'unknown'))
    // Read first: claiming a link ends it, and its page would then say so.
    const opened = await listOfJoinPath(env.DB, flow.ret)
    await claimLinks(env, identity.sub, identity.email, identity.emailVerified)
      .catch((cause: unknown) => console.error('could not claim links', cause instanceof Error ? cause.message : 'unknown'))

    const target = opened && await access(env.DB, opened, identity.sub) ? `/lists/${opened}` : flow.ret

    return redirect(target, [clear, await sessionCookie(env, newSession(identity))])
  } catch (cause) {
    if (!(cause instanceof ProviderError)) {
      throw cause
    }
    console.warn('sign-in failed', cause.message)

    return backWith('failed', [clear])
  }
}

/** POST /auth/logout. End local sign-in even if provider sign-out is unavailable. */
export function logout(request: Request, env: Env): Response {
  if (!isSameOrigin(request)) {
    return error(403, 'cross_origin', 'Cross-site request refused.')
  }

  const cookies = [clearCookie(SESSION_COOKIE), clearCookie(STATUS_COOKIE), clearCookie(FLOW_COOKIE)]
  const config = providerConfig(env)
  if (!config) {
    return redirect('/', cookies)
  }

  const target = new URL('/oauth/end-session', config.issuer)
  target.searchParams.set('client_id', config.clientId)
  target.searchParams.set('post_logout_redirect_uri', new URL('/', config.redirectUri).href)
  const headers = new Headers()
  for (const cookie of cookies) headers.append('Set-Cookie', cookie)

  return navigate(target, headers, 'Signing out', 'Continue signing out at the identity provider')
}
