import { base64url, fromBase64url } from './crypto'
import type { Env } from './env'
import { BadRequest, error, json, readJson } from './http'

const encoder = new TextEncoder()
const keyPattern = /^shippo_(live|test)_[A-Za-z0-9_-]{16,200}$/
const idPattern = /^[a-f0-9]{32}$/
type Connection = { iv: string, ciphertext: string, mode: 'test' | 'live' }
type Transaction = { object_id?: unknown, status?: unknown, object_created?: unknown, tracking_number?: unknown, label_url?: unknown, label_file_type?: unknown }

export function canConnectShippo(env: Env, subject: string): boolean {
  return !!subject && env.SHIPPO_OWNER_SUBJECT === subject && fromBase64url(env.SHIPPO_ENCRYPTION_KEY ?? '')?.length === 32
}

async function encryptionKey(env: Env) {
  return crypto.subtle.importKey('raw', new Uint8Array(fromBase64url(env.SHIPPO_ENCRYPTION_KEY!)!), 'AES-GCM', false, ['encrypt', 'decrypt'])
}

function parameters(env: Env, subject: string, iv: Uint8Array, mode: string) {
  const additionalData = encoder.encode(JSON.stringify(['shippo.v1', env.APP_URL, env.OAUTH_ISSUER, subject, mode]))
  return { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData }
}

async function save(env: Env, subject: string, token: string, mode: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = await crypto.subtle.encrypt(parameters(env, subject, iv, mode), await encryptionKey(env), encoder.encode(token))
  await env.DB.prepare('INSERT INTO shippo_connections (owner_subject, iv, ciphertext, mode) VALUES (?, ?, ?, ?) ON CONFLICT(owner_subject) DO UPDATE SET iv = excluded.iv, ciphertext = excluded.ciphertext, mode = excluded.mode')
    .bind(subject, base64url(iv), base64url(new Uint8Array(sealed)), mode).run()
}

async function unlock(env: Env, subject: string, row: Connection) {
  try {
    const plain = await crypto.subtle.decrypt(parameters(env, subject, fromBase64url(row.iv)!, row.mode),
      await encryptionKey(env), new Uint8Array(fromBase64url(row.ciphertext)!))
    return new TextDecoder().decode(plain)
  } catch {
    throw new BadRequest('reconnect', 'This key cannot be opened. Replace it or disconnect Shippo.', 409)
  }
}

/** Keep error bodies, redirect targets, signed URLs and credentials out of logs and client errors. */
async function get(url: string, limit: number, token?: string) {
  const response = await fetch(url, {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000), cache: 'no-store',
    headers: token ? { Authorization: `ShippoToken ${token}`, 'Shippo-API-Version': '2018-02-08', Accept: 'application/json' } : {},
  })
  if (response.status === 429) throw new BadRequest('shippo_limited', 'Shippo is busy. Try again later.', 429)
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    if (token && [401, 403].includes(response.status)) throw new BadRequest('key_refused', 'Shippo refused this key. Check your API settings.')
    throw new BadRequest('unavailable', token ? 'Shippo could not return these labels.' : 'This label file has expired or is unavailable.', 502)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw new BadRequest('too_large', 'The Shippo response exceeds the size limit.', 413)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

async function transactions(token: string, suffix: string) {
  const bytes = await get(`https://api.goshippo.com/transactions/${suffix}`, 2_000_000, token)
  return JSON.parse(new TextDecoder().decode(bytes))
}

function fileOf(row: Transaction) {
  if (typeof row.label_url !== 'string' || !row.label_url) return null
  let url: URL
  try {
    url = new URL(row.label_url)
  } catch {
    return null
  }
  if (url.origin !== 'https://deliver.goshippo.com' || url.username || url.password || url.hash) return null
  const ext = url.pathname.split('.').pop()?.toUpperCase()
  const type = String(row.label_file_type || ext).toUpperCase()
  const format = /^ZPL(?:II|2)?$/.test(type) ? 'zpl' : /^PDF(?:_|$)/.test(type) ? 'pdf' : /^PNG(?:_|$)/.test(type) ? 'png' : null
  return format ? { url, format } : null
}

