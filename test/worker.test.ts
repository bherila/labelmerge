import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { seal } from '../worker/crypto'
import { type Env, providerConfig } from '../worker/env'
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
    identity: { sub: '42', name: 'Jane Doe', email: 'jane@example.test', email_verified: true, credential_version: 3, recovery_epoch: 1 },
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
  const session: Session = { sub: '42', name: 'Jane Doe', email: 'jane@example.test', ev: true, cv: 3, re: 1, iat: now, exp: now + 3600, chk: now, ...overrides }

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
    expect(me).toEqual({ signInAvailable: true, user: { subject: '42', name: 'Jane Doe', email: 'jane@example.test' } })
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

  it('accepts a callback without iss, as the provider sends none', async () => {
    const start = await call('/auth/login?return=/lists')
    const flow = cookiesFrom(start)['__Host-labelmerge_signin']
    const state = new URL(start.headers.get('Location')!).searchParams.get('state')!
    const response = await call(`/auth/callback?code=good&state=${state}`, { cookie: `__Host-labelmerge_signin=${flow}` })
    expect(response.headers.get('Location')).toBe('/lists')
    expect(cookiesFrom(response)['__Host-labelmerge_session']).toBeTruthy()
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
    const response = await call('/api/lists', { method: 'POST', cookie: await sessionFor(), body: JSON.stringify({ name: 'x', entries: [] }) })
    expect(response.status).toBe(401)
    expect(provider.calls).toEqual(['POST /api/reconciliation/identity-status'])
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

describe('provider deletions', () => {
  it('removes the person\'s lists, memberships and name before acknowledging, and leaves others alone', async () => {
    const mine = await createList(await sessionFor())
    provider.status = { contract_version: 1, active: true, subject: '7', credential_version: 1, recovery_epoch: 1 }
    const theirs = await createList(await sessionFor({ sub: '7', cv: 1 }))
    await share(theirs.id, '42', 'editor')
    await env.DB.prepare("INSERT INTO people (subject, name, email, email_verified, last_seen_at) VALUES ('42', 'Jane', 'jane@example.test', 1, 'now')").run()

    provider.tombstones = [{ id: 't-1', subject: '42' }]
    expect(await reconcileTombstones(env)).toEqual({ deleted: 1, failed: 0 })
    expect(provider.acknowledged).toEqual(['t-1'])
    const state = await env.DB.prepare(`SELECT (SELECT group_concat(id) FROM lists) AS lists, (SELECT COUNT(*) FROM list_members) AS members,
      (SELECT COUNT(*) FROM people) AS people`).first()
    expect(state).toEqual({ lists: theirs.id, members: 0, people: 0 })
    expect(mine.id).not.toBe(theirs.id)
  })

  it('does not acknowledge a deletion that failed here', async () => {
    provider.tombstones = [{ id: 't-2', subject: '42' }]
    env = { ...env, DB: { batch: async () => { throw new Error('db down') }, prepare: () => ({ bind: () => ({}) }) } as unknown as D1Database }
    expect(await reconcileTombstones(env)).toEqual({ deleted: 0, failed: 1 })
    expect(provider.acknowledged).toEqual([])
  })
})
