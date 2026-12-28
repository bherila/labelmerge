import { createHash, createVerify, generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type Entry, type Op, applyOps, normalizeListSettings } from '../src/lib/entries'
import { signInReturnPath } from '../src/lib/signIn'
import { decodeZpl } from '../src/lib/upload'
import { readZplFile } from '../src/lib/zplFile'
import { seal } from '../worker/crypto'
import { type Env, providerConfig } from '../worker/env'
import { MAX_BODY_BYTES, readJson, safeReturnPath } from '../worker/http'
import worker from '../worker/index'
import { STATUS_FRESHNESS_SECONDS, type Session } from '../worker/session'
import { pruneChanges } from '../worker/store'
import { probeShippo } from '../worker/shippo'
import { reconcileTombstones } from '../worker/tombstones'
import { fakeD1 } from './d1'
import { fakeKV } from './kv'

const APP = 'https://labels.example.test'
const ISSUER = 'https://identity.example.test'
const DISCOVERY = '/.well-known/oauth-authorization-server'
const SINGLE = 'urn:auth-manager:acr:single'
const SECRET = 'test-session-secret-that-is-long-enough-0123456789'

const INVITATION_KEYS = generateKeyPairSync('rsa', { modulusLength: 2048 })
const INVITATION_PRIVATE_KEY = INVITATION_KEYS.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string

interface InvitationState {
  authority: Record<string, unknown>
  /** Answer the next create, resend or revoke with this error instead. */
  refuse: { status: number, error: string } | null
  emailSent: boolean
  /** Provider invitations by id, as the provider holds them. */
  issued: Map<number, { email: string, status: 'pending' | 'revoked' | 'accepted' }>
  /** Each call: path, actor and body, after the token and assertion were checked. */
  calls: { path: string, sub: string, body: Record<string, unknown> }[]
  tokens: Set<string>
  tokensIssued: number
  jtis: Set<string>
  /** Links by id, as the provider holds them; `usedBy` is the subject who signed up with it. */
  links: Map<number, { owner: string, code: string, status: 'active' | 'revoked' | 'used', usedBy?: string }>
  /** Runs while a link is being revoked, before the provider answers. */
  duringRevoke: (() => Promise<void>) | null
  /** Runs while a create is in flight, before the provider answers. */
  duringCreate: (() => void) | null
}

interface ProviderState {
  invitations: InvitationState
  status: Record<string, unknown> | 'down'
  metadata: Response
  identity: Record<string, unknown>
  tombstones: { id: string, subject: string }[]
  acknowledged: string[]
  calls: string[]
}

let provider: ProviderState
let env: Env

function makeEnv(): Env {
  return {
    APP_URL: APP,
    DB: fakeD1(),
    ASSETS: { fetch: async () => new Response('asset') } as unknown as Fetcher,
    OAUTH_KV: fakeKV(),
    OAUTH_LIMIT: { limit: async () => ({ success: true }) } as unknown as RateLimit,
    SUBJECT_LIMIT: { limit: async () => ({ success: true }) } as unknown as RateLimit,
    OAUTH_ISSUER: ISSUER,
    OAUTH_CLIENT_ID: 'client-1',
    OAUTH_CLIENT_SECRET: 'secret-1',
    SESSION_SECRET: SECRET,
  } as Env
}

beforeEach(() => {
  env = makeEnv()
  provider = {
    status: { contract_version: 1, active: true, subject: '42', credential_version: 3, recovery_epoch: 1 },
    metadata: new Response(null, { status: 404 }),
    identity: { acr: SINGLE, amr: ['pwd'], sub: '42', name: 'Jane Doe', email: 'jane@example.test', email_verified: true, credential_version: 3, recovery_epoch: 1 },
    tombstones: [],
    acknowledged: [],
    calls: [],
    invitations: {
      authority: { in_force: true, allowed: true, error: null, allowance: { remaining: 2, expires_at: null } },
      refuse: null,
      emailSent: true,
      issued: new Map(),
      calls: [],
      tokens: new Set(),
      tokensIssued: 0,
      jtis: new Set(),
      duringCreate: null,
      links: new Map(),
      duringRevoke: null,
    },
  }
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    provider.calls.push(`${init.method ?? 'GET'} ${url.pathname}`)
    expect(url.origin).toBe(ISSUER)
    const headers = new Headers(init.headers)
    if (url.pathname === DISCOVERY) {
      expect(headers.has('Authorization')).toBe(false)
      expect(init.redirect).toBe('manual')
      return provider.metadata.clone()
    }
    if (url.pathname === '/oauth/token' && new URLSearchParams(init.body as URLSearchParams).get('grant_type') === 'client_credentials') {
      const body = new URLSearchParams(init.body as URLSearchParams)
      expect(Object.fromEntries(body)).toEqual({ grant_type: 'client_credentials', client_id: 'client-1', client_secret: 'secret-1', scope: 'invitations:admit' })
      const token = `cc-${provider.invitations.tokensIssued += 1}`
      provider.invitations.tokens.add(token)
      return Response.json({ access_token: token, token_type: 'Bearer', expires_in: 300 })
    }
    if (url.pathname === '/api/reconciliation/code-redemptions') {
      expect(headers.get('Authorization')).toBe(`Basic ${btoa('client-1:secret-1')}`)
      const subject = url.searchParams.get('subject')
      const redemptions = [...provider.invitations.links].filter(([, link]) => link.usedBy === subject)
        .map(([id], index) => ({ id: index + 1, subject, code_id: id, redeemed_at: '2026-12-23T00:00:00+00:00', payload: null }))
      return Response.json({ contract_version: 1, application: 'labelmerge', redemptions, next_after: null })
    }
    if (url.pathname.endsWith('/revoke')) {
      await provider.invitations.duringRevoke?.()
    }
    if (url.pathname.startsWith('/api/application-invit')) {
      return invitationEndpoint(url, init)
    }
    if (url.pathname === '/oauth/token') {
      const body = new URLSearchParams(init.body as URLSearchParams)
      expect(headers.get('Authorization')).toBe(`Basic ${btoa('client-1:secret-1')}`)
      expect(body.get('redirect_uri')).toBe(`${APP}/auth/callback`)
      return body.get('code') === 'good' ? Response.json({ access_token: 'at', token_type: 'Bearer' }) : Response.json({ error: 'invalid_grant' }, { status: 400 })
    }
    if (url.pathname === '/api/oauth/user') {
      expect(headers.get('Authorization')).toBe('Bearer at')
      return Response.json(provider.identity)
    }
    if (url.pathname === '/api/reconciliation/identity-status') {
      return provider.status === 'down' ? new Response('', { status: 503 }) : Response.json(provider.status)
    }
    if (url.pathname === '/api/reconciliation/identity-tombstones') {
      return Response.json({ contract_version: 1, data: provider.tombstones, has_more: false, next_cursor: null })
    }
    const ack = /^\/api\/reconciliation\/identity-tombstones\/(.+)\/acknowledgement$/.exec(url.pathname)
    if (ack && init.method === 'PUT') {
      provider.acknowledged.push(ack[1]!)
      return Response.json({ acknowledged_at: 'now' })
    }
    return new Response('not found', { status: 404 })
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The provider's application invitation endpoints, checking the token and actor assertion as it does. */
function invitationEndpoint(url: URL, init: RequestInit): Response {
  const state = provider.invitations
  const headers = new Headers(init.headers)
  const token = (headers.get('Authorization') ?? '').replace(/^Bearer /, '')
  if (!state.tokens.has(token)) {
    return Response.json({ error: 'invalid_token', message: 'Unauthenticated.' }, { status: 401 })
  }
  const text = init.body as string
  const [header, claims, signature] = (headers.get('Actor-Assertion') ?? '').split('.')
  const decode = (part: string | undefined) => JSON.parse(Buffer.from(part ?? '', 'base64url').toString()) as Record<string, unknown>
  const verified = createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(INVITATION_KEYS.publicKey, Buffer.from(signature ?? '', 'base64url'))
  expect(verified).toBe(true)
  expect(decode(header)).toEqual({ alg: 'RS256', typ: 'application-invitation+jwt', kid: 'labelmerge-1' })
  const claim = decode(claims)
  expect(Object.keys(claim).sort()).toEqual(['aud', 'body_sha256', 'exp', 'iat', 'iss', 'jti', 'method', 'sub'])
  expect(claim).toMatchObject({ iss: 'client-1', aud: url.href, method: 'POST', body_sha256: createHash('sha256').update(text).digest('hex') })
  expect(claim.jti).toMatch(/^[a-f0-9]{64}$/)
  expect(state.jtis.has(claim.jti as string)).toBe(false)
  state.jtis.add(claim.jti as string)
  expect((claim.exp as number) - (claim.iat as number)).toBeLessThanOrEqual(60)
  const body = JSON.parse(text) as Record<string, unknown>
  state.calls.push({ path: url.pathname, sub: claim.sub as string, body })

  const issue = (id: number, status: number) => Response.json({ invitation: { id, status: 'pending', expires_at: '2099-01-08T00:00:00Z', link: `${ISSUER}/invitations/secret-${id}-${state.calls.length}`, email_sent: state.emailSent } }, { status })
  const refused = () => state.refuse ? Response.json({ error: state.refuse.error, message: 'Provider wording.' }, { status: state.refuse.status }) : null
  if (url.pathname === '/api/application-invitations/authority') {
    return Response.json({ authority: state.authority })
  }
  if (url.pathname === '/api/application-invitations') {
    const refusal = refused()
    if (refusal) return refusal
    for (const invitation of state.issued.values()) {
      if (invitation.email === body.email && invitation.status === 'pending') invitation.status = 'revoked'
    }
    const id = state.issued.size + 1
    state.issued.set(id, { email: body.email as string, status: 'pending' })
    state.duringCreate?.()
    return issue(id, 201)
  }
  if (url.pathname.startsWith('/api/application-invite-links')) {
    if (state.refuse) return refused()!
    const shape = (id: number) => ({ id, status: state.links.get(id)!.status, expires_at: '2099-01-08T00:00:00Z', created_at: '2026-12-23T00:00:00Z', payload: null })
    if (url.pathname === '/api/application-invite-links') {
      expect(body).toEqual({})
      const id = state.links.size + 1
      const code = `ABCD-EFGH-JKM${id + 1}`
      state.links.set(id, { owner: claim.sub as string, code, status: 'active' })
      state.duringCreate?.()
      return Response.json({ link: shape(id), code, url: `${ISSUER}/codes?code=${code}` }, { status: 201 })
    }
    const id = Number(/^\/api\/application-invite-links\/(\d+)\/revoke$/.exec(url.pathname)?.[1])
    const link = state.links.get(id)
    if (!link || link.owner !== claim.sub) return Response.json({ error: 'code_not_found' }, { status: 404 })
    if (link.status !== 'used') link.status = 'revoked'
    return Response.json({ link: shape(id) })
  }
  const match = /^\/api\/application-invitations\/(\d+)\/(resend|revoke)$/.exec(url.pathname)
  const invitation = match ? state.issued.get(Number(match[1])) : undefined
  if (!match || !invitation) {
    return Response.json({ error: 'invitation_not_found' }, { status: 404 })
  }
  if (match[2] === 'resend') {
    if (invitation.status !== 'pending') return Response.json({ error: 'invitation_not_pending' }, { status: 409 })
    return refused() ?? issue(Number(match[1]), 200)
  }
  if (invitation.status === 'accepted') return Response.json({ error: 'invitation_accepted' }, { status: 409 })
  if (state.refuse) return refused()!
  invitation.status = 'revoked'
  return Response.json({ invitation: { id: Number(match[1]), status: 'revoked' } })
}


export function executionContext(): ExecutionContext {
  return { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
}

function call(path: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.cookie) {
    headers.set('Cookie', init.cookie)
  }
  if (init.method && init.method !== 'GET' && !headers.has('Origin')) {
    headers.set('Origin', APP)
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  return worker.fetch(new Request(`${APP}${path}`, { ...init, headers }) as never, env, executionContext())
}

function cookiesFrom(response: Response): Record<string, string> {
  const result: Record<string, string> = {}
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(';')
    const index = pair!.indexOf('=')
    result[pair!.slice(0, index)] = pair!.slice(index + 1)
  }

  return result
}

async function sessionFor(overrides: Partial<Session> = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const session: Session = { sub: '42', name: 'Jane Doe', email: 'jane@example.test', ev: true, cv: 3, re: 1, iat: now, exp: now + 3600, chk: now, ...overrides }

  return `__Host-labelmerge_session=${await seal(SECRET, 'session.v1', session)}`
}

async function signIn(returnTo = '/lists'): Promise<{ response: Response, cookie: string | undefined }> {
  const start = await call(`/auth/login?return=${returnTo}`)
  const flow = cookiesFrom(start)['__Host-labelmerge_signin']
  const state = new URL(start.headers.get('Location')!).searchParams.get('state')!
  const response = await call(`/auth/callback?code=good&state=${state}&iss=${encodeURIComponent(ISSUER)}`, { cookie: `__Host-labelmerge_signin=${flow}` })
  const session = cookiesFrom(response)['__Host-labelmerge_session']

  return { response, cookie: session ? `__Host-labelmerge_session=${session}` : undefined }
}

describe('switcher artwork', () => {
  const url = 'https://notes.example.test/start'
  const app = { key: 'client-label', name: 'Notes', url }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const digest = createHash('sha256').update(png).digest('hex')
  const src = '/api/application-icons/' + digest + '.png'

  it('looks up only signed-in destinations outside sign-in and /api/me, and limits reuse to matching URLs', async () => {
    const alt = url + '/other'
    provider.identity.apps = [app, { ...app, key: 'other', url: alt }]
    const { cookie } = await signIn()
    await call('/api/me', { cookie })
    expect(provider.calls).toEqual([`GET ${DISCOVERY}`, 'POST /oauth/token', 'GET /api/oauth/user'])
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ artwork: [
      { url, key: 'notes', digest, ignored: 'ignored' },
      { url: alt, key: 'other', digest: null },
      { url: 'https://extra.example.test/', key: 'extra', digest },
    ] }))
    vi.stubGlobal('fetch', fetch)
    const response = await call('/api/application-artwork?url=extra', { cookie })
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    expect(await response.json()).toEqual({ artwork: { [url]: { key: 'notes', src }, [alt]: { key: 'other' } } })
    expect(fetch).toHaveBeenCalledWith(ISSUER + '/api/reconciliation/application-artwork', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ urls: [url, alt] }), redirect: 'manual',
      headers: expect.objectContaining({ Authorization: 'Basic ' + btoa('client-1:secret-1') }),
    }))
    const second = await sessionFor({ sub: 'other', apps: [app] })
    expect(await (await call('/api/application-artwork', { cookie: second })).json()).toEqual({ artwork: { [url]: { key: 'notes', src } } })
    expect((await call('/api/application-artwork')).status).toBe(401)
    expect(await (await call('/api/application-artwork', { cookie: await sessionFor() })).json()).toEqual({ artwork: {} })
    expect(fetch).toHaveBeenCalledTimes(1)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000)
    try {
      fetch.mockResolvedValueOnce(Response.json({ artwork: [{ url, key: 'notes', digest: null }] }))
      const fresh = await sessionFor({ apps: [app] })
      expect(await (await call('/api/application-artwork', { cookie: fresh })).json()).toEqual({ artwork: { [url]: { key: 'notes' } } })
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('shares a status check with cached artwork and other reads, but never with writes', async () => {
    const launch = url + '/cached'
    const stale = await sessionFor({ apps: [{ ...app, url: launch }], chk: 0 })
    const fetch = vi.mocked(globalThis.fetch)
    fetch.mockResolvedValueOnce(Response.json(provider.status)).mockResolvedValueOnce(
      Response.json({ artwork: [{ url: launch, key: 'notes', digest: null }] }),
    )

    const first = await call('/api/application-artwork', { cookie: stale })
    const tile = { artwork: { [launch]: { key: 'notes' } } }
    expect(await first.json()).toEqual(tile)
    expect(first.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-labelmerge_status=.+; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/),
    ])
    const cookie = stale + '; __Host-labelmerge_status=' + cookiesFrom(first)['__Host-labelmerge_status']
    const next = await call('/api/application-artwork', { cookie })
    expect(await next.json()).toEqual(tile)
    expect(next.headers.getSetCookie()).toEqual([])
    expect((await call('/api/me', { cookie })).status).toBe(200)
    expect(fetch).toHaveBeenCalledTimes(2)

    provider.status = { contract_version: 1, active: false, recovery_epoch: 1 }
    expect((await call('/api/lists', { method: 'POST', cookie })).status).toBe(401)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('does not restore a session when artwork arrives after sign-out', async () => {
    const launch = url + '/delayed'
    const cookie = await sessionFor({ apps: [{ ...app, url: launch }], chk: 0 })
    let markStarted!: () => void
    let finish!: (response: Response) => void
    const started = new Promise<void>(resolve => { markStarted = resolve })
    const delayed = new Promise<Response>(resolve => { finish = resolve })
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(Response.json(provider.status)).mockImplementationOnce(() => {
      markStarted()
      return delayed
    })
    const pending = call('/api/application-artwork', { cookie })
    await started
    const signedOut = await call('/auth/logout', { method: 'POST', cookie })
    finish(Response.json({ artwork: [{ url: launch, key: 'notes', digest: null }] }))
    const response = await pending
    expect(response.status).toBe(200)
    const jar = { ...cookiesFrom(signedOut), ...cookiesFrom(response) }
    expect(jar['__Host-labelmerge_session']).toBe('')
    expect(jar['__Host-labelmerge_status']).toBeTruthy()
    const after = Object.entries(jar).map(([name, value]) => name + '=' + value).join('; ')
    expect((await call('/api/application-artwork', { cookie: after })).status).toBe(401)
    expect(await (await call('/api/me', { cookie: after })).json()).toMatchObject({ user: null })
  })

  it('refuses to look up a revoked session and treats unavailable or malformed artwork as optional', async () => {
    provider.status = { contract_version: 1, active: false, recovery_epoch: 1 }
    const apps = [{ ...app, url: 'https://not-found.example.test/' }]
    const stale = await sessionFor({ apps, chk: 0 })
    const revoked = await call('/api/application-artwork', { cookie: stale })
    expect(revoked.status).toBe(401)
    expect(cookiesFrom(revoked)['__Host-labelmerge_session']).toBe('')
    expect(provider.calls).toEqual(['POST /api/reconciliation/identity-status'])
    const cookie = await sessionFor({ apps })
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(
      Response.json({ artwork: [null, { url: apps[0]!.url, key: 'notes', digest: 'invalid' }] }),
    )
    vi.stubGlobal('fetch', fetch)
    for (let i = 0; i < 2; i++) {
      expect(await (await call('/api/application-artwork', { cookie })).json()).toEqual({ artwork: {} })
    }
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('serves only verified immutable public PNG bytes without forwarding request or response credentials', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(png, { headers: { 'Content-Type': 'image/png', 'Set-Cookie': 'ignored' } }))
    vi.stubGlobal('fetch', fetch)
    const response = await call(src + '?ignored', { cookie: await sessionFor(), headers: { Authorization: 'ignored' } })
    expect(fetch).toHaveBeenCalledWith(ISSUER + src, expect.objectContaining({
      redirect: 'manual', headers: { Accept: 'image/png' },
    }))
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expect(response.headers.get('Cache-Control')).toContain('immutable')
    expect(response.headers.get('Content-Type')).toBe('image/png')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png)
    expect((await call('/api/application-icons/invalid.png')).status).toBe(404)
    expect((await call(src, { method: 'POST' })).status).toBe(404)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('rejects redirects, wrong type, corrupt and oversized images without caching errors', async () => {
    const pngResponse = (bytes: Uint8Array<ArrayBuffer>) => new Response(bytes, { headers: { 'Content-Type': 'image/png' } })
    const wrong = Buffer.from('wrong')
    const large = Buffer.concat([png, Buffer.alloc(262144)])
    const pathFor = (bytes: Uint8Array) => '/api/application-icons/' + createHash('sha256').update(bytes).digest('hex') + '.png'
    for (const [path, upstream] of [
      [src, Response.redirect('https://other.example.test/')],
      [src, new Response(png, { headers: { 'Content-Type': 'text/html' } })],
      [src, pngResponse(Buffer.concat([png, png]))],
      [pathFor(wrong), pngResponse(wrong)],
      [pathFor(large), pngResponse(large)],
    ] as const) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(upstream))
      const response = await call(path)
      expect(response.ok).toBe(false)
      expect(response.headers.get('Cache-Control')).toContain('no-store')
    }
  })
})