async function list(token: string, page: number) {
  const result = await transactions(token, `?page=${page}&results=20`) as { results: Transaction[], next: unknown }
  if (!Array.isArray(result.results)) throw new Error()
  const labels = result.results.flatMap((row) => {
    if (row.status !== 'SUCCESS' || typeof row.object_id !== 'string' || !idPattern.test(row.object_id)) return []
    return [{
      id: row.object_id, format: fileOf(row)?.format ?? null,
      date: typeof row.object_created === 'string' && /^\d{4}-\d\d-\d\d/.test(row.object_created) ? row.object_created.slice(0, 10) : null,
      tracking: typeof row.tracking_number === 'string' && /^[a-zA-Z0-9 -]{1,64}$/.test(row.tracking_number) ? row.tracking_number : null,
    }]
  })
  return { labels, hasNext: Boolean(result.next) }
}

async function download(token: string, id: string) {
  // A new transaction lookup obtains a fresh link using this owner's credentials.
  const row = await transactions(token, id) as Transaction
  const file = fileOf(row)
  if (row.object_id !== id || row.status !== 'SUCCESS' || !file) return error(404, 'no_file', 'No supported file is available for that label.')
  const expires = file.url.searchParams.get('Expires')
  if (expires && Number(expires) <= Date.now() / 1000) return error(410, 'expired', 'This label has expired at Shippo.')
  const bytes = await get(file.url.href, 5_000_000)
  const valid = file.format === 'pdf' ? new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-'
    : file.format === 'png' ? [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)
      : /\^XA[\s\S]*\^XZ/.test(new TextDecoder().decode(bytes))
  if (!valid) return error(422, 'bad_file', 'Shippo returned an unreadable label.')
  return new Response(bytes, { headers: {
    'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="label.${file.format}"`,
    'Cache-Control': 'private, no-store', 'X-Label-Format': file.format,
  } })
}

/** Local CLI only. Never persist credentials or return provider data beyond counts and file type. */
export async function probeShippo(token: string) {
  if (keyPattern.exec(token)?.[1] !== 'test') return { status: 'test_key_required' }
  try {
    const { labels } = await list(token, 1)
    const supported = labels.filter(({ format }) => format !== null)
    const counts = { successful: labels.length, supported: supported.length }
    const first = supported[0]
    if (!first) return { status: 'listed_only', ...counts }
    const file = await download(token, first.id)
    await file.body?.cancel()
    if (!file.ok || file.headers.get('X-Label-Format') !== first.format) return { status: 'download_failed' }
    return { status: 'verified', ...counts, format: first.format }
  } catch (cause) {
    if (cause instanceof BadRequest && cause.code === 'key_refused') return { status: 'key_refused' }
    return { status: 'request_failed' }
  }
}

export async function shippo(request: Request, env: Env, subject: string) {
  if (!canConnectShippo(env, subject)) return error(404, 'not_found', 'Not found.')
  const { pathname, searchParams } = new URL(request.url)
  const settings = pathname === '/api/shippo'
  const id = /^\/api\/shippo\/labels\/([a-f0-9]{32})$/.exec(pathname)?.[1]
  const { method } = request
  try {
    if (settings && method === 'DELETE') {
      await env.DB.prepare('DELETE FROM shippo_connections WHERE owner_subject = ?').bind(subject).run()
      return new Response(null, { status: 204 })
    }
    if (settings && method === 'PUT') {
      const body = await readJson(request) as { token?: unknown } | null
      const token = typeof body?.token === 'string' ? body.token.trim() : ''
      const mode = keyPattern.exec(token)?.[1]
      if (!mode) return error(422, 'invalid_key', 'Enter a Shippo live or test API key.')
      const first = await list(token, 1)
      await save(env, subject, token, mode)
      return json({ mode, ...first })
    }
    if (method !== 'GET') return error(405, 'method_not_allowed', 'Method not allowed.')
    const row = await env.DB.prepare('SELECT iv, ciphertext, mode FROM shippo_connections WHERE owner_subject = ?').bind(subject).first<Connection>()
    if (settings) return json({ mode: row?.mode ?? null })
    if (!row) return error(409, 'disconnected', 'Connect Shippo first.')
    const token = await unlock(env, subject, row)
    if (id) return await download(token, id)
    if (pathname !== '/api/shippo/labels') return error(404, 'not_found', 'Not found.')
    const page = searchParams.get('page') ?? '1'
    if (!/^[1-9]\d{0,3}$/.test(page)) return error(422, 'invalid_page', 'Choose a valid page.')
    return json(await list(token, Number(page)))
  } catch (cause) {
    if (cause instanceof BadRequest) throw cause
    return error(502, 'shippo_unavailable', 'Could not complete this Shippo request. Try again later.')
  }
}
