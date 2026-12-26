const encoder = new TextEncoder()
const decoder = new TextDecoder()

export function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) {
    return null
  }
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4))

    return Uint8Array.from(binary, (character) => character.charCodeAt(0))
  } catch {
    return null
  }
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)))
}

export async function sha256base64url(value: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))
}

const keys = new Map<string, Promise<CryptoKey>>()

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret)
  if (!key) {
    key = crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
    keys.set(secret, key)
  }

  return key
}

/**
 * `payload.signature`, where the MAC also covers `purpose`, so a value signed for one use (the
 * sign-in flow) is never accepted for another (the session).
 */
export async function seal(secret: string, purpose: string, value: unknown): Promise<string> {
  const payload = base64url(encoder.encode(JSON.stringify(value)))
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(`${purpose}.${payload}`))

  return `${payload}.${base64url(new Uint8Array(signature))}`
}

export async function unseal(secret: string, purpose: string, sealed: string | undefined): Promise<unknown> {
  if (!sealed) {
    return null
  }
  const [payload, signature, extra] = sealed.split('.')
  if (!payload || !signature || extra !== undefined) {
    return null
  }
  const signatureBytes = fromBase64url(signature)
  const payloadBytes = fromBase64url(payload)
  if (!signatureBytes || !payloadBytes) {
    return null
  }
  const valid = await crypto.subtle.verify('HMAC', await hmacKey(secret), signatureBytes, encoder.encode(`${purpose}.${payload}`))
  if (!valid) {
    return null
  }
  try {
    return JSON.parse(decoder.decode(payloadBytes)) as unknown
  } catch {
    return null
  }
}

/** Compare two strings without an early exit on the first difference. */
export function safeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a)
  const right = encoder.encode(b)
  let difference = left.length ^ right.length
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  }

  return difference === 0
}