describe('sign-in', () => {
  it('starts an authorization-code flow with S256 PKCE and a short-lived, host-only cookie', async () => {
    const response = await call('/auth/login')
    expect(response.status).toBe(303)
    const location = new URL(response.headers.get('Location')!)
    expect(location.origin + location.pathname).toBe(`${ISSUER}/oauth/authorize`)
    expect(location.searchParams.get('scope')).toBe('identity:read')
    expect(location.searchParams.get('code_challenge_method')).toBe('S256')
    expect(location.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(location.searchParams.get('redirect_uri')).toBe(`${APP}/auth/callback`)
    expect(response.headers.getSetCookie()[0]).toMatch(/^__Host-labelmerge_signin=.+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/)
  })

  it('shares only navigation fields from this sign-in and hides them on guest pages', async () => {
    const app = { key: 'notes', name: 'Notes', url: 'https://notes.example.test/sign-in?from=grid' }
    provider.identity.apps = [{ ...app, extra: 'unused' }, null, { ...app, url: '/relative' }, { key: 'other' }]
    const { cookie } = await signIn()
    provider.calls = []
    const response = await call('/api/me', { cookie })
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    const me = await response.json() as { switcher: unknown }
    expect(me.switcher).toEqual({ providerUrl: ISSUER, applications: [app] })
    expect(provider.calls).toEqual([])
    expect(await (await call('/api/me')).json()).toEqual({ signInAvailable: true, user: null })
    expect(await (await call('/api/me', { cookie: await sessionFor() })).json()).toMatchObject({
      switcher: { providerUrl: ISSUER, applications: [] },
    })
  })

  it('keeps sign-in working for a large directory and bounds the serialized cookie', async () => {
    provider.identity.apps = Array.from({ length: 150 }, (_, i) => ({
      key: 'app-' + i, name: 'Example '.repeat(5) + 'Á⭐', url: 'https://app.example.test/launch/' + i,
    }))
    const { cookie } = await signIn()
    expect(cookie).toBeDefined()
    expect(cookie!.length).toBeLessThan(3900)
    const me = await (await call('/api/me', { cookie })).json() as { switcher: { applications: unknown[] } }
    expect(me.switcher.applications.length).toBeGreaterThan(0)
    expect(me.switcher.applications.length).toBeLessThanOrEqual(12)
  })

  it('signs in and returns to the requested page', async () => {
    const { response, cookie } = await signIn()
    expect(response.headers.get('Location')).toBe('/lists')
    expect(cookie).toBeDefined()
    const me = await (await call('/api/me', { cookie })).json()
    expect(me).toEqual({ signInAvailable: true, switcher: { providerUrl: ISSUER, applications: [] }, user: { subject: '42', name: 'Jane Doe', email: 'jane@example.test' } })
    const person = await env.DB.prepare('SELECT name, email, email_verified FROM people WHERE subject = ?').bind('42').first()
    expect(person).toEqual({ name: 'Jane Doe', email: 'jane@example.test', email_verified: 1 })
  })

  it.each([
    ['a different state', (state: string) => `code=good&state=${state}x&iss=${encodeURIComponent(ISSUER)}`],
    ['another issuer', (state: string) => `code=good&state=${state}&iss=${encodeURIComponent('https://evil.example.test')}`],
    ['a code the provider refuses', (state: string) => `code=bad&state=${state}&iss=${encodeURIComponent(ISSUER)}`],
  ])('refuses a callback with %s, spending no code unless it is the last check', async (_name, query) => {
    const start = await call('/auth/login')
    const flow = cookiesFrom(start)['__Host-labelmerge_signin']
    const state = new URL(start.headers.get('Location')!).searchParams.get('state')!
    const response = await call(`/auth/callback?${query(state)}`, { cookie: `__Host-labelmerge_signin=${flow}` })
    expect(response.headers.get('Location')).toBe('/?signin=failed')
    expect(cookiesFrom(response)['__Host-labelmerge_session']).toBeUndefined()
    expect(cookiesFrom(response)['__Host-labelmerge_signin']).toBe('')
  })

  it.each([
    ['a legacy profile without metadata', new Response(null, { status: 404 })],
    ['an omitted capability', Response.json({ issuer: ISSUER })],
    ['an explicit opt-out', Response.json({ issuer: ISSUER, authorization_response_iss_parameter_supported: false })],
  ])('accepts a callback without iss for %s', async (_label, metadata) => {
    provider.metadata = metadata
    const start = await call('/auth/login?return=/lists')
    const flow = cookiesFrom(start)['__Host-labelmerge_signin']
    const state = new URL(start.headers.get('Location')!).searchParams.get('state')!
    const response = await call(`/auth/callback?code=good&state=${state}`, { cookie: `__Host-labelmerge_signin=${flow}` })
    expect(response.headers.get('Location')).toBe('/lists')
    expect(cookiesFrom(response)['__Host-labelmerge_session']).toBeTruthy()
  })

  it.each([
    ['a temporary failure', new Response(null, { status: 503 })],
    ['a redirect', new Response(null, { status: 302 })],
    ['invalid JSON', new Response('invalid')],
    ['an absent issuer', Response.json({})],
    ['a nonmatching issuer', Response.json({ issuer: ISSUER + '/' })],
    ['a malformed capability', Response.json({ issuer: ISSUER, authorization_response_iss_parameter_supported: 'true' })],
  ])('does not start sign-in when discovery returns %s', async (_label, metadata) => {
    provider.metadata = metadata
    const response = await call('/auth/login')
    expect(response.status).toBe(503)
    expect(response.headers.get('Location')).toBeNull()
    expect(cookiesFrom(response)['__Host-labelmerge_signin']).toBeUndefined()
  })

  it.each(['', '&iss=', '&iss=' + encodeURIComponent(ISSUER + '/'), '&iss=' + encodeURIComponent(ISSUER) + '&iss=' + encodeURIComponent(ISSUER)])(
    'requires one exact callback issuer when advertised at sign-in start (%s)', async (suffix) => {
      provider.metadata = Response.json({ issuer: ISSUER, authorization_response_iss_parameter_supported: true })
      const start = await call('/auth/login')
      const flow = cookiesFrom(start)['__Host-labelmerge_signin']
      const state = new URL(start.headers.get('Location')!).searchParams.get('state')!
      provider.metadata = new Response(null, { status: 404 })
      const response = await call(`/auth/callback?code=good&state=${state}${suffix}`, { cookie: `__Host-labelmerge_signin=${flow}` })
      expect(response.headers.get('Location')).toBe('/?signin=failed')
      expect(provider.calls).toEqual([`GET ${DISCOVERY}`])
    },
  )

  it('accepts one exact advertised callback issuer', async () => {
    provider.metadata = Response.json({ issuer: ISSUER, authorization_response_iss_parameter_supported: true })
    expect((await signIn()).cookie).toBeDefined()
  })

  it('refuses a callback without the browser\'s sign-in cookie', async () => {
    const response = await call(`/auth/callback?code=good&state=x&iss=${encodeURIComponent(ISSUER)}`)
    expect(response.headers.get('Location')).toBe('/?signin=expired')
    expect(provider.calls).toEqual([])
  })

  it('refuses a provider "view as" identity', async () => {
    provider.identity = { ...provider.identity, impersonation: { id: 'x' }, act: { sub: '1' } }
    const { response, cookie } = await signIn()
    expect(response.headers.get('Location')).toBe('/?signin=failed')
    expect(cookie).toBeUndefined()
  })

  it('only returns to same-site paths', () => {
    const target = '/lists/123?print=1&skip=2&copies=3'
    expect(safeReturnPath(signInReturnPath(new URL(APP + target + '#private')))).toBe(target)
    expect(safeReturnPath('/lists?a=1')).toBe('/lists?a=1')
    for (const bad of ['//evil.test', '/\\evil.test', 'https://evil.test', '/a\nb', null]) {
      expect(safeReturnPath(bad)).toBe('/')
    }
  })

  it('signs out only from a same-origin form', async () => {
    const cookie = await sessionFor()
    expect((await call('/auth/logout', { method: 'POST', cookie, headers: { Origin: 'https://evil.test' } })).status).toBe(403)
    const response = await call('/auth/logout', { method: 'POST', cookie })
    expect(cookiesFrom(response)['__Host-labelmerge_session']).toBe('')
    expect(cookiesFrom(response)['__Host-labelmerge_status']).toBe('')
  })

  it('finishes the same-origin POST before a fresh provider GET with no account or return data', async () => {
    const clientId = 'label & "<app>"'
    env = { ...env, OAUTH_CLIENT_ID: clientId }
    const response = await call('/auth/logout?return=https://other.example.test/&client_id=other', {
      method: 'POST', cookie: await sessionFor(), body: 'post_logout_redirect_uri=https://other.example.test/',
    })
    expect(response.status).toBe(200)
    expect(response.headers.has('Location')).toBe(false)
    expect(response.headers.get('Content-Type')).toContain('text/html')
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'")
    expect(cookiesFrom(response)).toEqual({
      '__Host-labelmerge_session': '', '__Host-labelmerge_status': '', '__Host-labelmerge_signin': '',
    })
    for (const cookie of response.headers.getSetCookie()) expect(cookie).toContain('Max-Age=0')
    const html = await response.text()
    const target = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(html)?.[1]
    expect(target).toBeTruthy()
    expect(html).toContain(`href="${target}" rel="noreferrer"`)
    expect(html).not.toMatch(/other\.example|secret-1|jane@|<app>|<script|<form/)
    const url = new URL(target!.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code))))
    expect(url.origin + url.pathname).toBe(ISSUER + '/oauth/end-session')
    expect([...url.searchParams]).toEqual([['client_id', clientId], ['post_logout_redirect_uri', APP + '/']])
    expect(url.hash).toBe('')
    expect(provider.calls).toEqual([])
  })

  it('never signs out on GET or on untrusted or missing origin evidence', async () => {
    const attempts: RequestInit[] = [
      {}, { method: 'POST' }, { method: 'POST', headers: { Origin: 'null' } },
      { method: 'POST', headers: { Origin: 'https://other.example.test', 'Sec-Fetch-Site': 'same-origin' } },
    ]
    for (const init of attempts) {
      const response = await worker.fetch(new Request(APP + '/auth/logout', init) as never, env, executionContext())
      expect([403, 404]).toContain(response.status)
      expect(response.headers.getSetCookie()).toHaveLength(0)
      expect(await response.text()).not.toContain('end-session')
    }
  })

  it.each([
    { OAUTH_CLIENT_SECRET: '' }, { OAUTH_ISSUER: 'https://identity.example.test/override' },
    { OAUTH_ISSUER: 'http://identity.example.test' }, { APP_URL: 'broken' },
    { APP_URL: 'http://labels.example.test' },
  ])('still clears local cookies without safe provider settings: %o', async (settings) => {
    env = { ...env, ...settings }
    const response = await call('/auth/logout', { method: 'POST', cookie: await sessionFor() })
    expect(response.status).toBe(303)
    expect(response.headers.get('Location')).toBe('/')
    expect(cookiesFrom(response)).toEqual({
      '__Host-labelmerge_session': '', '__Host-labelmerge_status': '', '__Host-labelmerge_signin': '',
    })
    expect(provider.calls).toEqual([])
  })

  it('offers no sign-in when it is not configured', async () => {
    env = { ...makeEnv(), OAUTH_CLIENT_SECRET: undefined } as Env
    expect(await (await call('/api/me')).json()).toEqual({ signInAvailable: false, user: null })
    expect((await call('/auth/login')).status).toBe(503)
  })
})

