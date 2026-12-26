/**
 * Bindings and vars come from `wrangler types` (worker/worker-configuration.d.ts); the secrets
 * below are set with `wrangler secret put` and are optional so a fork without them still serves
 * the tool, just without sign-in.
 */
export type Env = Omit<Cloudflare.Env, 'APP_URL'> & {
  APP_URL: string
  /** The identity provider's exact issuer (its origin). A secret, so the repository names no provider. */
  OAUTH_ISSUER?: string
  OAUTH_CLIENT_ID?: string
  OAUTH_CLIENT_SECRET?: string
  /** At least 32 random characters. Signs the session and sign-in cookies. */
  SESSION_SECRET?: string
  /** Personal integration. Both secrets are required. The encryption key is 32 random bytes in base64url. */
  SHIPPO_OWNER_SUBJECT?: string
  SHIPPO_ENCRYPTION_KEY?: string
  /**
   * The RS256 private key (PKCS #8 PEM) that signs actor assertions for the provider's
   * application-requested invitations, and the key id the provider pinned its public half under.
   * Without both, owners can share lists but labelmerge sends no invitations.
   */
  INVITATION_PRIVATE_KEY?: string
  INVITATION_KEY_ID?: string
}

export interface InvitationConfig extends ProviderConfig {
  privateKey: string
  keyId: string
}

/** Invitations are offered only when sign-in works and both invitation secrets are set. */
export function invitationConfig(env: Env): InvitationConfig | null {
  const provider = providerConfig(env)
  const privateKey = env.INVITATION_PRIVATE_KEY?.trim() ?? ''
  const keyId = env.INVITATION_KEY_ID?.trim() ?? ''
  if (!provider || !privateKey.startsWith('-----BEGIN PRIVATE KEY-----') || keyId === '') {
    return null
  }

  return { ...provider, privateKey, keyId }
}

export interface ProviderConfig {
  issuer: string
  clientId: string
  clientSecret: string
  redirectUri: string
}

/** Sign-in is offered only when every setting it needs is present and well formed. */
export function providerConfig(env: Env): ProviderConfig | null {
  const { OAUTH_ISSUER: issuer, OAUTH_CLIENT_ID: clientId, OAUTH_CLIENT_SECRET: clientSecret } = env
  if (!issuer || !clientId || !clientSecret || !sessionSecret(env)) {
    return null
  }

  const parsed = URL.parse(issuer)
  const app = URL.parse(env.APP_URL)
  if (!parsed || !app || app.username || app.password || (app.protocol !== 'https:' && !isLoopback(app))) {
    return null
  }
  // A standalone issuer is a bare HTTPS origin; refuse anything else rather than guess. Plain
  // HTTP is accepted only from a loopback provider while the app itself runs on loopback, for
  // `pnpm dev` with scripts/dev-provider.mjs.
  const secure = parsed.protocol === 'https:' || (isLoopback(parsed) && isLoopback(app))
  if (!secure || parsed.origin !== issuer.replace(/\/$/, '')) {
    return null
  }

  return { issuer: parsed.origin, clientId, clientSecret, redirectUri: new URL('/auth/callback', app).toString() }
}

function isLoopback(url: URL): boolean {
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

export function sessionSecret(env: Env): string | null {
  const secret = env.SESSION_SECRET ?? ''

  return secret.length >= 32 ? secret : null
}
