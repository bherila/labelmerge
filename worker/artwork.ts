import type { ProviderConfig } from './env'
import { error } from './http'
import { type ApplicationLink, fetchArtwork } from './provider'

type Tile = { key: string, src?: string }
type Artwork = Record<string, Tile>

const iconDigest = /^[a-f0-9]{64}$/
const maxBytes = 256 * 1024
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]

// Only individual registry entries are reusable. Never store a user's set of shortcuts,
// identity or cookies. Each request still needs a valid session and an exact URL match.
const tiles = new Map<string, { tile: Tile, expires: number }>()

export async function applicationArtwork(config: ProviderConfig, apps: ApplicationLink[]): Promise<Artwork> {
  const artwork: Artwork = {}
  const cacheKey = (url: string) => JSON.stringify([config.issuer, config.clientId, url])
  const missing = new Set<string>()
  for (const { url } of apps) {
    // Links in a signed session have already been validated and normalized at sign-in.
    if (!url.startsWith('https://')) continue
    const hit = tiles.get(cacheKey(url))
    if (hit && hit.expires > Date.now()) artwork[url] = hit.tile
    else missing.add(url)
  }
  if (missing.size === 0) return artwork

  try {
    const rows = await fetchArtwork(config, [...missing])
    if (!Array.isArray(rows)) return artwork
    for (const row of rows) {
      if (!row || !missing.has(row.url) || typeof row.key !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(row.key)) continue
      const tile: Tile = { key: row.key }
      if (row.digest !== null) {
        if (typeof row.digest !== 'string' || !iconDigest.test(row.digest)) continue
        tile.src = '/api/application-icons/' + row.digest + '.png'
      }
      artwork[row.url] = tile
      if (tiles.size >= 128) tiles.delete(tiles.keys().next().value!)
      tiles.set(cacheKey(row.url), { tile, expires: Date.now() + 300_000 })
    }
  } catch {
    // Providers without artwork support and temporary failures keep the built-in glyphs.
  }

  return artwork
}

/** Bound the decoded bytes, even when the upstream response omits Content-Length. */
async function readPng(response: Response, digest: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const type = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase()
  if (response.status !== 200 || type !== 'image/png' || !response.body
    || Number(response.headers.get('Content-Length')) > maxBytes) return null

  const reader = response.body.getReader()
  const buffer = new Uint8Array(maxBytes)
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.length > maxBytes) {
      await reader.cancel()
      return null
    }
    buffer.set(value, size)
    size += value.length
  }

  const bytes = buffer.subarray(0, size)
  if (!pngSignature.every((b, i) => bytes[i] === b)) return null
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') === digest ? bytes : null
}

export async function applicationIcon(config: ProviderConfig, digest: string): Promise<Response> {
  if (!iconDigest.test(digest)) return error(404, 'not_found', 'Not found.')
  try {
    const response = await fetch(config.issuer + '/api/application-icons/' + digest + '.png', {
      headers: { Accept: 'image/png' }, redirect: 'manual', signal: AbortSignal.timeout(5000),
    })
    const bytes = await readPng(response, digest)
    if (bytes) {
      return new Response(bytes, { headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=31536000, immutable',
      } })
    }
  } catch {
    // The switcher retains its fallback when the public image is unavailable.
  }
  return error(404, 'not_found', 'Not found.')
}