describe('provider status', () => {
  it('trusts a recent answer without asking again', async () => {
    await call('/api/me', { cookie: await sessionFor() })
    expect(provider.calls).toEqual([])
  })

  it('only accepts the signed status timestamp for the same session during its freshness window', async () => {
    const cookie = await sessionFor({ chk: 0 })
    const response = await call('/api/me', { cookie })
    const status = cookiesFrom(response)['__Host-labelmerge_status']
    expect(status).toBeTruthy()
    const proof = '; __Host-labelmerge_status=' + status
    provider.status = 'down'
    const other = await sessionFor({ chk: 0, cv: 2 })
    expect((await call('/api/me', { cookie: other + proof })).status).toBe(503)
    expect((await call('/api/me', { cookie: cookie + proof + 'x' })).status).toBe(503)
    expect((await call('/api/me', { cookie: cookie + proof })).status).toBe(200)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + STATUS_FRESHNESS_SECONDS * 1000)
    try {
      expect((await call('/api/me', { cookie: cookie + proof })).status).toBe(503)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('asks again once the answer is stale and refreshes only the status cookie', async () => {
    const response = await call('/api/me', { cookie: await sessionFor({ chk: Math.floor(Date.now() / 1000) - STATUS_FRESHNESS_SECONDS }) })
    expect(provider.calls).toEqual(['POST /api/reconciliation/identity-status'])
    expect(cookiesFrom(response)['__Host-labelmerge_session']).toBeUndefined()
    expect(cookiesFrom(response)['__Host-labelmerge_status']).toBeTruthy()
  })

  it.each([
    ['inactive', { contract_version: 1, active: false, recovery_epoch: 1 }],
    ['reset (new credential generation)', { contract_version: 1, active: true, subject: '42', credential_version: 4, recovery_epoch: 1 }],
    ['restored from backup (higher recovery epoch)', { contract_version: 1, active: true, subject: '42', credential_version: 3, recovery_epoch: 2 }],
  ])('ends the session when the identity is %s', async (_name, status) => {
    provider.status = status
    const response = await call('/api/me', { cookie: await sessionFor({ chk: 0 }) })
    expect((await response.json() as { user: unknown }).user).toBeNull()
    expect(cookiesFrom(response)['__Host-labelmerge_session']).toBe('')
  })

  it('does not stretch an old answer through a provider outage', async () => {
    provider.status = 'down'
    expect((await call('/api/lists', { cookie: await sessionFor({ chk: 0 }) })).status).toBe(503)
  })

  it('checks before every write, however recent the last answer', async () => {
    provider.status = { contract_version: 1, active: false, recovery_epoch: 1 }
    const response = await call('/api/lists', { method: 'POST', cookie: await sessionFor(), body: JSON.stringify({ name: 'x', entries: [] }) })
    expect(response.status).toBe(401)
    expect(provider.calls).toEqual(['POST /api/reconciliation/identity-status'])
  })

  it('refuses one person\'s excess changes before asking the provider, and leaves reads and others alone', async () => {
    const keys: string[] = []
    env.SUBJECT_LIMIT = { limit: async ({ key }: { key: string }) => {
      keys.push(key)
      return { success: key !== 'labelmerge:42' }
    } } as unknown as RateLimit
    const write = (cookie: string) => call('/api/lists', { method: 'POST', cookie, body: JSON.stringify({ name: 'x' }) })
    const cookie = await sessionFor()
    const refused = await write(cookie)
    expect(refused.status).toBe(429)
    expect(refused.headers.get('Retry-After')).toBe('60')
    expect(await refused.json()).toEqual({ error: 'rate_limited', message: 'Too many requests. Try again in a minute.' })
    expect((await call('/oauth/authorize', { cookie })).status).toBe(429)
    expect(provider.calls).toEqual([])
    expect((await call('/api/lists', { cookie })).status).toBe(200)
    // A read costs a status check too once its last answer is stale.
    expect((await call('/api/me', { cookie: await sessionFor({ chk: 0 }) })).status).toBe(429)
    expect(provider.calls).toEqual([])

    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    expect((await write(await sessionFor({ sub: '7', cv: 1 }))).status).toBe(201)
    // Only a verified cookie names a subject to count.
    keys.length = 0
    expect((await write('__Host-labelmerge_session=forged')).status).toBe(401)
    expect(keys).toEqual([])
  })

  it('ignores a session cookie signed with another key or for another purpose', async () => {
    const now = Math.floor(Date.now() / 1000)
    const forged = await seal('another-secret-that-is-also-long-enough-000000', 'session.v1', { sub: '42', name: '', email: '', ev: true, cv: 3, re: 1, iat: now, exp: now + 60, chk: now })
    const reused = await seal(SECRET, 'signin.v1', { sub: '42', name: '', email: '', ev: true, cv: 3, re: 1, iat: now, exp: now + 60, chk: now })
    for (const value of [forged, reused]) {
      expect((await call('/api/lists', { cookie: `__Host-labelmerge_session=${value}` })).status).toBe(401)
    }
  })
})

interface ListBody {
  list: { id: string, name: string, role: string, version: number, settings: Record<string, unknown>, entries: { id: string, lines: string[], include: boolean, rev: number, updatedBy: string }[], people: Record<string, string> }
}

async function createList(cookie: string, body: Record<string, unknown> = {}): Promise<ListBody['list']> {
  const response = await call('/api/lists', { method: 'POST', cookie, body: JSON.stringify({ name: 'Holiday cards', entries: [{ lines: ['Jane', '1 Main'] }, { lines: ['John', '2 Oak'], include: false }], ...body }) })
  expect(response.status).toBe(201)

  return (await response.json() as ListBody).list
}

async function share(listId: string, subject: string, role: 'viewer' | 'editor'): Promise<void> {
  // Sharing has its own API; here the membership row is enough to exercise roles.
  await env.DB.prepare('INSERT INTO list_members (id, list_id, email, subject, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), listId, `${subject}@example.test`, subject, role, '42', 'now').run()
}

function patchList(cookie: string, id: string, ops: unknown[]): Promise<Response> {
  return call(`/api/lists/${id}`, { method: 'PATCH', cookie, body: JSON.stringify({ ops }) })
}

describe('provider settings', () => {
  it('accepts a plain-HTTP provider only on loopback, and only while the app runs on loopback', () => {
    const local = { ...env, APP_URL: 'http://localhost:5173', OAUTH_ISSUER: 'http://127.0.0.1:8788' }
    expect(providerConfig(local)?.issuer).toBe('http://127.0.0.1:8788')
    expect(providerConfig({ ...local, APP_URL: 'https://labels.example.test' })).toBeNull()
    expect(providerConfig({ ...local, OAUTH_ISSUER: 'http://identity.example.test' })).toBeNull()
    expect(providerConfig({ ...local, OAUTH_ISSUER: 'http://127.0.0.1:8788/path' })).toBeNull()
  })
})

describe('saved lists', () => {
  it('creates a list with entry ids, revisions and the stored layout only', async () => {
    const cookie = await sessionFor()
    const list = await createList(cookie, { name: '  Holiday   cards ', settings: { sheet: '5160', fontSize: 99, copies: 4, skip: 2 } })
    expect(list).toMatchObject({ name: 'Holiday cards', role: 'owner', version: 1, settings: { sheet: '5160', fontSize: 14, verticalAlign: 'top', boldFirstLine: false } })
    expect(list.settings).not.toHaveProperty('copies')
    expect(list.entries.map((entry) => [entry.lines, entry.include, entry.rev])).toEqual([[['Jane', '1 Main'], true, 1], [['John', '2 Oak'], false, 1]])
    expect(list.entries[0]!.id).toMatch(/^[A-Za-z0-9_-]{16}$/)
    const log = await env.DB.prepare('SELECT version, snapshot IS NOT NULL AS has_snapshot FROM list_changes WHERE list_id = ?').bind(list.id).all()
    expect(log.results).toEqual([{ version: 1, has_snapshot: 1 }])
  })

  it('applies edits, renames and layout changes as one new version with a change-log row', async () => {
    const cookie = await sessionFor()
    const list = await createList(cookie)
    const [jane] = list.entries
    const response = await patchList(cookie, list.id, [
      { op: 'update', id: jane!.id, rev: 1, lines: ['Jane Doe', '1 Main St'] },
      { op: 'add', id: 'new-entry-0001', after: null, lines: ['Ann'] },
      { op: 'rename', name: 'Cards 2026' },
      { op: 'settings', settings: { sheet: '5163', boldFirstLine: true } },
    ])
    expect(response.status).toBe(200)
    const { list: updated } = await response.json() as ListBody
    expect(updated).toMatchObject({ name: 'Cards 2026', version: 2, settings: { sheet: '5163', boldFirstLine: true } })
    expect(updated.entries.map((entry) => entry.lines[0])).toEqual(['Ann', 'Jane Doe', 'John'])
    expect(updated.people).toEqual({})
    const log = await env.DB.prepare('SELECT version, ops FROM list_changes WHERE list_id = ? ORDER BY version').bind(list.id).all<{ version: number, ops: string }>()
    expect(log.results.map((row) => row.version)).toEqual([1, 2])
    expect(JSON.parse(log.results[1]!.ops)).toHaveLength(4)
  })

  it('merges edits to different entries but refuses a stale edit to the same one', async () => {
    const cookie = await sessionFor()
    const list = await createList(cookie)
    const [jane, john] = list.entries
    // Two editors who both loaded version 1.
    expect((await patchList(cookie, list.id, [{ op: 'update', id: jane!.id, rev: 1, lines: ['Jane A'] }])).status).toBe(200)
    expect((await patchList(cookie, list.id, [{ op: 'update', id: john!.id, rev: 1, include: true }])).status).toBe(200)
    const stale = await patchList(cookie, list.id, [{ op: 'update', id: jane!.id, rev: 1, lines: ['Jane B'] }])
    expect(stale.status).toBe(409)
    const body = await stale.json() as ListBody & { error: string, entryId: string }
    expect(body).toMatchObject({ error: 'conflict', entryId: jane!.id })
    expect(body.list.entries[0]).toMatchObject({ lines: ['Jane A'], rev: 2 })
    expect(body.list.version).toBe(3)
  })

  it('re-applies an edit when another write lands between its read and its write, logging each version once', async () => {
    const cookie = await sessionFor()
    const list = await createList(cookie)
    const [jane, john] = list.entries
    const db = env.DB
    let raced = false
    env = { ...env, DB: Object.assign(Object.create(db), {
      batch: async (statements: D1PreparedStatement[]) => {
        if (!raced) {
          raced = true
          // Someone else's edit to a different entry commits first.
          await patchList(cookie, list.id, [{ op: 'update', id: john!.id, rev: 1, include: true }])
        }
        return db.batch(statements)
      },
    }) }
    const response = await patchList(cookie, list.id, [{ op: 'update', id: jane!.id, rev: 1, lines: ['Jane Raced'] }])
    expect(response.status).toBe(200)
    const { list: updated } = await response.json() as ListBody
    expect(updated.version).toBe(3)
    expect(updated.entries.map((entry) => [entry.lines[0], entry.include])).toEqual([['Jane Raced', true], ['John', true]])
    const log = await db.prepare('SELECT version FROM list_changes WHERE list_id = ? ORDER BY version').bind(list.id).all<{ version: number }>()
    expect(log.results.map((row) => row.version)).toEqual([1, 2, 3])
  })

  it('keeps a full copy of the entries every 20 versions', async () => {
    const cookie = await sessionFor()
    const list = await createList(cookie)
    for (let i = 0; i < 19; i += 1) {
      expect((await patchList(cookie, list.id, [{ op: 'rename', name: `Name ${i}` }])).status).toBe(200)
    }
    const log = await env.DB.prepare('SELECT version FROM list_changes WHERE list_id = ? AND snapshot IS NOT NULL ORDER BY version').bind(list.id).all<{ version: number }>()
    expect(log.results.map((row) => row.version)).toEqual([1, 20])
  })

  it('prunes changes older than 90 days, keeping every version since then rebuildable and edits merging', async () => {
    const cookie = await sessionFor()
    const list = await createList(cookie)
    const quiet = await createList(cookie)
    const [jane, john] = list.entries
    for (let rev = 1; rev <= 44; rev += 1) {
      expect((await patchList(cookie, list.id, [{ op: 'update', id: jane!.id, rev, lines: [`Jane ${rev}`] }])).status).toBe(200)
    }
    const age = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
    await env.DB.prepare('UPDATE list_changes SET at = ? WHERE list_id = ? AND version <= 30').bind(age(91), list.id).run()
    await env.DB.prepare('UPDATE list_changes SET at = ? WHERE list_id = ? AND version > 30').bind(age(89), list.id).run()
    await env.DB.prepare('UPDATE list_changes SET at = ? WHERE list_id = ?').bind(age(400), quiet.id).run()
    const versions = async (id: string) => (await env.DB.prepare('SELECT version FROM list_changes WHERE list_id = ? ORDER BY version').bind(id).all<{ version: number }>()).results.map((row) => row.version)
    const before = await (await call(`/api/lists/${list.id}`, { cookie })).json() as ListBody

    // One run is bounded; the cron does the rest even when the provider is down.
    expect(await pruneChanges(env.DB, 5)).toBe(5)
    provider.status = 'down'
    vi.mocked(fetch).mockRejectedValueOnce(new Error('unreachable'))
    const work: Promise<unknown>[] = []
    await worker.scheduled({} as ScheduledController, env, { ...executionContext(), waitUntil: (promise: Promise<unknown>) => void work.push(promise) } as ExecutionContext)
    expect((await Promise.allSettled(work)).map((item) => item.status)).toEqual(['rejected', 'fulfilled'])
    expect(await versions(list.id)).toEqual(Array.from({ length: 26 }, (_, index) => 20 + index))
    expect(await versions(quiet.id)).toEqual([1])
    expect(await pruneChanges(env.DB)).toBe(0)

    // The oldest copy left plus the changes after it still make the current list.
    provider.status = { contract_version: 1, active: true, subject: '42', credential_version: 3, recovery_epoch: 1 }
    const { results: log } = await env.DB.prepare('SELECT ops, snapshot FROM list_changes WHERE list_id = ? ORDER BY version').bind(list.id).all<{ ops: string, snapshot: string | null }>()
    const start = { name: '', settings: normalizeListSettings({}), entries: JSON.parse(log[0]!.snapshot!) as Entry[] }
    const rebuilt = applyOps(start, log.slice(1).flatMap((row) => JSON.parse(row.ops) as Op[]), '42', 'now')
    expect(rebuilt.ok && rebuilt.document.entries.map((entry) => [entry.id, entry.lines, entry.rev])).toEqual(before.list.entries.map((entry) => [entry.id, entry.lines, entry.rev]))

    // Someone who loaded version 1, long before the window, still gets the current list or a clean merge.
    const stale = await patchList(cookie, list.id, [{ op: 'update', id: jane!.id, rev: 1, lines: ['Old tab'] }])
    expect(stale.status).toBe(409)
    expect((await stale.json() as ListBody).list).toEqual(before.list)
    const merged = await patchList(cookie, list.id, [{ op: 'update', id: john!.id, rev: 1, include: true }])
    expect((await merged.json() as ListBody).list.entries.map((entry) => [entry.lines[0], entry.include])).toEqual([['Jane 44', true], ['John', true]])
  })

  it('copies a list for anyone who can see it, owned by the copier', async () => {
    const list = await createList(await sessionFor())
    await share(list.id, '7', 'viewer')
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const viewer = await sessionFor({ sub: '7', cv: 1 })
    const response = await call(`/api/lists/${list.id}/copy`, { method: 'POST', cookie: viewer, body: '{}' })
    expect(response.status).toBe(201)
    const { list: copied } = await response.json() as ListBody
    expect(copied).toMatchObject({ name: 'Holiday cards (copy)', role: 'owner', version: 1 })
    expect(copied.entries.map((entry) => [entry.lines[0], entry.include, entry.updatedBy])).toEqual([['Jane', true, '7'], ['John', false, '7']])
  })

  it('lets viewers read, editors edit, and only the owner delete', async () => {
    const owner = await sessionFor()
    const list = await createList(owner)
    await share(list.id, '7', 'viewer')
    await share(list.id, '8', 'editor')
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const viewer = await sessionFor({ sub: '7', cv: 1 })
    expect(await (await call(`/api/lists/${list.id}`, { cookie: viewer })).json()).toMatchObject({ list: { role: 'viewer' } })
    expect((await patchList(viewer, list.id, [{ op: 'rename', name: 'Mine' }])).status).toBe(403)
    expect((await call(`/api/lists/${list.id}`, { method: 'DELETE', cookie: viewer })).status).toBe(403)

    provider.status = { contract_version: 1, active: true, subject: '8', credential_version: 1, recovery_epoch: 1 }
    const editor = await sessionFor({ sub: '8', cv: 1 })
    expect((await patchList(editor, list.id, [{ op: 'rename', name: 'Edited' }])).status).toBe(200)
    expect((await call(`/api/lists/${list.id}`, { method: 'DELETE', cookie: editor })).status).toBe(403)
    const shared = await (await call('/api/lists', { cookie: editor })).json() as { lists: { id: string, role: string, memberCount: number }[] }
    expect(shared.lists).toEqual([expect.objectContaining({ id: list.id, role: 'editor', memberCount: 2 })])

    provider.status = { contract_version: 1, active: true, subject: '42', credential_version: 3, recovery_epoch: 1 }
    expect((await call(`/api/lists/${list.id}`, { method: 'DELETE', cookie: owner })).status).toBe(204)
    const left = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM list_members) AS members, (SELECT COUNT(*) FROM list_changes) AS changes').first()
    expect(left).toEqual({ members: 0, changes: 0 })
  })

  it('hides lists from everyone else, as if they did not exist', async () => {
    const list = await createList(await sessionFor())
    provider.status = { contract_version: 1, active: true, subject: '9', credential_version: 1, recovery_epoch: 1 }
    const stranger = await sessionFor({ sub: '9', cv: 1 })
    for (const response of [
      await call(`/api/lists/${list.id}`, { cookie: stranger }),
      await patchList(stranger, list.id, [{ op: 'rename', name: 'x' }]),
      await call(`/api/lists/${list.id}/copy`, { method: 'POST', cookie: stranger, body: '{}' }),
      await call(`/api/lists/${list.id}`, { method: 'DELETE', cookie: stranger }),
    ]) {
      expect(response.status).toBe(404)
    }
    expect(await (await call('/api/lists', { cookie: stranger })).json()).toEqual({ lists: [] })
  })

  it('refuses unauthenticated, cross-site and malformed requests', async () => {
    const cookie = await sessionFor()
    expect((await call('/api/lists')).status).toBe(401)
    expect((await call('/api/lists', { method: 'POST', cookie, headers: { Origin: 'https://evil.test' }, body: JSON.stringify({ name: 'x' }) })).status).toBe(403)
    expect((await call('/api/lists', { method: 'POST', cookie, body: JSON.stringify({ name: ' ' }) })).status).toBe(422)
    expect((await call('/api/lists', { method: 'POST', cookie, body: JSON.stringify({ name: 'x', entries: [{ lines: Array(13).fill('x') }] }) })).status).toBe(422)
    expect((await call('/api/lists', { method: 'POST', cookie, body: JSON.stringify({ name: 'x', entries: Array(1001).fill({ lines: ['x'] }) }) })).status).toBe(422)
    expect((await call('/api/lists', { method: 'POST', cookie, body: '{' })).status).toBe(422)
    const list = await createList(cookie)
    expect((await patchList(cookie, list.id, [{ op: 'nope' }])).status).toBe(422)
  })

  it('stops reading a body without a declared length once it is past the cap', async () => {
    const send = (chunks: Uint8Array[]) => {
      let read = 0
      let cancelled = false
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          const chunk = chunks[read]
          read += 1
          if (chunk) controller.enqueue(chunk)
          else controller.close()
        },
        cancel() {
          cancelled = true
        },
      }, { highWaterMark: 0 })
      const request = new Request(`${APP}/api/lists`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, duplex: 'half' } as RequestInit)
      return { result: readJson(request), state: () => ({ read, cancelled }) }
    }
    const large = send(Array.from({ length: 100 }, () => new Uint8Array(MAX_BODY_BYTES / 2)))
    await expect(large.result).rejects.toMatchObject({ status: 413, code: 'too_large' })
    expect(large.state()).toEqual({ read: 3, cancelled: true })
    // A character split between two chunks survives.
    const bytes = new TextEncoder().encode('{"name":"é"}')
    expect(await send([bytes.slice(0, 10), bytes.slice(10)]).result).toEqual({ name: 'é' })
  })

  it('caps how many lists one person owns', async () => {
    const cookie = await sessionFor()
    const db = env.DB as unknown as { raw: { prepare: (sql: string) => { run: (...v: unknown[]) => unknown } } }
    const insert = db.raw.prepare("INSERT INTO lists (id, owner_subject, name, settings, entries, entry_count, version, write_token, created_at, updated_at, updated_by) VALUES (?, '42', 'x', '{}', '[]', 0, 1, 't', 'now', 'now', '42')")
    for (let i = 0; i < 200; i += 1) {
      insert.run(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    }
    const response = await call('/api/lists', { method: 'POST', cookie, body: JSON.stringify({ name: 'one too many' }) })
    expect(response.status).toBe(409)
  })

  it('serves static assets for everything else', async () => {
    expect(await (await call('/')).text()).toBe('asset')
  })
})

