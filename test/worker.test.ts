import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { seal } from '../worker/crypto'
import type { Env } from '../worker/env'
import { safeReturnPath } from '../worker/http'
import worker from '../worker/index'
import { STATUS_FRESHNESS_SECONDS, type Session } from '../worker/session'
import { reconcileTombstones } from '../worker/tombstones'
import { fakeD1 } from './d1'

const APP = 'https://labels.example.test'
const ISSUER = 'https://identity.example.test'
const SECRET = 'test-session-secret-that-is-long-enough-0123456789'

interface ProviderState {
  status: Record<string, unknown> | 'down'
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
    identity: { sub: '42', name: 'Jane Doe', email: 'jane@example.test', credential_version: 3, recovery_epoch: 1 },
    tombstones: [],
    acknowledged: [],
    calls: [],
  }
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    provider.calls.push(`${init.method ?? 'GET'} ${url.pathname}`)
    expect(url.origin).toBe(ISSUER)
    const headers = new Headers(init.headers)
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


function call(path: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.cookie) {
    headers.set('Cookie', init.cookie)
  }
  if (init.method && init.method !== 'GET' && !headers.has('Origin')) {
    headers.set('Origin', APP)
  }
  if (init.body) {
    headers.set('Content-Type', 'application/json')
  }

  return worker.fetch(new Request(`${APP}${path}`, { ...init, headers }) as never, env)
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
  const session: Session = { sub: '42', name: 'Jane Doe', email: 'jane@example.test', cv: 3, re: 1, iat: now, exp: now + 3600, chk: now, ...overrides }

  return `__Host-labelmerge_session=${await seal(SECRET, 'session.v1', session)}`
}

async function signIn(): Promise<{ response: Response, cookie: string | undefined }> {
  const start = await call('/auth/login?return=/lists')
  const flow = cookiesFrom(start)['__Host-labelmerge_signin']
  const state = new URL(start.headers.get('Location')!).searchParams.get('state')!
  const response = await call(`/auth/callback?code=good&state=${state}&iss=${encodeURIComponent(ISSUER)}`, { cookie: `__Host-labelmerge_signin=${flow}` })
  const session = cookiesFrom(response)['__Host-labelmerge_session']

  return { response, cookie: session ? `__Host-labelmerge_session=${session}` : undefined }
}

