import type { ProviderConfig } from './env'

const TIMEOUT_MS = 10_000
const SUBJECT = /^[A-Za-z0-9]{1,64}$/

export class ProviderError extends Error {}

function basic(config: ProviderConfig): string {
  // Client ids and secrets are URL-safe already, so form-encoding them first changes nothing.
  return `Basic ${btoa(`${config.clientId}:${config.clientSecret}`)}`
}

async function call(config: ProviderConfig, path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`${config.issuer}${path}`, { ...init, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (cause) {
    throw new ProviderError(`Provider request to ${path} failed`, { cause })
  }
}

async function jsonBody(response: Response, path: string): Promise<Record<string, unknown>> {
  if (!response.ok) {
    throw new ProviderError(`Provider answered ${response.status} for ${path}`)
  }
  const body = await response.json().catch(() => null)
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ProviderError(`Provider sent a malformed response for ${path}`)
  }

  return body as Record<string, unknown>
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** A legacy identity profile has no metadata route. A failed discovery is not an opt-out. */
export async function requiresResponseIssuer(config: ProviderConfig): Promise<boolean> {
  const path = '/.well-known/oauth-authorization-server'
  const response = await call(config, path, { headers: { Accept: 'application/json' } })
  if (response.status === 404) return false
  if (response.status !== 200) throw new ProviderError('Provider discovery failed')
  const metadata = await jsonBody(response, path)
  const advertised = metadata.authorization_response_iss_parameter_supported
  if (metadata.issuer !== config.issuer || (advertised !== undefined && typeof advertised !== 'boolean')) {
    throw new ProviderError('Invalid provider metadata')
  }

  return advertised === true
}

export function authorizeUrl(config: ProviderConfig, state: string, challenge: string): string {
  const url = new URL('/oauth/authorize', config.issuer)
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'identity:read',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString()

  return url.toString()
}

export async function exchangeCode(config: ProviderConfig, code: string, verifier: string): Promise<string> {
  const response = await call(config, '/oauth/token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basic(config) },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: config.redirectUri, code_verifier: verifier }),
  })
  const body = await jsonBody(response, '/oauth/token')
  if (typeof body.access_token !== 'string' || body.access_token === '' || String(body.token_type).toLowerCase() !== 'bearer') {
    throw new ProviderError('Token response has no bearer token')
  }

  return body.access_token
}

export interface ApplicationLink {
  key: string
  name: string
  url: string
}

/** Navigation is optional. Only keep display fields and valid destinations from sign-in. */
function applicationLinks(value: unknown): ApplicationLink[] {
  const links: ApplicationLink[] = []
  if (!Array.isArray(value)) return links
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const { key, name, url } = item
    if (typeof key !== 'string' || !key.trim() || typeof name !== 'string' || !name.trim() || typeof url !== 'string') continue
    let target: URL
    try {
      target = new URL(url)
    } catch {
      continue
    }
    if (target.protocol !== 'https:' || target.username || target.password) continue
    links.push({ key, name: name.trim(), url: target.href })
    if (links.length === 12) break
  }
  return links
}

export async function fetchArtwork(config: ProviderConfig, urls: string[]): Promise<unknown> {
  const path = '/api/reconciliation/application-artwork'
  const response = await call(config, path, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: basic(config) },
    body: JSON.stringify({ urls }),
  })

  return (await jsonBody(response, path)).artwork
}

// Only recognised combinations can authorize a new assistant connection. Missing or
// unfamiliar evidence still allows website sign-in, including email-only recovery.
function allowsAgentGrant(acr: unknown, amr: unknown): boolean {
  if (!Array.isArray(amr) || !amr.every((method) => typeof method === 'string')) return false
  const passkey = amr.length === 1 && (amr[0] === 'hwk' || amr[0] === 'swk')
  switch (acr) {
    case 'urn:auth-manager:acr:single':
      return passkey || (amr.length === 1 && (amr[0] === 'pwd' || amr[0] === 'fed'))
    case 'urn:auth-manager:acr:phishing-resistant':
      return passkey
    case 'urn:auth-manager:acr:mfa':
      return amr.includes('pwd') && amr.includes('otp')
    default:
      return false
  }
}

export interface ProviderIdentity {
  canGrant: boolean
  apps: ApplicationLink[]
  sub: string
  name: string
  email: string
  /** True only when the provider says this person proved they receive mail at `email`. */
  emailVerified: boolean
  credentialVersion: number
  recoveryEpoch: number
}

