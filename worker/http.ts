/** Mirrors public/_headers, which covers the static assets the Worker never sees. */
const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
}

export function withSecurityHeaders(response: Response): Response {
  const result = new Response(response.body, response)
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    // Keep the tighter policies of consent and navigation pages.
    if (name === 'Referrer-Policy' && result.headers.get(name) === 'no-referrer') continue
    if (name !== 'Content-Security-Policy' || !result.headers.has(name)) {
      result.headers.set(name, value)
    }
  }
  if (!result.headers.has('Cache-Control')) {
    result.headers.set('Cache-Control', 'private, no-store')
  }

  return result
}

export function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  const response = Response.json(body, { status, headers })
  response.headers.set('Cache-Control', 'private, no-store')

  return response
}

export function error(status: number, code: string, message: string, headers: HeadersInit = {}): Response {
  return json({ error: code, message }, status, headers)
}

export function rateLimited(): Response {
  return error(429, 'rate_limited', 'Too many requests. Try again in a minute.', { 'Retry-After': '60' })
}

export function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, 'Cache-Control': 'private, no-store' })
  for (const cookie of cookies) {
    headers.append('Set-Cookie', cookie)
  }

  return new Response(null, { status: 303, headers })
}

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)

// Chromium enforces form-action across redirects. Finish the POST here, then navigate
// with a fresh GET to a trusted web URL. The link also works with auto-refresh disabled.
export function navigate(url: URL, headers: Headers, title: string, link: string): Response {
  headers.set('Referrer-Policy', 'no-referrer')
  headers.delete('Location')
  headers.set('Content-Type', 'text/html; charset=utf-8')
  headers.set('Cache-Control', 'no-store')
  headers.set('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
  const target = escapeHtml(url.href)

  return new Response(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="refresh" content="0;url=${target}">
<title>${escapeHtml(title)}</title>
<p><a href="${target}" rel="noreferrer">${escapeHtml(link)}</a></p>
</html>`, { headers })
}

export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('Cookie')
  if (!header) {
    return undefined
  }
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index !== -1 && part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim()
    }
  }

  return undefined
}

/** `__Host-` cookies: Secure, Path=/, no Domain, so no sibling subdomain can set or read them. */
export function cookie(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`
}

export function clearCookie(name: string): string {
  return cookie(name, '', 0)
}

/**
 * A state-changing request must come from this site's own pages. Browsers send `Origin` on every
 * non-GET fetch and form post; `Sec-Fetch-Site` covers the rest. Together with SameSite=Lax
 * cookies this refuses cross-site requests.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin')
  if (origin !== null) {
    return origin === new URL(request.url).origin
  }

  return request.headers.get('Sec-Fetch-Site') === 'same-origin'
}

/** A same-site path to return to after sign-in; anything else becomes `/`. */
export function safeReturnPath(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\') || /[\u0000-\u001f]/.test(value)) {
    return '/'
  }

  return value.length > 512 ? '/' : value
}

export const MAX_BODY_BYTES = 1536 * 1024

export async function readJson(request: Request): Promise<unknown> {
  if (!(request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
    throw new BadRequest('unsupported_media_type', 'Send JSON.', 415)
  }
  const declared = Number(request.headers.get('Content-Length') ?? '0')
  if (declared > MAX_BODY_BYTES) {
    throw new BadRequest('too_large', 'The request is too large.', 413)
  }
  // Content-Length can be absent, so count the bytes too and stop reading once past the cap.
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      throw new BadRequest('too_large', 'The request is too large.', 413)
    }
    text += decoder.decode(chunk, { stream: true })
  }
  text += decoder.decode()
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new BadRequest('invalid_json', 'The request is not valid JSON.')
  }
}

export class BadRequest extends Error {
  constructor(readonly code: string, message: string, readonly status = 422) {
    super(message)
  }
}
