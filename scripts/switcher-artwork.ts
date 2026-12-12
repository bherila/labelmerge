import { createHash } from 'node:crypto'

/** Build trusted deployment artwork without fetching remote URLs or publishing the directory. */
export function switcherArtwork(input?: string) {
  const files = new Map<string, Buffer>()
  const manifest: Record<string, { key: string, src?: string }> = {}
  if (!input) return { manifest, files }

  try {
    const entries: unknown = JSON.parse(input)
    if (!Array.isArray(entries)) throw new Error()
    for (const { key, url, png } of entries) {
      if (typeof key !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(key) || typeof url !== 'string') throw new Error()
      const target = new URL(url)
      if (target.protocol !== 'https:' || target.username || target.password || target.href in manifest) throw new Error()
      if (png === null) {
        manifest[target.href] = { key }
        continue
      }
      if (typeof png !== 'string') throw new Error()
      const bytes = Buffer.from(png, 'base64')
      if (bytes.toString('base64') !== png || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
        || bytes.subarray(-8).toString('hex') !== '49454e44ae426082') throw new Error()
      const digest = createHash('sha256').update(bytes).digest('hex')
      const file = 'assets/' + digest + '.png'
      files.set(file, bytes)
      manifest[target.href] = { key, src: '/' + file }
    }
  } catch {
    // A parser error can echo private deployment configuration into the build log.
    throw new Error('Invalid switcher artwork configuration')
  }
  return { manifest, files }
}