describe('sharing', () => {
  const as = async (sub: string, extra: Partial<Session> = {}) => {
    provider.status = { contract_version: 1, active: true, subject: sub, credential_version: 1, recovery_epoch: 1 }
    return sessionFor({ sub, cv: 1, name: `Person ${sub}`, email: `p${sub}@example.test`, ...extra })
  }
  const owner = async () => {
    provider.status = { contract_version: 1, active: true, subject: '42', credential_version: 3, recovery_epoch: 1 }
    return sessionFor()
  }
  const addMember = (cookie: string, id: string, body: unknown) => call(`/api/lists/${id}/members`, { method: 'POST', cookie, body: JSON.stringify(body) })
  type Members = { members: { id: string, email: string, role: string, name: string | null, pending: boolean }[] }

  it('shares by address; the list appears once someone signs in with that verified address', async () => {
    const list = await createList(await owner())
    const added = await addMember(await owner(), list.id, { email: ' P7@Example.TEST ', role: 'editor' })
    expect(added.status).toBe(201)
    expect(await added.json()).toEqual({ members: [expect.objectContaining({ email: 'p7@example.test', role: 'editor', name: null, pending: true })] })

    // Someone else, and the same address unverified, get nothing.
    expect(await (await call('/api/lists', { cookie: await as('8') })).json()).toEqual({ lists: [] })
    expect(await (await call('/api/lists', { cookie: await as('7', { ev: false }) })).json()).toEqual({ lists: [] })
    expect((await call(`/api/lists/${list.id}`, { cookie: await as('7', { ev: false }) })).status).toBe(404)

    const member = await as('7')
    const index = await (await call('/api/lists', { cookie: member })).json() as { lists: { id: string, role: string, ownerName: string | null }[] }
    expect(index.lists).toEqual([expect.objectContaining({ id: list.id, role: 'editor' })])
    expect((await patchList(member, list.id, [{ op: 'rename', name: 'By member' }])).status).toBe(200)
    const shown = await (await call(`/api/lists/${list.id}`, { cookie: member })).json() as { list: Record<string, unknown> }
    expect(shown.list).not.toHaveProperty('members')
    expect(shown.list.membershipId).toEqual(expect.any(String))

    await env.DB.prepare("INSERT INTO people (subject, name, email, email_verified, last_seen_at) VALUES ('7', 'Sam', 'p7@example.test', 1, 'now')").run()
    const seen = await (await call(`/api/lists/${list.id}`, { cookie: await owner() })).json() as { list: Members }
    expect(seen.list.members).toEqual([expect.objectContaining({ email: 'p7@example.test', name: 'Sam', pending: false })])
  })

  it('claims a share when the link is opened before the lists page', async () => {
    const list = await createList(await owner())
    await addMember(await owner(), list.id, { email: 'p7@example.test' })
    const opened = await call(`/api/lists/${list.id}`, { cookie: await as('7') })
    expect(opened.status).toBe(200)
    expect(await opened.json()).toMatchObject({ list: { role: 'viewer' } })
  })

  it('asks the provider again before claiming for an earlier sign-in, and only when a share waits', async () => {
    const list = await createList(await owner())
    await addMember(await owner(), list.id, { email: 'p7@example.test' })
    const member = await as('7')
    const checks = () => provider.calls.filter((made) => made.endsWith('/identity-status')).length
    const waiting = async () => (await env.DB.prepare('SELECT subject FROM list_members').first<{ subject: string | null }>())!.subject === null
    const holdsNothing = async () => {
      const index = await call('/api/lists', { cookie: member })
      expect(index.status).toBe(200)
      expect(await index.json()).toEqual({ lists: [] })
      expect((await call(`/api/lists/${list.id}`, { cookie: member })).status).toBe(404)
      expect(await waiting()).toBe(true)
    }

    // The address went to someone else, which raised the credential generation.
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 2, recovery_epoch: 1 }
    await holdsNothing()
    provider.status = { contract_version: 1, active: false, subject: '7', credential_version: 1, recovery_epoch: 1 }
    await holdsNothing()
    provider.status = 'down'
    await holdsNothing()

    const allowed = env.SUBJECT_LIMIT
    env.SUBJECT_LIMIT = { limit: async () => ({ success: false }) } as unknown as RateLimit
    await as('7')
    const before = checks()
    await holdsNothing()
    expect(checks()).toBe(before)
    env.SUBJECT_LIMIT = allowed

    expect(await (await call('/api/lists', { cookie: member })).json()).toMatchObject({ lists: [{ id: list.id }] })
    expect(checks()).toBe(before + 1)
    await call('/api/lists', { cookie: member })
    expect(checks()).toBe(before + 1)
  })

  it('claims shares at sign-in, but never for the owner or someone already a member', async () => {
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const theirs = await createList(await as('7'))
    const mine = await createList(await owner())
    await addMember(await as('7'), theirs.id, { email: 'jane@example.test', role: 'editor' })
    await env.DB.prepare("INSERT INTO list_members (id, list_id, email, subject, role, added_by, added_at) VALUES ('m1', ?, 'jane@example.test', NULL, 'viewer', '42', 'now')").bind(mine.id).run()
    provider.status = { contract_version: 1, active: true, subject: '42', credential_version: 3, recovery_epoch: 1 }
    await signIn()
    const rows = await env.DB.prepare('SELECT list_id, subject FROM list_members ORDER BY list_id = ?').bind(theirs.id).all<{ list_id: string, subject: string | null }>()
    expect(rows.results).toEqual([{ list_id: mine.id, subject: null }, { list_id: theirs.id, subject: '42' }])
  })

  it('lets the owner change roles and remove people, and members leave', async () => {
    const list = await createList(await owner())
    await addMember(await owner(), list.id, { email: 'p7@example.test', role: 'editor' })
    const { members } = await (await addMember(await owner(), list.id, { email: 'p8@example.test' })).json() as Members
    const seven = members.find((member) => member.email === 'p7@example.test')
    const sam = members.find((member) => member.email === 'p8@example.test')
    await call('/api/lists', { cookie: await as('7') })
    await call('/api/lists', { cookie: await as('8') })

    const demoted = await call(`/api/lists/${list.id}/members/${seven!.id}`, { method: 'PATCH', cookie: await owner(), body: JSON.stringify({ role: 'viewer' }) })
    expect(demoted.status).toBe(200)
    expect((await patchList(await as('7'), list.id, [{ op: 'rename', name: 'x' }])).status).toBe(403)

    // A member cannot remove someone else, or change roles.
    expect((await call(`/api/lists/${list.id}/members/${sam!.id}`, { method: 'DELETE', cookie: await as('7') })).status).toBe(403)
    expect((await call(`/api/lists/${list.id}/members/${sam!.id}`, { method: 'PATCH', cookie: await as('7'), body: '{"role":"editor"}' })).status).toBe(403)

    const membershipId = ((await (await call(`/api/lists/${list.id}`, { cookie: await as('7') })).json()) as { list: { membershipId: string } }).list.membershipId
    expect((await call(`/api/lists/${list.id}/members/${membershipId}`, { method: 'DELETE', cookie: await as('7') })).status).toBe(204)
    expect((await call(`/api/lists/${list.id}`, { cookie: await as('7') })).status).toBe(404)

    const removed = await call(`/api/lists/${list.id}/members/${sam!.id}`, { method: 'DELETE', cookie: await owner() })
    expect(await removed.json()).toEqual({ members: [] })
    expect(await (await call('/api/lists', { cookie: await as('8') })).json()).toEqual({ lists: [] })
  })

  it('leaves sharing to the owner and refuses bad, duplicate or too many shares', async () => {
    const list = await createList(await owner())
    await addMember(await owner(), list.id, { email: 'p7@example.test', role: 'editor' })
    await call('/api/lists', { cookie: await as('7') })
    expect((await addMember(await as('7'), list.id, { email: 'x@example.test' })).status).toBe(403)
    expect((await addMember(await as('9'), list.id, { email: 'x@example.test' })).status).toBe(404)
    expect((await addMember(await owner(), list.id, { email: 'p7@example.test' })).status).toBe(409)
    expect((await addMember(await owner(), list.id, { email: 'JANE@example.test' })).status).toBe(422)
    expect((await addMember(await owner(), list.id, { email: 'not an address' })).status).toBe(422)
    expect((await addMember(await owner(), list.id, { email: 'y@example.test', role: 'admin' })).status).toBe(422)
    for (let i = 1; i < 25; i += 1) {
      expect((await addMember(await owner(), list.id, { email: `n${i}@example.test` })).status).toBe(201)
    }
    const full = await addMember(await owner(), list.id, { email: 'one-more@example.test' })
    expect(await full.json()).toMatchObject({ error: 'too_many_members' })
  })
})