describe('sign-in', () => {
  it('starts an authorization-code flow with S256 PKCE and a short-lived, host-only cookie', async () => {
    const response = await call('/auth/login')
    expect(response.status).toBe(303)
    const location = new URL(response.headers.get('Location')!)
    expect(location.origin + location.pathname).toBe(`${ISSUER}/oauth/authorize`)
    expect(location.searchParams.get('code_challenge_method')).toBe('S256')
    expect(location.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(location.searchParams.get('redirect_uri')).toBe(`${APP}/auth/callback`)
    expect(response.headers.getSetCookie()[0]).toMatch(/^__Host-labelmerge_signin=.+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/)
  })

  it('signs in and returns to the requested page', async () => {
    const { response, cookie } = await signIn()
    expect(response.headers.get('Location')).toBe('/lists')
    expect(cookie).toBeDefined()
    const me = await (await call('/api/me', { cookie })).json()
    expect(me).toEqual({ signInAvailable: true, user: { name: 'Jane Doe', email: 'jane@example.test' } })
  })

  it.each([
    ['a different state', (state: string) => `code=good&state=${state}x&iss=${encodeURIComponent(ISSUER)}`],
    ['no issuer', (state: string) => `code=good&state=${state}`],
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

  it('asks again once the answer is stale and refreshes the cookie', async () => {
    const response = await call('/api/me', { cookie: await sessionFor({ chk: Math.floor(Date.now() / 1000) - STATUS_FRESHNESS_SECONDS }) })
    expect(provider.calls).toEqual(['POST /api/reconciliation/identity-status'])
    expect(cookiesFrom(response)['__Host-labelmerge_session']).toBeTruthy()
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
    const response = await call('/api/lists', { method: 'POST', cookie: await sessionFor(), body: JSON.stringify({ name: 'x', addresses: '', settings: {} }) })
    expect(response.status).toBe(401)
    expect(provider.calls).toEqual(['POST /api/reconciliation/identity-status'])
  })

  it('ignores a session cookie signed with another key or for another purpose', async () => {
    const now = Math.floor(Date.now() / 1000)
    const forged = await seal('another-secret-that-is-also-long-enough-000000', 'session.v1', { sub: '42', name: '', email: '', cv: 3, re: 1, iat: now, exp: now + 60, chk: now })
    const reused = await seal(SECRET, 'signin.v1', { sub: '42', name: '', email: '', cv: 3, re: 1, iat: now, exp: now + 60, chk: now })
    for (const value of [forged, reused]) {
      expect((await call('/api/lists', { cookie: `__Host-labelmerge_session=${value}` })).status).toBe(401)
    }
  })
})

describe('saved lists', () => {
  const list = { name: '  Holiday   cards ', addresses: 'Jane\n1 Main', settings: { sheet: '5160', fontSize: 99, copies: 2 } }

  it('creates, reads, updates and deletes a list, normalizing what it stores', async () => {
    const cookie = await sessionFor()
    const created = await call('/api/lists', { method: 'POST', cookie, body: JSON.stringify(list) })
    expect(created.status).toBe(201)
    const { list: saved } = await created.json() as { list: { id: string, name: string, version: number, settings: { fontSize: number, sheet: string, copies: number } } }
    expect(saved).toMatchObject({ name: 'Holiday cards', version: 1, settings: { sheet: '5160', fontSize: 14, copies: 2 } })

    const index = await (await call('/api/lists', { cookie })).json() as { lists: { id: string }[] }
    expect(index.lists.map((item) => item.id)).toEqual([saved.id])

    const updated = await call(`/api/lists/${saved.id}`, { method: 'PUT', cookie, body: JSON.stringify({ ...list, name: 'Renamed', version: 1 }) })
    expect(await updated.json()).toMatchObject({ list: { name: 'Renamed', version: 2 } })

    const stale = await call(`/api/lists/${saved.id}`, { method: 'PUT', cookie, body: JSON.stringify({ ...list, version: 1 }) })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ error: 'conflict', list: { name: 'Renamed', version: 2 } })

    expect((await call(`/api/lists/${saved.id}`, { method: 'DELETE', cookie })).status).toBe(204)
    expect((await call(`/api/lists/${saved.id}`, { cookie })).status).toBe(404)
  })

  it('keeps each person\'s lists to themselves', async () => {
    const created = await call('/api/lists', { method: 'POST', cookie: await sessionFor(), body: JSON.stringify(list) })
    const { list: saved } = await created.json() as { list: { id: string } }
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const other = await sessionFor({ sub: '7', cv: 1 })
    expect((await call(`/api/lists/${saved.id}`, { cookie: other })).status).toBe(404)
    expect((await call(`/api/lists/${saved.id}`, { method: 'PUT', cookie: other, body: JSON.stringify({ ...list, version: 1 }) })).status).toBe(404)
    expect((await call(`/api/lists/${saved.id}`, { method: 'DELETE', cookie: other })).status).toBe(404)
    expect(await (await call('/api/lists', { cookie: other })).json()).toEqual({ lists: [] })
  })

  it('refuses unauthenticated, cross-site and malformed requests', async () => {
    const cookie = await sessionFor()
    expect((await call('/api/lists')).status).toBe(401)
    expect((await call('/api/lists', { method: 'POST', cookie, headers: { Origin: 'https://evil.test' }, body: JSON.stringify(list) })).status).toBe(403)
    expect((await call('/api/lists', { method: 'POST', cookie, body: JSON.stringify({ ...list, name: ' ' }) })).status).toBe(422)
    expect((await call('/api/lists', { method: 'POST', cookie, body: JSON.stringify({ ...list, addresses: 'x'.repeat(200_001) }) })).status).toBe(422)
    expect((await call('/api/lists', { method: 'POST', cookie, body: '{' })).status).toBe(422)
  })

  it('serves static assets for everything else', async () => {
    expect(await (await call('/')).text()).toBe('asset')
  })
})

describe('provider deletions', () => {
  it('deletes the person\'s lists before acknowledging, and leaves others alone', async () => {
    await call('/api/lists', { method: 'POST', cookie: await sessionFor(), body: JSON.stringify({ name: 'a', addresses: '', settings: {} }) })
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const other = await sessionFor({ sub: '7', cv: 1 })
    await call('/api/lists', { method: 'POST', cookie: other, body: JSON.stringify({ name: 'b', addresses: '', settings: {} }) })

    provider.tombstones = [{ id: 't-1', subject: '42' }]
    expect(await reconcileTombstones(env)).toEqual({ deleted: 1, failed: 0 })
    expect(provider.acknowledged).toEqual(['t-1'])
    const remaining = await env.DB.prepare('SELECT subject FROM address_lists').all<{ subject: string }>()
    expect(remaining.results.map((row) => row.subject)).toEqual(['7'])
  })

  it('does not acknowledge a deletion that failed here', async () => {
    provider.tombstones = [{ id: 't-2', subject: '42' }]
    env = { ...env, DB: { prepare: () => ({ bind: () => ({ run: async () => { throw new Error('db down') } }) }) } as unknown as D1Database }
    expect(await reconcileTombstones(env)).toEqual({ deleted: 0, failed: 1 })
    expect(provider.acknowledged).toEqual([])
  })
})