export async function fetchIdentity(config: ProviderConfig, accessToken: string): Promise<ProviderIdentity> {
  const response = await call(config, '/api/oauth/user', {
    headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` },
  })
  const body = await jsonBody(response, '/api/oauth/user')
  const { sub, credential_version: credentialVersion, recovery_epoch: recoveryEpoch } = body
  if (typeof sub !== 'string' || !SUBJECT.test(sub) || !isNonNegativeInteger(credentialVersion) || !isNonNegativeInteger(recoveryEpoch) || recoveryEpoch < 1) {
    throw new ProviderError('Identity response is missing its subject or generation')
  }
  // A provider "view as" session. This site does not offer one, so it is refused, never adopted.
  if ('impersonation' in body || 'act' in body) {
    throw new ProviderError('Impersonated sessions are not accepted')
  }

  return {
    sub,
    name: typeof body.name === 'string' ? body.name.slice(0, 200) : '',
    email: typeof body.email === 'string' ? body.email.slice(0, 320) : '',
    emailVerified: body.email_verified === true,
    apps: applicationLinks(body.apps),
    canGrant: allowsAgentGrant(body.acr, body.amr),
    credentialVersion,
    recoveryEpoch,
  }
}

export type IdentityStatus =
  | { active: true, subject: string, credentialVersion: number, recoveryEpoch: number }
  | { active: false, recoveryEpoch: number | null }

/** docs/identity-status.md on the provider: is this subject still active and granted to us? */
export async function identityStatus(config: ProviderConfig, subject: string): Promise<IdentityStatus> {
  const response = await call(config, '/api/reconciliation/identity-status', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: basic(config) },
    body: JSON.stringify({ subject }),
  })
  const body = await jsonBody(response, '/api/reconciliation/identity-status')
  if (body.contract_version !== 1) {
    throw new ProviderError('Unknown identity status contract')
  }
  const recoveryEpoch = isNonNegativeInteger(body.recovery_epoch) ? body.recovery_epoch : null
  if (body.active === true && typeof body.subject === 'string' && isNonNegativeInteger(body.credential_version) && recoveryEpoch !== null) {
    return { active: true, subject: body.subject, credentialVersion: body.credential_version, recoveryEpoch }
  }
  if (body.active === false) {
    return { active: false, recoveryEpoch }
  }

  throw new ProviderError('Malformed identity status')
}

/** Who signed in, with the credential generation and recovery epoch they signed in with. */
export interface SignedInAs {
  sub: string
  cv: number
  re: number
}

/** Whether the provider still vouches for a sign-in: same active account, not reset or restored since. */
export function stillVouched(status: IdentityStatus, person: SignedInAs): boolean {
  return status.active && status.subject === person.sub && status.credentialVersion === person.cv && status.recoveryEpoch <= person.re
}

/** docs/application-access-lists.md on the provider: ids of the links and codes of ours this person used. */
export async function codeRedemptions(config: ProviderConfig, subject: string): Promise<number[]> {
  const path = '/api/reconciliation/code-redemptions'
  const response = await call(config, `${path}?${new URLSearchParams({ subject, limit: '500' }).toString()}`, { headers: { Accept: 'application/json', Authorization: basic(config) } })
  const body = await jsonBody(response, path)
  if (body.contract_version !== 1 || !Array.isArray(body.redemptions)) {
    throw new ProviderError('Malformed code redemptions')
  }

  return body.redemptions.flatMap((item: unknown) => {
    const entry = item as Record<string, unknown> | null
    return entry && entry.subject === subject && isNonNegativeInteger(entry.code_id) ? [entry.code_id] : []
  })
}

export interface Tombstone {
  id: string
  subject: string
}

export interface TombstonePage {
  tombstones: Tombstone[]
  nextCursor: string | null
}

/** docs/identity-deletion.md on the provider: people deleted there whose data we must delete. */
export async function pendingTombstones(config: ProviderConfig, cursor: string | null): Promise<TombstonePage> {
  const query = new URLSearchParams({ limit: '100' })
  if (cursor !== null) {
    query.set('cursor', cursor)
  }
  const path = `/api/reconciliation/identity-tombstones?${query.toString()}`
  const body = await jsonBody(await call(config, path, { headers: { Accept: 'application/json', Authorization: basic(config) } }), '/api/reconciliation/identity-tombstones')
  if (body.contract_version !== 1 || !Array.isArray(body.data)) {
    throw new ProviderError('Malformed tombstone page')
  }
  const tombstones = body.data.flatMap((item: unknown) => {
    const entry = item as Record<string, unknown> | null
    return entry && typeof entry.id === 'string' && typeof entry.subject === 'string' ? [{ id: entry.id, subject: entry.subject }] : []
  })

  return { tombstones, nextCursor: body.has_more === true && typeof body.next_cursor === 'string' ? body.next_cursor : null }
}

export async function acknowledgeTombstone(config: ProviderConfig, id: string): Promise<void> {
  const path = `/api/reconciliation/identity-tombstones/${encodeURIComponent(id)}/acknowledgement`
  const response = await call(config, path, { method: 'PUT', headers: { Accept: 'application/json', Authorization: basic(config) } })
  if (!response.ok) {
    throw new ProviderError(`Provider answered ${response.status} to an acknowledgement`)
  }
}