describe('invitations', () => {
  const owner = async () => {
    provider.status = { contract_version: 1, active: true, subject: '42', credential_version: 3, recovery_epoch: 1 }
    return sessionFor()
  }
  const as = async (sub: string) => {
    provider.status = { contract_version: 1, active: true, subject: sub, credential_version: 1, recovery_epoch: 1 }
    return sessionFor({ sub, cv: 1, name: `Person ${sub}`, email: `p${sub}@example.test` })
  }
  const shareWith = async (listId: string, address: string, invite = true) =>
    call(`/api/lists/${listId}/members`, { method: 'POST', cookie: await owner(), body: JSON.stringify({ email: address, role: 'viewer', invite }) })
  type Change = { members: { id: string, email: string, pending: boolean, invitation: { expiresAt: string } | null }[], invitation?: Record<string, unknown> }
  const enable = () => {
    env = { ...env, INVITATION_PRIVATE_KEY: INVITATION_PRIVATE_KEY, INVITATION_KEY_ID: 'labelmerge-1' }
  }
  const rows = () => env.DB.prepare('SELECT * FROM invitations ORDER BY email').all().then((result) => result.results)

  describe('links', () => {
    type Made = { links: { id: string, label: string | null, role: string }[], created: { url: string, expiresAt: string } }
    const stored = () => env.DB.prepare('SELECT * FROM list_links').all<Record<string, unknown>>().then((result) => result.results)
    const newList = async () => {
      enable()
      const { list } = await (await call('/api/lists', { method: 'POST', cookie: await owner(), body: JSON.stringify({ name: 'Holiday cards' }) })).json() as { list: { id: string } }
      await env.DB.prepare("INSERT INTO people (subject, name, email, email_verified, last_seen_at) VALUES ('42', 'Jane Doe', 'jane@example.test', 1, 'now') ON CONFLICT DO NOTHING").run()
      return list.id
    }
    const make = async (listId: string, body: Record<string, unknown> = {}) => call(`/api/lists/${listId}/links`, { method: 'POST', cookie: await owner(), body: JSON.stringify(body) })
    const made = async (listId: string, body: Record<string, unknown> = {}) => {
      const result = await (await make(listId, body)).json() as Made
      return { ...result, path: new URL(result.created.url).pathname }
    }
    const joinAs = async (sub: string, path: string) => call(`/api${path}`, { method: 'POST', cookie: await as(sub), body: '{}' })
    const listsOf = async (sub: string) => (await (await call('/api/lists', { cookie: await as(sub) })).json() as { lists: { id: string, role: string }[] }).lists.map(({ id, role }) => [id, role])

    it('gives the owner a link once, keeps only its hash, and tells whoever opens it who sent it', async () => {
      const id = await newList()
      const { links, created, path } = await made(id, { label: ' Kath ', role: 'editor' })
      expect(created).toEqual({ url: `${APP}/join/ABCD-EFGH-JKM2`, expiresAt: '2099-01-08T00:00:00Z' })
      expect(links).toEqual([{ id: expect.any(String), label: 'Kath', role: 'editor', expiresAt: '2099-01-08T00:00:00Z' }])
      expect(JSON.stringify(await stored())).not.toMatch(/JKM2/)
      const shown = await (await call(`/api/lists/${id}`, { cookie: await owner() })).json() as { list: Record<string, unknown> }
      expect(shown.list.links).toEqual(links)

      const looked = await call(`/api${path}`)
      expect(looked.status).toBe(200)
      expect(await looked.json()).toEqual({ list: 'Holiday cards', inviter: 'Jane Doe', signUpUrl: `${ISSUER}/codes?code=ABCD-EFGH-JKM2` })
      expect((await call('/api/join/ABCD-EFGH-JKM9')).status).toBe(404)
      expect((await call(`/api${path}`, { method: 'POST', body: '{}' })).status).toBe(401)
    })

    it('lets one person who signs in here join, and nobody after them', async () => {
      const id = await newList()
      const { path } = await made(id, { role: 'editor' })
      expect(await (await joinAs('7', path)).json()).toEqual({ listId: id })
      expect(await listsOf('7')).toEqual([[id, 'editor']])
      expect(provider.invitations.links.get(1)!.status).toBe('revoked')
      expect((await joinAs('8', path)).status).toBe(404)
      expect(await listsOf('8')).toEqual([])
      expect(await stored()).toEqual([])
    })

    it('lets only one of two people joining at the same moment have the list', async () => {
      const id = await newList()
      const { path } = await made(id)
      const seventh = await as('7')
      let second: Response | undefined
      provider.invitations.duringRevoke = async () => {
        provider.invitations.duringRevoke = null
        second = await joinAs('8', path)
      }
      expect((await call(`/api${path}`, { method: 'POST', cookie: seventh, body: '{}' })).status).toBe(200)
      expect(second?.status).toBe(404)
      expect(await listsOf('7')).toHaveLength(1)
      expect(await listsOf('8')).toEqual([])
    })

    it('is not used up by its owner or someone who already has the list', async () => {
      const id = await newList()
      const { path } = await made(id)
      expect(await (await call(`/api${path}`, { method: 'POST', cookie: await owner(), body: '{}' })).json()).toEqual({ listId: id })
      expect(provider.invitations.links.get(1)!.status).toBe('active')
      expect((await joinAs('7', path)).status).toBe(200)
      const second = await made(id)
      expect((await joinAs('7', second.path)).status).toBe(200)
      expect(provider.invitations.links.get(2)!.status).toBe('active')
    })

    it('gives someone new the list at their first sign-in, unless the owner cancelled meanwhile', async () => {
      const id = await newList()
      const { path } = await made(id)
      const other = await made(id)
      Object.assign(provider.invitations.links.get(1)!, { status: 'used', usedBy: '9' })
      Object.assign(provider.invitations.links.get(2)!, { status: 'used', usedBy: '10' })
      expect((await joinAs('8', path)).status).toBe(404)
      const cancelled = await call(`/api/lists/${id}/links/${other.links.at(-1)!.id}`, { method: 'DELETE', cookie: await owner() })
      expect((await cancelled.json() as Made).links).toHaveLength(1)

      for (const [sub, expected] of [['9', [[id, 'viewer']]], ['10', []]] as const) {
        provider.identity = { ...provider.identity, sub, name: 'New', email: `p${sub}@example.test`, credential_version: 1 }
        expect((await signIn()).cookie).toBeDefined()
        expect(await listsOf(sub)).toEqual(expected)
      }
    })

    it('opens the list when someone signs in from the page of a link they used', async () => {
      const id = await newList()
      const { path } = await made(id)
      Object.assign(provider.invitations.links.get(1)!, { status: 'used', usedBy: '9' })
      provider.identity = { ...provider.identity, sub: '9', name: 'New', email: 'p9@example.test', credential_version: 1 }
      expect((await signIn(path)).response.headers.get('Location')).toBe(`/lists/${id}`)

      const other = await made(id)
      provider.identity = { ...provider.identity, sub: '10', email: 'p10@example.test' }
      expect((await signIn(other.path)).response.headers.get('Location')).toBe(other.path)
    })

    it('signs someone in when the provider cannot say which links they used, and gives the list next time', async () => {
      const id = await newList()
      await made(id)
      Object.assign(provider.invitations.links.get(1)!, { status: 'used', usedBy: '9' })
      provider.identity = { ...provider.identity, sub: '9', name: 'New', email: 'p9@example.test', credential_version: 1 }
      const working = fetch
      vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => input.includes('code-redemptions') ? new Response('', { status: 503 }) : working(input, init)))
      expect((await signIn()).cookie).toBeDefined()
      expect(await listsOf('9')).toEqual([])
      vi.stubGlobal('fetch', working)
      await signIn()
      expect(await listsOf('9')).toEqual([[id, 'viewer']])
    })

    it('stays usable when the provider cannot be reached while someone joins', async () => {
      const id = await newList()
      const { path } = await made(id)
      provider.invitations.refuse = { status: 500, error: 'boom' }
      expect((await joinAs('7', path)).status).toBe(502)
      provider.invitations.refuse = null
      expect((await joinAs('8', path)).status).toBe(200)
      expect(await listsOf('7')).toEqual([])
    })

    it('stops a cancelled link at once, and revokes it at the provider later if it must', async () => {
      const id = await newList()
      const { path, links } = await made(id)
      provider.invitations.refuse = { status: 500, error: 'boom' }
      const cancelled = await call(`/api/lists/${id}/links/${links[0]!.id}`, { method: 'DELETE', cookie: await owner() })
      expect(await cancelled.json()).toEqual({ links: [] })
      expect((await call(`/api${path}`)).status).toBe(404)
      expect((await joinAs('7', path)).status).toBe(404)
      expect(provider.invitations.links.get(1)!.status).toBe('active')
      provider.invitations.refuse = null
      await reconcileTombstones(env)
      expect(provider.invitations.links.get(1)!.status).toBe('revoked')
      expect(await stored()).toEqual([])
    })

    it('refuses to cancel while someone is joining, and takes over from a request that died', async () => {
      const id = await newList()
      const { links } = await made(id)
      const cancel = async () => call(`/api/lists/${id}/links/${links[0]!.id}`, { method: 'DELETE', cookie: await owner() })
      await env.DB.prepare('UPDATE list_links SET held_by = ?, held_at = ?').bind('7', new Date().toISOString()).run()
      expect((await cancel()).status).toBe(409)
      await env.DB.prepare('UPDATE list_links SET held_at = ?').bind(new Date(Date.now() - 180_000).toISOString()).run()
      expect((await cancel()).status).toBe(200)
      expect(await stored()).toEqual([])
    })

    it('ends with its list, and with the person who made it', async () => {
      const id = await newList()
      const { path } = await made(id)
      expect((await call(`/api/lists/${id}`, { method: 'DELETE', cookie: await owner() })).status).toBe(204)
      expect(provider.invitations.links.get(1)!.status).toBe('revoked')
      expect((await call(`/api${path}`)).status).toBe(404)

      await made(await newList())
      provider.tombstones = [{ id: 't1', subject: '42' }]
      await reconcileTombstones(env)
      expect(await stored()).toEqual([])
    })

    it('is for owners the provider lets invite, and people whose address is confirmed', async () => {
      const id = await newList()
      const { path } = await made(id)
      await joinAs('7', path)
      expect((await call(`/api/lists/${id}/links`, { method: 'POST', cookie: await as('7'), body: '{}' })).status).toBe(403)
      expect((await call(`/api/lists/${id}/links`, { method: 'POST', cookie: await as('8'), body: '{}' })).status).toBe(404)
      expect((await (await call(`/api/lists/${id}`, { cookie: await as('7') })).json() as { list: object }).list).not.toHaveProperty('links')

      const second = await made(id)
      await as('8')
      const unverified = await sessionFor({ sub: '8', cv: 1, email: 'p8@example.test', ev: false })
      expect(await (await call(`/api${second.path}`, { method: 'POST', cookie: unverified, body: '{}' })).json()).toMatchObject({ error: 'email_unverified' })
      expect(provider.invitations.links.get(2)!.status).toBe('active')

      provider.invitations.refuse = { status: 403, error: 'invite_allowance_spent' }
      expect(await (await make(id)).json()).toMatchObject({ error: 'invite_allowance_spent' })
      provider.invitations.refuse = null
      provider.invitations.authority = { in_force: false, allowed: true, error: null, allowance: null }
      expect(await (await make(id)).json()).toMatchObject({ error: 'invitations_not_enabled' })
    })

    it('counts links towards how many people a list can have, and revokes one whose list just went', async () => {
      const id = await newList()
      for (let index = 0; index < 24; index += 1) {
        await shareWith(id, `m${index}@example.test`, false)
      }
      // It fills up while the provider makes the link: that link is ended.
      provider.invitations.duringCreate = () => void env.DB.prepare("INSERT INTO list_members (id, list_id, email, role, added_by, added_at) VALUES ('late', ?, 'late@example.test', 'viewer', '42', 'now')").bind(id).run()
      expect((await make(id)).status).toBe(409)
      expect(provider.invitations.links.get(1)!.status).toBe('revoked')
      provider.invitations.duringCreate = null
      await env.DB.prepare("DELETE FROM list_members WHERE id = 'late'").run()

      const { path } = await made(id)
      expect((await make(id)).status).toBe(409)
      expect((await shareWith(id, 'one-too-many@example.test', false)).status).toBe(409)
      expect((await joinAs('7', path)).status).toBe(200)

      const gone = await newList()
      provider.invitations.duringCreate = () => void env.DB.prepare('DELETE FROM lists WHERE id = ?').bind(gone).run()
      expect((await make(gone)).status).toBe(404)
      expect(provider.invitations.links.get(3)!.status).toBe('revoked')
    })

    it('limits how often one address can look links up', async () => {
      env.OAUTH_LIMIT = { limit: async () => ({ success: false }) } as unknown as RateLimit
      expect((await call('/api/join/ABCD-EFGH-JKM2')).status).toBe(429)
    })
  })

  it('offers no invitations until both invitation secrets are set, and still shares', async () => {
    expect(await (await call('/api/invitations', { cookie: await owner() })).json()).toMatchObject({ available: false, allowed: false })
    const list = await createList(await owner())
    const shared = await shareWith(list.id, 'new@example.test')
    expect(shared.status).toBe(201)
    expect(await shared.json()).toMatchObject({ members: [{ email: 'new@example.test', pending: true, invitation: null }], invitation: { error: 'invitations_unavailable' } })
    expect(provider.invitations.calls).toEqual([])
  })

  it('invites a new address as the owner, with a signed actor assertion, and shows the link to the owner only', async () => {
    enable()
    expect(await (await call('/api/invitations', { cookie: await owner() })).json()).toEqual({ available: true, allowed: true, canResend: true, remaining: 2, expiresAt: null, reason: null })

    const list = await createList(await owner())
    const shared = await shareWith(list.id, ' New@Example.TEST ')
    expect(shared.status).toBe(201)
    const body = await shared.json() as Change
    expect(body.invitation).toEqual({ link: expect.stringMatching(`^${ISSUER}/invitations/secret-1-`), emailSent: true, expiresAt: '2099-01-08T00:00:00Z' })
    expect(body.members).toEqual([expect.objectContaining({ email: 'new@example.test', pending: true, invitation: { expiresAt: '2099-01-08T00:00:00Z' } })])
    expect(provider.invitations.calls.map(({ path, sub, body }) => [path, sub, body])).toEqual([
      ['/api/application-invitations/authority', '42', {}],
      ['/api/application-invitations/authority', '42', {}],
      ['/api/application-invitations', '42', { email: 'new@example.test' }],
    ])
    // The link is never kept here, nor shown to anyone else.
    expect(await rows()).toEqual([{ email: 'new@example.test', provider_id: 1, invited_by: '42', created_at: expect.any(String), expires_at: '2099-01-08T00:00:00Z' }])
    expect(JSON.stringify(await (await call(`/api/lists/${list.id}`, { cookie: await owner() })).json())).not.toContain('secret-')
    // One client credentials token serves every call while it lasts.
    expect(provider.invitations.tokensIssued).toBe(1)
  })

  it('sends nothing while the provider has no invite rules for labelmerge, or refuses this person', async () => {
    enable()
    provider.invitations.authority = { in_force: false, allowed: true, error: null, allowance: null }
    expect(await (await call('/api/invitations', { cookie: await owner() })).json()).toMatchObject({ available: true, allowed: false, reason: 'not_enabled' })
    const list = await createList(await owner())
    expect(await (await shareWith(list.id, 'a@example.test')).json()).toMatchObject({ members: [{ email: 'a@example.test' }], invitation: { error: 'invitations_not_enabled' } })

    provider.invitations.authority = { in_force: true, allowed: false, error: 'invite_not_permitted', allowance: null }
    expect(await (await call('/api/invitations', { cookie: await owner() })).json()).toMatchObject({ allowed: false, reason: 'not_permitted' })
    expect(await (await shareWith(list.id, 'b@example.test')).json()).toMatchObject({ invitation: { error: 'invite_not_permitted' } })

    provider.invitations.authority = { in_force: true, allowed: false, error: 'invite_allowance_spent', allowance: { remaining: 0, expires_at: null } }
    expect(await (await call('/api/invitations', { cookie: await owner() })).json()).toMatchObject({ allowed: false, canResend: true, reason: 'allowance_spent' })
    expect(await (await shareWith(list.id, 'c@example.test')).json()).toMatchObject({ invitation: { error: 'invite_allowance_spent' } })
    expect(provider.invitations.calls.filter(({ path }) => path === '/api/application-invitations')).toEqual([])
    expect(await rows()).toEqual([])
  })

  it('passes on what the provider refuses, and keeps the share', async () => {
    enable()
    const list = await createList(await owner())
    provider.invitations.refuse = { status: 403, error: 'invite_allowance_spent' }
    expect(await (await shareWith(list.id, 'a@example.test')).json()).toMatchObject({ invitation: { error: 'invite_allowance_spent', message: 'You have no invitations left.' } })
    provider.invitations.refuse = { status: 500, error: 'boom' }
    const { members, invitation } = await (await shareWith(list.id, 'b@example.test')).json() as Change
    expect(invitation).toEqual({ error: 'invitation_unavailable', message: expect.any(String) })
    expect(members.map((member) => member.email)).toEqual(['a@example.test', 'b@example.test'])

    const again = await call(`/api/lists/${list.id}/members/${members[1]!.id}/invitation`, { method: 'POST', cookie: await owner(), body: '{}' })
    expect(again.status).toBe(502)
    expect(await rows()).toEqual([])
  })

  it('says when the email could not be sent, so the owner can pass on the link', async () => {
    enable()
    provider.invitations.emailSent = false
    const list = await createList(await owner())
    expect(await (await shareWith(list.id, 'a@example.test')).json()).toMatchObject({ invitation: { emailSent: false, link: expect.any(String) } })
  })

  it('resends an invitation rather than spending another, and makes a new one once the old is gone', async () => {
    enable()
    const list = await createList(await owner())
    const { members } = await (await shareWith(list.id, 'a@example.test')).json() as Change
    const resend = async () => call(`/api/lists/${list.id}/members/${members[0]!.id}/invitation`, { method: 'POST', cookie: await owner(), body: '{}' })

    const resent = await resend()
    expect(resent.status).toBe(200)
    expect(await resent.json()).toMatchObject({ invitation: { link: expect.stringContaining('/invitations/secret-1-') } })
    expect(provider.invitations.calls.at(-1)?.path).toBe('/api/application-invitations/1/resend')

    provider.invitations.issued.get(1)!.status = 'revoked'
    expect(await (await resend()).json()).toMatchObject({ invitation: { link: expect.stringContaining('/invitations/secret-2-') } })
    expect(provider.invitations.calls.slice(-2).map(({ path }) => path)).toEqual(['/api/application-invitations/1/resend', '/api/application-invitations'])
    expect(await rows()).toEqual([expect.objectContaining({ email: 'a@example.test', provider_id: 2 })])

    // Only the owner, and only for someone who has not signed in yet.
    expect((await call(`/api/lists/${list.id}/members/${members[0]!.id}/invitation`, { method: 'POST', cookie: await as('9'), body: '{}' })).status).toBe(404)
    await call('/api/lists', { cookie: await as('a') })
    await env.DB.prepare("UPDATE list_members SET subject = 'a'").run()
    expect(await (await resend()).json()).toMatchObject({ error: 'already_joined' })
  })

  it('still resends an invitation once the allowance is spent, since a resend normally spends none', async () => {
    enable()
    const list = await createList(await owner())
    const { members } = await (await shareWith(list.id, 'a@example.test')).json() as Change
    provider.invitations.authority = { in_force: true, allowed: false, error: 'invite_allowance_spent', allowance: { remaining: 0, expires_at: null } }
    const resend = async () => call(`/api/lists/${list.id}/members/${members[0]!.id}/invitation`, { method: 'POST', cookie: await owner(), body: '{}' })
    expect(await (await resend()).json()).toMatchObject({ invitation: { link: expect.stringContaining('/invitations/secret-1-') } })

    // Once the provider no longer holds it, a new one would spend an invitation: refused.
    provider.invitations.issued.get(1)!.status = 'revoked'
    const refused = await resend()
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: 'invite_allowance_spent' })
    expect(provider.invitations.calls.filter(({ path }) => path === '/api/application-invitations')).toHaveLength(1)

    // Nor can one the provider gave back when it expired be sent again: that spends one too.
    provider.invitations.issued.get(1)!.status = 'pending'
    provider.invitations.refuse = { status: 403, error: 'invite_allowance_spent' }
    expect(await (await resend()).json()).toMatchObject({ error: 'invite_allowance_spent', message: 'You have no invitations left.' })
    provider.invitations.refuse = null
    expect(provider.invitations.calls.filter(({ path }) => path === '/api/application-invitations')).toHaveLength(1)

    // Without permission to invite at all, not even a resend.
    provider.invitations.issued.get(1)!.status = 'pending'
    provider.invitations.authority = { in_force: true, allowed: false, error: 'invite_not_permitted', allowance: null }
    expect(await (await call('/api/invitations', { cookie: await owner() })).json()).toMatchObject({ allowed: false, canResend: false, reason: 'not_permitted' })
    expect(await (await resend()).json()).toMatchObject({ error: 'invite_not_permitted' })
  })

  it('revokes another owner\'s invitation when the deleted list was the last one waiting for that address', async () => {
    enable()
    const mine = await createList(await owner())
    const { members } = await (await shareWith(mine.id, 'a@example.test')).json() as Change
    const theirs = await createList(await as('7'))
    expect((await call(`/api/lists/${theirs.id}/members`, { method: 'POST', cookie: await as('7'), body: JSON.stringify({ email: 'a@example.test' }) })).status).toBe(201)

    await call(`/api/lists/${mine.id}/members/${members[0]!.id}`, { method: 'DELETE', cookie: await owner() })
    expect(provider.invitations.issued.get(1)?.status).toBe('pending')

    expect((await call(`/api/lists/${theirs.id}`, { method: 'DELETE', cookie: await as('7') })).status).toBe(204)
    expect(provider.invitations.issued.get(1)?.status).toBe('revoked')
    expect(provider.invitations.calls.at(-1)).toMatchObject({ path: '/api/application-invitations/1/revoke', sub: '7' })
    expect(await rows()).toEqual([])
  })

  it('withdraws an invitation whose share was removed while the provider was answering', async () => {
    enable()
    const list = await createList(await owner())
    const { members } = await (await shareWith(list.id, 'a@example.test', false)).json() as Change
    provider.invitations.duringCreate = () => (env.DB as unknown as { raw: { exec: (sql: string) => void } }).raw.exec('DELETE FROM list_members')
    const sent = await call(`/api/lists/${list.id}/members/${members[0]!.id}/invitation`, { method: 'POST', cookie: await owner(), body: '{}' })
    expect(sent.status).toBe(409)
    expect(await sent.json()).toMatchObject({ error: 'share_removed' })
    expect(provider.invitations.issued.get(1)?.status).toBe('revoked')
    expect(await rows()).toEqual([])
  })

  it('does not claim the invitation was withdrawn if revocation failed after share removal', async () => {
    enable()
    const list = await createList(await owner())
    const { members } = await (await shareWith(list.id, 'a@example.test', false)).json() as Change
    provider.invitations.duringCreate = () => {
      (env.DB as unknown as { raw: { exec: (sql: string) => void } }).raw.exec('DELETE FROM list_members')
      provider.invitations.refuse = { status: 503, error: 'temporarily_unavailable' }
    }
    const sent = await call(`/api/lists/${list.id}/members/${members[0]!.id}/invitation`, { method: 'POST', cookie: await owner(), body: '{}' })
    expect(sent.status).toBe(409)
    expect(provider.invitations.issued.get(1)?.status).toBe('pending')
    expect(await rows()).toHaveLength(1)
    expect(await sent.json()).toMatchObject({ error: 'share_removed', message: 'That address no longer has a share waiting.' })
  })

  it('forgets the invitation once the invited address signs in and claims its shares', async () => {
    enable()
    const list = await createList(await owner())
    await shareWith(list.id, 'p7@example.test')
    expect(await rows()).toHaveLength(1)
    expect(await (await call('/api/lists', { cookie: await as('7') })).json()).toMatchObject({ lists: [{ id: list.id }] })
    expect(await rows()).toEqual([])
  })

  it('revokes an invitation when no list is waiting for that address any more', async () => {
    enable()
    const first = await createList(await owner())
    const second = await createList(await owner())
    const { members } = await (await shareWith(first.id, 'a@example.test')).json() as Change
    const { members: others } = await (await shareWith(second.id, 'a@example.test', false)).json() as Change
    await shareWith(second.id, 'b@example.test')

    // Another list still waits for a@, so its invitation stays.
    await call(`/api/lists/${first.id}/members/${members[0]!.id}`, { method: 'DELETE', cookie: await owner() })
    expect(provider.invitations.calls.some(({ path }) => path.endsWith('/revoke'))).toBe(false)

    await call(`/api/lists/${second.id}/members/${others[0]!.id}`, { method: 'DELETE', cookie: await owner() })
    expect(provider.invitations.issued.get(1)?.status).toBe('revoked')
    expect(await rows()).toEqual([expect.objectContaining({ email: 'b@example.test' })])

    // Deleting a list revokes the invitations only it was waiting on.
    expect((await call(`/api/lists/${second.id}`, { method: 'DELETE', cookie: await owner() })).status).toBe(204)
    expect(provider.invitations.issued.get(2)?.status).toBe('revoked')
    expect(await rows()).toEqual([])
  })

  it('replaces a client token the provider stopped accepting, once', async () => {
    enable()
    await call('/api/invitations', { cookie: await owner() })
    provider.invitations.tokens.clear()
    expect(await (await call('/api/invitations', { cookie: await owner() })).json()).toMatchObject({ allowed: true })
    expect(provider.invitations.tokensIssued).toBe(2)
  })

  it('drops the invitations of someone the provider deleted, and prunes expired ones nobody waits for', async () => {
    enable()
    const list = await createList(await owner())
    await shareWith(list.id, 'a@example.test')
    await env.DB.prepare("INSERT INTO invitations (email, provider_id, invited_by, created_at, expires_at) VALUES ('old@example.test', 9, '7', 'then', '2000-01-01T00:00:00Z')").run()
    expect(await reconcileTombstones(env)).toEqual({ deleted: 0, failed: 0 })
    expect(await rows()).toEqual([expect.objectContaining({ email: 'a@example.test' })])

    provider.tombstones = [{ id: 't-1', subject: '42' }]
    expect(await reconcileTombstones(env)).toEqual({ deleted: 1, failed: 0 })
    expect(await rows()).toEqual([])
  })
})

const DESIGN = {
  v: 1, width: 4, height: 6, landscape: false,
  elements: [{ id: 'element-1', type: 'text', x: 0.2, y: 0.2, w: 3.6, text: 'Garage box 1', size: 36, align: 'left' }],
}

function saveLabel(cookie: string, body: Record<string, unknown> = {}): Promise<Response> {
  return call('/api/labels', { method: 'POST', cookie, body: JSON.stringify({ name: 'Garage', design: DESIGN, ...body }) })
}

describe('saved labels', () => {
  it('keeps the sheet with a saved design and rejects mismatched layout dimensions', async () => {
    const cookie = await sessionFor()
    const design = { ...DESIGN, height: 2, returnSheet: '48163' }
    const response = await saveLabel(cookie, { design })
    expect(response.status).toBe(201)
    const { label } = await response.json() as { label: { id: string } }
    expect(await (await call(`/api/labels/${label.id}`, { cookie })).json()).toMatchObject({ label: { design } })
    expect((await saveLabel(cookie, { design: { ...design, returnSheet: '5167' } })).status).toBe(422)
    for (const [returnSheet, width, height] of [['L7160', 2.5, 1.5], ['L7651', 1.5, 0.833], ['22807', 2, 2]] as const) {
      expect((await saveLabel(cookie, { design: { ...design, width, height, returnSheet } })).status, returnSheet).toBe(201)
    }
  })

  it('saves, lists, changes and deletes a label', async () => {
    const cookie = await sessionFor()
    const created = await saveLabel(cookie, { name: '  Garage   box ' })
    expect(created.status).toBe(201)
    const { label } = await created.json() as { label: { id: string, name: string, version: number, design: unknown } }
    expect(label).toMatchObject({ name: 'Garage box', version: 1, design: DESIGN })

    const design = { ...DESIGN, landscape: true }
    const changed = await call(`/api/labels/${label.id}`, { method: 'PUT', cookie, body: JSON.stringify({ name: 'Attic', design, version: 1 }) })
    expect(await changed.json()).toMatchObject({ label: { id: label.id, name: 'Attic', version: 2, design } })
    expect(await (await call('/api/labels', { cookie })).json()).toMatchObject({ labels: [{ id: label.id, name: 'Attic', width: 4, height: 6 }] })

    expect((await call(`/api/labels/${label.id}`, { method: 'DELETE', cookie })).status).toBe(204)
    expect((await call(`/api/labels/${label.id}`, { cookie })).status).toBe(404)
  })

  it('refuses a save over a newer version and keeps the newer one', async () => {
    const cookie = await sessionFor()
    const { label } = await (await saveLabel(cookie)).json() as { label: { id: string } }
    const put = (name: string) => call(`/api/labels/${label.id}`, { method: 'PUT', cookie, body: JSON.stringify({ name, design: DESIGN, version: 1 }) })
    expect((await put('First')).status).toBe(200)
    const stale = await put('Second')
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ error: 'conflict' })
    expect(await (await call(`/api/labels/${label.id}`, { cookie })).json()).toMatchObject({ label: { name: 'First', version: 2 } })
  })

  it('shows a label to nobody else, signed in or not', async () => {
    const mine = await sessionFor()
    const { label } = await (await saveLabel(mine)).json() as { label: { id: string } }
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const other = await sessionFor({ sub: '7', cv: 1 })
    expect(await (await call('/api/labels', { cookie: other })).json()).toEqual({ labels: [] })
    expect((await call(`/api/labels/${label.id}`, { cookie: other })).status).toBe(404)
    expect((await call(`/api/labels/${label.id}`, { method: 'PUT', cookie: other, body: JSON.stringify({ name: 'Taken', design: DESIGN, version: 1 }) })).status).toBe(404)
    expect((await call(`/api/labels/${label.id}`, { method: 'DELETE', cookie: other })).status).toBe(404)
    expect((await call('/api/labels')).status).toBe(401)
    expect((await env.DB.prepare('SELECT name FROM labels').all()).results).toEqual([{ name: 'Garage' }])
  })

  it('refuses writes from another site, unreadable designs and a missing name', async () => {
    const cookie = await sessionFor()
    expect((await call('/api/labels', { method: 'POST', cookie, headers: { Origin: 'https://evil.example.test' }, body: JSON.stringify({ name: 'x', design: DESIGN }) })).status).toBe(403)
    expect((await saveLabel(cookie, { name: ' ' })).status).toBe(422)
    expect((await saveLabel(cookie, { design: { ...DESIGN, width: 400 } })).status).toBe(422)
    expect((await env.DB.prepare('SELECT id FROM labels').all()).results).toEqual([])
  })

  it('saves an uploaded ZPL file byte for byte, and says it is one', async () => {
    const cookie = await sessionFor()
    const design = { v: 1, kind: 'zpl', zpl: '^XA^FDM\u00fcller\u0000^FS^XZ\r\n', bytes: true, density: 12, width: 4, height: 6, leaveOut: true }
    const { label } = await (await saveLabel(cookie, { design })).json() as { label: { id: string } }
    expect(await (await call(`/api/labels/${label.id}`, { cookie })).json()).toMatchObject({ label: { design } })
    await saveLabel(cookie)
    const { labels } = await (await call('/api/labels', { cookie })).json() as { labels: { id: string, zpl: boolean }[] }
    expect(labels.map((row) => row.zpl === (row.id === label.id))).toEqual([true, true])
    expect((await saveLabel(cookie, { design: { ...design, density: 10 } })).status).toBe(422)
    expect((await saveLabel(cookie, { design: { ...design, zpl: 'x'.repeat(500_001) } })).status).toBe(422)
  })

  it('stops at the most labels one person can save', async () => {
    const cookie = await sessionFor()
    await env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
      INSERT INTO labels SELECT 'label-' || i, '42', 'x', '{}', 1, 'now', 'now' FROM n`).run()
    const refused = await saveLabel(cookie)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ error: 'too_many_labels' })
  })
})

describe('provider deletions', () => {
  it('removes the person\'s lists, memberships and name before acknowledging, and leaves others alone', async () => {
    const mine = await createList(await sessionFor())
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const theirs = await createList(await sessionFor({ sub: '7', cv: 1 }))
    await share(theirs.id, '42', 'editor')
    await env.DB.prepare(`INSERT INTO labels VALUES ('a', '42', 'Mine', '{}', 1, 'now', 'now'), ('b', '7', 'Theirs', '{}', 1, 'now', 'now')`).run()
    await env.DB.prepare("INSERT INTO people (subject, name, email, email_verified, last_seen_at) VALUES ('42', 'Jane', 'jane@example.test', 1, 'now')").run()

    provider.tombstones = [{ id: 't-1', subject: '42' }]
    expect(await reconcileTombstones(env)).toEqual({ deleted: 1, failed: 0 })
    expect(provider.acknowledged).toEqual(['t-1'])
    const state = await env.DB.prepare(`SELECT (SELECT group_concat(id) FROM lists) AS lists, (SELECT COUNT(*) FROM list_members) AS members,
      (SELECT COUNT(*) FROM people) AS people`).first()
    expect(state).toEqual({ lists: theirs.id, members: 0, people: 0 })
    expect(mine.id).not.toBe(theirs.id)
    expect((await env.DB.prepare('SELECT name FROM labels').all()).results).toEqual([{ name: 'Theirs' }])
  })

  it('does not acknowledge a deletion that failed here', async () => {
    provider.tombstones = [{ id: 't-2', subject: '42' }]
    env = { ...env, DB: { batch: async () => { throw new Error('db down') }, prepare: () => ({ bind: () => ({}) }) } as unknown as D1Database }
    expect(await reconcileTombstones(env)).toEqual({ deleted: 0, failed: 1 })
    expect(provider.acknowledged).toEqual([])
  })
})

const MCP = `${APP}/api/v1/mcp`
const CLIENT_CALLBACK = 'https://client.example.test/callback'

function base64url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function registerClient(name = 'Test Assistant'): Promise<string> {
  const response = await call('/oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: name, redirect_uris: [CLIENT_CALLBACK], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
  })
  expect(response.status).toBe(201)

  return (await response.json() as { client_id: string }).client_id
}

async function authorizeUrl(clientId: string, verifier: string, scope = 'lists:read'): Promise<string> {
  const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: CLIENT_CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1', scope, resource: MCP })

  return `/oauth/authorize?${query}`
}

/** The consent page for a signed-in person: its HTML, the form handle and the consent cookies. */
async function consentFor(cookie: string, clientId: string, verifier: string) {
  const response = await call(await authorizeUrl(clientId, verifier), { cookie })
  const html = await response.text()
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1]
  const consentCookies = response.headers.getSetCookie().filter((value) => value.startsWith('__Host-oauth')).map((value) => value.split(';')[0]!)

  return { response, html, handle: handle!, cookie: [cookie, ...consentCookies].join('; ') }
}

/** A fresh navigation lets the callback redirect again without the consent form's CSP. */
async function callbackTarget(response: Response): Promise<URL> {
  expect(response.status).toBe(200)
  expect(response.headers.has('Location')).toBe(false)
  expect(response.headers.get('Cache-Control')).toContain('no-store')
  expect(response.headers.getSetCookie().some((value) => value.startsWith('__Host-oauth') && value.includes('Max-Age=0'))).toBe(true)
  const html = await response.text()
  const target = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(html)?.[1]
  expect(target).toBeTruthy()
  expect(html).toContain(`href="${target}"`)
  return new URL(target!.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code))))
}

/** Signs in, registers a client, approves `scopes` and exchanges the code, as an assistant would. */
async function connect(scopes: string[]): Promise<{ accessToken: string, refreshToken: string, clientId: string }> {
  const { cookie } = await signIn()
  const clientId = await registerClient()
  const verifier = 'verifier-'.padEnd(64, 'x')
  const consent = await consentFor(cookie!, clientId, verifier)
  const form = new URLSearchParams({ handle: consent.handle, decision: 'approve' })
  for (const scope of scopes) {
    form.append('scope', scope)
  }
  const approved = await call('/oauth/authorize', { method: 'POST', cookie: consent.cookie, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() })
  const location = await callbackTarget(approved)
  expect(location.origin + location.pathname).toBe(CLIENT_CALLBACK)
  expect(location.searchParams.get('state')).toBe('st-1')
  const token = await call('/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: location.searchParams.get('code')!, redirect_uri: CLIENT_CALLBACK, client_id: clientId, code_verifier: verifier, resource: MCP }).toString(),
  })
  expect(token.status).toBe(200)
  const tokens = await token.json() as { access_token: string, refresh_token: string, scope: string }

  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, clientId }
}

let rpcId = 0

async function mcp(token: string, method: string, params: Record<string, unknown> = {}): Promise<{ status: number, body: Record<string, any> }> {
  rpcId += 1
  const response = await call('/api/v1/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params }),
  })

  return { status: response.status, body: response.status === 200 ? await response.json() as Record<string, any> : {} }
}

async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const { body } = await mcp(token, 'tools/call', { name, arguments: args })

  return body.result as { isError?: boolean, structuredContent?: Record<string, any>, content: { text: string }[] }
}

describe('agent access (OAuth and MCP)', () => {
  it('publishes discovery documents and challenges an MCP call without a token', async () => {
    const resource = await (await call('/.well-known/oauth-protected-resource/api/v1/mcp')).json() as Record<string, unknown>
    expect(resource).toMatchObject({ resource: MCP, authorization_servers: [APP], scopes_supported: ['lists:read'] })
    const server = await (await call('/.well-known/oauth-authorization-server')).json() as Record<string, unknown>
    expect(server).toMatchObject({ issuer: APP, authorization_endpoint: `${APP}/oauth/authorize`, token_endpoint: `${APP}/oauth/token`, code_challenge_methods_supported: ['S256'] })
    expect(server.scopes_supported).toEqual(['lists:read', 'lists:write', 'lists:share'])

    const anonymous = await call('/api/v1/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get('WWW-Authenticate')).toContain(`resource_metadata="${APP}/.well-known/oauth-protected-resource/api/v1/mcp"`)
  })

  it.each([
    ['password', SINGLE, ['pwd']],
    ['federated sign-in', SINGLE, ['fed']],
    ['passkey', SINGLE, ['swk']],
    ['verified passkey', 'urn:auth-manager:acr:phishing-resistant', ['hwk']],
    ['multi-factor sign-in', 'urn:auth-manager:acr:mfa', ['pwd', 'otp', 'mfa']],
  ])('allows a connection after %s', async (_label, acr, amr) => {
    Object.assign(provider.identity, { acr, amr })
    expect((await connect(['lists:read'])).accessToken).toBeTruthy()
  })

  it.each([
    ['an email code alone', SINGLE, ['otp']],
    ['a missing level', undefined, ['pwd']],
    ['missing methods', SINGLE, undefined],
    ['empty methods', SINGLE, []],
    ['a malformed method list', SINGLE, 'pwd'],
    ['an unknown level', 'unknown', ['pwd']],
    ['a contradictory level', 'urn:auth-manager:acr:mfa', ['otp']],
  ])('keeps website access but withholds new grants for %s', async (_label, acr, amr) => {
    const clientId = await registerClient()
    const verifier = 'v'.repeat(64)
    const prior = await signIn()
    const consent = await consentFor(prior.cookie!, clientId, verifier)
    expect(consent.handle).toBeTruthy()
    Object.assign(provider.identity, { acr, amr })
    const { cookie } = await signIn()
    expect(cookie).toBeDefined()
    expect((await call('/api/lists', { cookie })).status).toBe(200)
    const denied = await consentFor(cookie!, clientId, verifier)
    expect(denied.response.status).toBe(403)
    expect(denied.handle).toBeUndefined()
    // The website sign-in may have changed between opening the consent page and submitting it.
    const response = await call('/oauth/authorize', {
      method: 'POST', cookie: consent.cookie.replace(prior.cookie!, cookie!),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ handle: consent.handle, decision: 'approve' }).toString(),
    })
    expect(response.status).toBe(403)
    expect(response.headers.get('Location')).toBeNull()
  })

  it('requires a new sign-in before a legacy website session can start a connection', async () => {
    const consent = await consentFor(await sessionFor(), await registerClient(), 'v'.repeat(64))
    expect(consent.response.status).toBe(403)
  })

  it('sends people to sign in first, then asks for consent naming the app, where access goes and each permission', async () => {
    const clientId = await registerClient('<b>Sneaky</b>')
    const url = await authorizeUrl(clientId, 'v'.repeat(64))
    const anonymous = await call(url)
    expect(anonymous.status).toBe(302)
    expect(anonymous.headers.get('Location')).toBe(`/auth/login?return=${encodeURIComponent(url)}`)

    const { cookie } = await signIn()
    const consent = await consentFor(cookie!, clientId, 'v'.repeat(64))
    expect(consent.response.status).toBe(200)
    expect(consent.html).toContain('&#60;b&#62;Sneaky&#60;/b&#62;')
    expect(consent.html).not.toContain('<b>Sneaky')
    expect(consent.html).toContain('client.example.test')
    expect(consent.html).toContain('value="lists:write" checked')
    expect(consent.html).toContain('value="lists:share" checked')
    const csp = consent.response.headers.get('Content-Security-Policy')!
    expect(csp).toMatch(/form-action 'self'($|;)/)
    expect(csp).toContain("frame-ancestors 'none'")
  })

  it('sends a denial back to the app as access_denied', async () => {
    const { cookie } = await signIn()
    const clientId = await registerClient()
    const consent = await consentFor(cookie!, clientId, 'v'.repeat(64))
    const denied = await call('/oauth/authorize', { method: 'POST', cookie: consent.cookie, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ handle: consent.handle, decision: 'deny' }).toString() })
    const location = await callbackTarget(denied)
    expect(location.origin + location.pathname).toBe(CLIENT_CALLBACK)
    expect(location.searchParams.get('error')).toBe('access_denied')
  })

  it('lists only the tools a connection was granted and says why the rest are withheld', async () => {
    const { accessToken } = await connect(['lists:read', 'lists:write'])
    const listed = await mcp(accessToken, 'tools/list')
    const names = (listed.body.result.tools as { name: string }[]).map((entry) => entry.name)
    expect(names).toContain('lists_create')
    expect(names).toContain('labels_print_link')
    expect(names).not.toContain('lists_share')

    const context = await tool(accessToken, 'context_get')
    const share = (context.structuredContent!.tools as { name: string, available: boolean, withheld?: { reason: string } }[]).find((entry) => entry.name === 'lists_share')
    expect(share).toMatchObject({ available: false, withheld: { reason: 'scope' } })
    expect(context.structuredContent!.account).toEqual({ email: 'jane@example.test' })

    // A tool outside the grant cannot be called by name either.
    expect((await tool(accessToken, 'lists_share', { id: crypto.randomUUID(), email: 'sam@example.test', role: 'viewer' })).isError).toBe(true)
  })

  it('lists compatible stock with its designer link and accepts a last-slot start on a return sheet', async () => {
    const { accessToken } = await connect(['lists:read', 'lists:write'])
    const catalog = await tool(accessToken, 'sheets_list')
    expect(catalog.structuredContent!.sheets).toContainEqual(expect.objectContaining({
      sheet: '8167', template: '5167', purpose: 'Return address', columns: 4, rows: 20, perPage: 80,
      designerUrl: expect.stringContaining('/labels/new?mode=return&sheet=8167'),
    }))
    expect(catalog.structuredContent!.sheets).toContainEqual(expect.objectContaining({ sheet: 'L7160', paper: 'A4', shape: 'rectangle', size: '63.5 × 38.1 mm', perPage: 21 }))
    expect(catalog.structuredContent!.sheets).toContainEqual(expect.objectContaining({ sheet: '22817', template: '22807', paper: 'US Letter', shape: 'round', size: '2" round' }))
    const quick = await tool(accessToken, 'labels_quick_link', { addresses: [{ lines: ['Example'] }], settings: { sheet: '8167', skip: 79 } })
    expect(quick.isError).not.toBe(true)
  })

  it('imports a list the website then shows, and links to print it', async () => {
    const { accessToken } = await connect(['lists:read', 'lists:write'])
    const created = await tool(accessToken, 'lists_create', {
      name: 'Holiday cards',
      text: 'Jane Doe\n1 Main St\n\nSam Roe\n2 Oak Ave',
      settings: { sheet: '5160', boldFirstLine: true, horizontalMargin: 0.125, verticalMargin: 0.05 },
    })
    expect(created.isError).toBeFalsy()
    const list = created.structuredContent!
    expect(list).toMatchObject({ name: 'Holiday cards', entryCount: 2, url: `${APP}/lists/${list.id}`, printUrl: `${APP}/lists/${list.id}?print=1` })
    expect(list.settings).toMatchObject({ sheet: '5160', boldFirstLine: true, horizontalMargin: 0.125, verticalMargin: 0.05 })

    const { cookie } = await signIn()
    const web = await (await call(`/api/lists/${list.id}`, { cookie })).json() as { list: { entries: { lines: string[] }[] } }
    expect(web.list).toMatchObject({ settings: { horizontalMargin: 0.125, verticalMargin: 0.05 } })
    expect(web.list.entries.map((entry) => entry.lines)).toEqual([['Jane Doe', '1 Main St'], ['Sam Roe', '2 Oak Ave']])

    const added = await tool(accessToken, 'lists_add_addresses', { id: list.id, addresses: [{ lines: ['Ann Lee', '3 Elm Rd'] }] })
    expect((added.structuredContent!.entries as { lines: string[] }[]).at(-1)!.lines).toEqual(['Ann Lee', '3 Elm Rd'])

    const print = await tool(accessToken, 'labels_print_link', { id: list.id, skip: 3, copies: 2 })
    expect(print.structuredContent!.printUrl).toBe(`${APP}/lists/${list.id}?print=1&skip=3&copies=2`)
  })

  it('applies edits only against the revision it read, and hands back the current list when it changed', async () => {
    const { accessToken } = await connect(['lists:read', 'lists:write'])
    const list = (await tool(accessToken, 'lists_create', { name: 'Edits', addresses: [{ lines: ['Old Name', '1 Main St'] }] })).structuredContent!
    const entry = (list.entries as { id: string, rev: number }[])[0]!
    const first = await tool(accessToken, 'lists_edit', { id: list.id, changes: [{ op: 'update', id: entry.id, rev: entry.rev, lines: ['New Name', '1 Main St'] }, { op: 'settings', settings: { fontSize: 9 } }, { op: 'settings', settings: { boldFirstLine: true } }] })
    expect(first.structuredContent).toMatchObject({ saved: true, settings: { fontSize: 9, boldFirstLine: true } })

    const stale = await tool(accessToken, 'lists_edit', { id: list.id, changes: [{ op: 'update', id: entry.id, rev: entry.rev, lines: ['Stale', '1 Main St'] }] })
    expect(stale.structuredContent!.saved).toBe(false)
    expect((stale.structuredContent!.current.entries as { lines: string[] }[])[0]!.lines[0]).toBe('New Name')

    expect((await tool(accessToken, 'lists_delete', { id: list.id, confirm: false })).isError).toBe(true)
    expect((await tool(accessToken, 'lists_delete', { id: list.id, confirm: true })).structuredContent).toEqual({ deleted: true, id: list.id })
  })

  it('puts quick-label addresses after # in the link, never on the server', async () => {
    const { accessToken } = await connect(['lists:read'])
    for (const text of ['x'.repeat(201), Array(13).fill('Line').join('\n')]) {
      expect((await tool(accessToken, 'labels_quick_link', { text, format: 'blocks' })).isError).toBe(true)
    }
    const quick = await tool(accessToken, 'labels_quick_link', { addresses: [{ lines: ['Zoë Brontë', '5 Rue Haute'] }, { lines: ['Skip Me'], include: false }], settings: { sheet: '5160', skip: 2 } })
    const url = new URL(quick.structuredContent!.url as string)
    expect(url.origin + url.pathname).toBe(`${APP}/quick`)
    expect(url.search).toBe('')
    const encoded = url.hash.replace('#labels=', '').replace(/-/g, '+').replace(/_/g, '/')
    const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))))
    expect(payload).toEqual({ v: 1, labels: [['Zoë Brontë', '5 Rue Haute']], settings: { sheet: '5160', skip: 2 } })
  })

  it('includes the membership needed to leave a shared list', async () => {
    const { accessToken } = await connect(['lists:read', 'lists:share'])
    const previous = provider.status
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const { id } = await createList(await sessionFor({ sub: '7', cv: 1, email: 'sam@example.test' }))
    provider.status = previous
    const memberId = crypto.randomUUID()
    await env.DB.prepare("INSERT INTO list_members (id, list_id, email, subject, role, added_by, added_at) VALUES (?, ?, 'jane@example.test', '42', 'viewer', '7', 'now')").bind(memberId, id).run()
    expect((await tool(accessToken, 'lists_get', { id })).structuredContent).toMatchObject({ membershipId: memberId })
    expect((await tool(accessToken, 'lists_remove_member', { id, memberId })).structuredContent).toMatchObject({ removed: true })
  })

  it('claims a waiting share only while the provider still vouches for the connection', async () => {
    const { accessToken } = await connect(['lists:read'])
    const previous = provider.status
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const { id } = await createList(await sessionFor({ sub: '7', cv: 1, email: 'sam@example.test' }))
    await env.DB.prepare("INSERT INTO list_members (id, list_id, email, subject, role, added_by, added_at) VALUES (?, ?, 'jane@example.test', NULL, 'viewer', '7', 'now')").bind(crypto.randomUUID(), id).run()

    provider.status = { contract_version: 1, active: true, subject: '42', credential_version: 4, recovery_epoch: 1 }
    expect((await tool(accessToken, 'lists_list', {})).structuredContent).toEqual({ lists: [] })
    expect((await tool(accessToken, 'lists_get', { id })).isError).toBe(true)
    provider.status = previous
    expect((await tool(accessToken, 'lists_get', { id })).structuredContent).toMatchObject({ role: 'viewer' })
  })

  it('shares only with the sharing permission', async () => {
    const { accessToken } = await connect(['lists:read', 'lists:write', 'lists:share'])
    const list = (await tool(accessToken, 'lists_create', { name: 'Shared' })).structuredContent!
    const shared = await tool(accessToken, 'lists_share', { id: list.id, email: 'sam@example.test', role: 'editor' })
    expect(shared.isError).toBeFalsy()
    expect((await tool(accessToken, 'lists_get', { id: list.id })).structuredContent!.members).toMatchObject([{ email: 'sam@example.test', role: 'editor', pending: true }])
    expect((await tool(accessToken, 'lists_share', { id: list.id, email: 'jane@example.test', role: 'viewer' })).isError).toBe(true)
  })

  it('refuses to refresh once the provider no longer vouches for the person, and ends the grant', async () => {
    const { refreshToken, clientId } = await connect(['lists:read'])
    const refresh = () => call('/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }).toString() })

    provider.status = 'down'
    expect((await refresh()).status).toBe(503)
    provider.status = { contract_version: 1, active: false, subject: '42', credential_version: 3, recovery_epoch: 1 }
    const refused = await refresh()
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ error: 'invalid_grant' })
    provider.status = { contract_version: 1, active: true, subject: '42', credential_version: 3, recovery_epoch: 1 }
    expect((await refresh()).status).toBe(400)
  })

  it('cuts off a person the provider deleted: their grants end, so nothing refreshes', async () => {
    const { refreshToken, clientId } = await connect(['lists:read'])
    provider.tombstones = [{ id: 't-9', subject: '42' }]
    expect(await reconcileTombstones(env)).toEqual({ deleted: 1, failed: 0 })
    const refresh = await call('/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }).toString() })
    expect(refresh.status).toBe(400)
  })

  it('refuses a still-valid token once the person is gone here, without waiting for revocation to spread', async () => {
    const { accessToken } = await connect(['lists:read'])
    expect((await mcp(accessToken, 'tools/list')).status).toBe(200)
    // KV revocations can take up to a minute to reach every location; the person check cannot.
    await env.DB.prepare('DELETE FROM people WHERE subject = ?').bind('42').run()
    expect((await mcp(accessToken, 'tools/list')).status).toBe(401)
  })

  it('counts an assistant\'s changes against the same per-person limit, but not its reads', async () => {
    const { accessToken } = await connect(['lists:read', 'lists:write'])
    const keys: string[] = []
    env.SUBJECT_LIMIT = { limit: async ({ key }: { key: string }) => {
      keys.push(key)
      return { success: false }
    } } as unknown as RateLimit
    const refused = await tool(accessToken, 'lists_create', { name: 'x' })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toMatch(/Wait a minute/)
    expect(keys).toEqual(['labelmerge:42'])
    expect((await tool(accessToken, 'lists_list')).structuredContent).toEqual({ lists: [] })
    expect(keys).toHaveLength(1)
  })

  it('rate-limits anonymous OAuth endpoints', async () => {
    env.OAUTH_LIMIT = { limit: async () => ({ success: false }) } as unknown as RateLimit
    const response = await call('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('60')
  })
})

describe('personal Shippo connection', () => {
  const token = 'shippo_test_' + 'example'.repeat(4)
  const id = 'a'.repeat(32)
  const zpl = '^XA^FO10,10^FDExample^FS^XZ'
  const delivery = 'https://deliver.goshippo.com/example.zpl?Expires=4102444800&signature=private'
  let calls: { path: string, method: string | undefined, authorization: string | null, redirect?: string }[]
  let transaction: Record<string, unknown>
  let refreshed: Record<string, unknown> | undefined

  beforeEach(() => {
    env.SHIPPO_ENCRYPTION_KEY = 'A'.repeat(43)
    env.SHIPPO_OWNER_SUBJECT = '42'
    calls = []
    refreshed = undefined
    transaction = { object_id: id, object_created: '2026-01-05T00:00:00Z', status: 'SUCCESS', tracking_number: 'EXAMPLE',
      label_url: delivery, label_file_type: 'ZPLII', address: 'private' }
    const identityFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      if (url.origin === ISSUER) return identityFetch(input, init)
      const authorization = new Headers(init.headers).get('Authorization')
      calls.push({ path: url.pathname + url.search, authorization, method: init.method, redirect: init.redirect })
      if (input === delivery) return new Response(zpl)
      if (input === delivery.replace('.zpl', '.pdf')) return new Response('%PDF-example')
      if (url.hostname !== 'api.goshippo.com') throw new Error('unexpected network call')
      if (authorization !== `ShippoToken ${token}`) return new Response('private', { status: 401 })
      if (url.pathname === '/transactions/' + id) return Response.json(refreshed ?? transaction)
      return Response.json({ results: [transaction, { ...transaction, status: 'REFUNDED' }], next: 'https://other.example.test/' })
    })
  })

  function connect(cookie: string, value = token) {
    return call('/api/shippo', { cookie, method: 'PUT', body: JSON.stringify({ token: value }) })
  }

  it('probes test labels without a connection, a live key or any identifying output', async () => {
    expect(await probeShippo(token.replace('_test_', '_live_'))).toEqual({ status: 'test_key_required' })
    expect(await probeShippo('')).toEqual({ status: 'test_key_required' })
    expect(calls).toHaveLength(0)
    expect(await probeShippo(token)).toEqual({ status: 'verified', successful: 1, supported: 1, format: 'zpl' })
    expect(calls.map(({ path }) => path)).toEqual(['/transactions/?page=1&results=20', '/transactions/' + id, '/example.zpl?Expires=4102444800&signature=private'])
    expect(calls.every(({ method, redirect }) => method === 'GET' && redirect === 'error')).toBe(true)
    expect(calls.at(-1)?.authorization).toBeNull()
    expect(await env.DB.prepare('SELECT * FROM shippo_connections').first()).toBeNull()
  })

  it('rejects a valid download if the file type changed since listing, like the viewer', async () => {
    refreshed = { ...transaction, label_url: delivery.replace('.zpl', '.pdf'), label_file_type: 'PDF_4x6' }
    expect(await probeShippo(token)).toEqual({ status: 'download_failed' })
    expect(calls).toHaveLength(3)
    expect(calls.at(-1)?.authorization).toBeNull()
  })

  it('distinguishes a successful list from a verified download and redacts failures', async () => {
    transaction.label_url = 'https://other.example.test/example.zpl'
    expect(await probeShippo(token)).toEqual({ status: 'listed_only', successful: 1, supported: 0 })
    expect(calls).toHaveLength(1)
    transaction.label_url = delivery.replace('4102444800', '1')
    expect(await probeShippo(token)).toEqual({ status: 'download_failed' })
    expect(await probeShippo(token + 'refused')).toEqual({ status: 'key_refused' })
    vi.stubGlobal('fetch', () => { throw new Error(delivery) })
    expect(await probeShippo(token)).toEqual({ status: 'request_failed' })
  })

  it('keeps ciphertext only, limits data returned, pages by number and sends the key only to the API', async () => {
    const cookie = await sessionFor()
    const result = await connect(cookie)
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ mode: 'test', labels: [{ id, date: '2026-01-05', tracking: 'EXAMPLE', format: 'zpl' }], hasNext: true })
    const row = await env.DB.prepare('SELECT * FROM shippo_connections').first()
    expect(row).toBeTruthy()
    expect(JSON.stringify(row)).not.toContain(token)
    const replacement = await connect(cookie, token + 'refused')
    expect(replacement.status).toBe(422)
    expect(await replacement.text()).not.toContain('private')
    expect((await call('/api/shippo/labels?page=2', { cookie })).status).toBe(200)
    expect(calls.at(-1)?.path).toBe('/transactions/?page=2&results=20')
    const file = await call('/api/shippo/labels/' + id, { cookie })
    expect(file.headers.get('Cache-Control')).toContain('no-store')
    expect(await file.text()).toBe(zpl)
    expect(calls.at(-2)?.authorization).toBe(`ShippoToken ${token}`)
    expect(calls.at(-1)?.authorization).toBeNull()
    expect(calls.every((entry) => entry.method === 'GET' && entry.redirect === 'error')).toBe(true)
    expect((await call('/api/shippo', { cookie, method: 'DELETE' })).status).toBe(204)
    expect(await env.DB.prepare('SELECT * FROM shippo_connections').first()).toBeNull()
    expect((await call('/api/shippo/labels', { cookie })).status).toBe(409)
  })

  it('keeps a private edited ZPL copy after disconnect without changing the original', async () => {
    const cookie = await sessionFor()
    const { labels } = await (await connect(cookie)).json() as { labels: { id: string }[] }
    const original = () => call('/api/shippo/labels/' + labels[0]!.id, { cookie })
    const source = decodeZpl(new Uint8Array(await (await original()).arrayBuffer()))
    const edited = source.zpl.replace('Example', 'Private copy')
    expect(readZplFile(edited)?.labels).toHaveLength(1)
    const design = { v: 1, kind: 'zpl', zpl: edited, bytes: source.bytes, density: 8, width: 4, height: 6, leaveOut: true }
    const saved = await saveLabel(cookie, { design })
    expect(saved.status).toBe(201)
    const { label } = await saved.json() as { label: { id: string } }
    expect(await (await original()).text()).toBe(zpl)
    expect((await call('/api/shippo', { cookie, method: 'DELETE' })).status).toBe(204)
    const path = '/api/labels/' + label.id
    expect(await (await call(path, { cookie })).json()).toMatchObject({ label: { design } })
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const other = await sessionFor({ sub: '7', cv: 1 })
    expect((await call(path, { cookie: other })).status).toBe(404)
    expect(calls.every(({ method }) => method === 'GET')).toBe(true)
  })

  it('passes original PDFs through as downloads and refuses mislabeled files', async () => {
    const cookie = await sessionFor()
    transaction.label_url = delivery.replace('.zpl', '.pdf')
    transaction.label_file_type = 'PDF_4x6'
    expect(await (await connect(cookie)).json()).toMatchObject({ labels: [{ format: 'pdf' }] })
    const result = await call('/api/shippo/labels/' + id, { cookie })
    expect(result.headers.get('X-Label-Format')).toBe('pdf')
    expect(result.headers.get('Content-Disposition')).toContain('attachment')
    expect(await result.text()).toBe('%PDF-example')
    transaction.label_file_type = 'ZPLII'
    expect((await call('/api/shippo/labels/' + id, { cookie })).status).toBe(422)
  })

  it('rejects a different account, expired authority, cross-site writes and missing deployment settings', async () => {
    const cookie = await sessionFor()
    expect((await call('/api/shippo')).status).toBe(401)
    expect((await call('/api/shippo', { cookie, method: 'PUT', headers: { Origin: 'https://other.example.test' } })).status).toBe(403)
    expect((await call('/api/shippo/labels', { cookie, method: 'POST' })).status).toBe(405)
    expect((await call('/api/labels', { cookie, method: 'POST', headers: { 'X-Label-Owner': '7' } })).status).toBe(409)
    delete env.SHIPPO_ENCRYPTION_KEY
    expect((await connect(cookie)).status).toBe(404)
    env.SHIPPO_ENCRYPTION_KEY = 'A'.repeat(43)
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const other = await sessionFor({ sub: '7', cv: 1 })
    expect((await connect(other)).status).toBe(404)
    expect((await call('/api/shippo/labels/' + id, { cookie: other })).status).toBe(404)
    provider.status = 'down'
    expect((await call('/api/shippo/labels', { cookie })).status).toBe(503)
    expect(calls).toHaveLength(0)
  })

  it('never follows untrusted or stale file links, checks the transaction and fails closed after a key change', async () => {
    const cookie = await sessionFor()
    await connect(cookie)
    const file = () => call('/api/shippo/labels/' + id, { cookie })
    transaction.label_url = 'https://other.example.test/example.zpl'
    expect((await file()).status).toBe(404)
    transaction.label_url = delivery.replace('4102444800', '1')
    expect((await file()).status).toBe(410)
    transaction.label_url = delivery
    transaction.object_id = 'b'.repeat(32)
    expect((await file()).status).toBe(404)
    env.SHIPPO_ENCRYPTION_KEY = 'B'.repeat(43)
    expect((await file()).status).toBe(409)
    expect(calls).toHaveLength(4)
    provider.tombstones = [{ id: 'deleted', subject: '42' }]
    expect(await reconcileTombstones(env)).toEqual({ deleted: 1, failed: 0 })
    expect(await env.DB.prepare('SELECT * FROM shippo_connections').first()).toBeNull()
  })
})
