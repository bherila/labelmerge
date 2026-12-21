import { AuthorizationError, CimdFetchError, type ConsentDescription, type OAuthHelpers, type OAuthProviderOptions, OAuthError, getOAuthApi } from '@cloudflare/workers-oauth-provider'

import { type Env, providerConfig } from './env'
import { error } from './http'
import { identityStatus } from './provider'
import { authenticate } from './session'

/**
 * Agent access (MCP) uses OAuth served by this Worker: the identity provider only signs people
 * in, as for the website. Codes, grants, tokens and registered clients live in the OAUTH_KV
 * namespace, stored hashed by the library. KV writes are a scarce resource on the free plan, so
 * access tokens last a few hours (fewer refreshes) and anonymous OAuth traffic is rate-limited.
 */

export const MCP_PATH = '/api/v1/mcp'

/** What each permission lets an assistant do, in the words the consent page shows. */
export const SCOPES = {
  'lists:read': 'See your lists, the lists shared with you, and who you shared yours with',
  'lists:write': 'Create, import, change, copy and delete your lists',
  'lists:share': 'Share your lists with other people, change their access, or remove it',
} as const

export type Scope = keyof typeof SCOPES
export const BASE_SCOPE: Scope = 'lists:read'
const ALL_SCOPES = Object.keys(SCOPES) as Scope[]

export function isScope(value: string): value is Scope {
  return Object.hasOwn(SCOPES, value)
}

/** Stored (encrypted) with each grant and handed to the MCP handler as `ctx.props`. */
export interface AgentProps {
  sub: string
  email: string
  ev: boolean
  cv: number
  re: number
}

export type OAuthEnv = Env & { OAUTH_PROVIDER: OAuthHelpers }

const HOUR = 3600
const DAY = 24 * HOUR

export function appOrigin(env: Env): string {
  return new URL(env.APP_URL).origin
}

type Handlers = Pick<OAuthProviderOptions<Env>, 'apiHandler' | 'defaultHandler'>

export function oauthOptions(env: Env, handlers: Handlers): OAuthProviderOptions<Env> {
  const origin = appOrigin(env)

  return {
    ...handlers,
    apiRoute: MCP_PATH,
    authorizeEndpoint: '/oauth/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    scopesSupported: ALL_SCOPES,
    requiredScopes: [BASE_SCOPE],
    resourceMetadata: { resource: `${origin}${MCP_PATH}`, authorization_servers: [origin], resource_name: 'labelmerge' },
    clientIdMetadataDocumentEnabled: true,
    accessTokenTTL: 4 * HOUR,
    // A connection lives while it is used and ends after 30 idle days.
    refreshTokenTTL: 30 * DAY,
    refreshTokenIdleTTL: 30 * DAY,
    tokenExchangeCallback: async ({ grantType, props }) => {
      if (grantType === 'refresh_token') {
        await recheckIdentity(env, props as AgentProps)
      }
    },
    onError: ({ code, description, status }) => {
      if (status >= 500) {
        console.error('oauth error', code, description)
      }
    },
  }
}

/** The person behind a connection must still be the same, active account at the provider. */
async function recheckIdentity(env: Env, props: AgentProps): Promise<void> {
  const config = providerConfig(env)
  if (!config) {
    throw new OAuthError('invalid_grant', { description: 'Sign-in is not configured on this site.' })
  }
  let status
  try {
    status = await identityStatus(config, props.sub)
  } catch {
    throw new OAuthError('temporarily_unavailable', { description: 'The sign-in service cannot be reached right now.', statusCode: 503 })
  }
  if (!status.active || status.subject !== props.sub || status.credentialVersion !== props.cv || status.recoveryEpoch > props.re) {
    // invalid_grant also revokes the grant.
    throw new OAuthError('invalid_grant', { description: 'This account must connect again.' })
  }
}

/** Ends every agent connection a person has, when the provider deletes them. */
export async function revokeAllGrants(env: Env, subject: string): Promise<void> {
  // The helpers never call the handlers; the options only need to describe the same server.
  const unused = { fetch: () => new Response(null, { status: 404 }) }
  const helpers = getOAuthApi(oauthOptions(env, { apiHandler: unused, defaultHandler: unused }), env)
  let cursor: string | undefined
  do {
    const page = await helpers.listUserGrants(subject, { cursor })
    for (const grant of page.items) {
      await helpers.revokeGrant(grant.id, subject)
    }
    cursor = page.cursor
  } while (cursor)
}

const escape = (value: string) => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)

function page(title: string, body: string, status = 200, headers = new Headers()): Response {
  headers.set('Content-Type', 'text/html; charset=utf-8')
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escape(title)} · labelmerge</title>
<link rel="stylesheet" href="/oauth.css">
<main>
<p class="brand">labelmerge</p>
${body}
</main>
</html>`

  return new Response(html, { status, headers })
}

function problem(message: string, status = 400): Response {
  return page('Cannot connect', `<h1>This connection cannot continue</h1><p>${escape(message)}</p><p><a href="/">Back to labelmerge</a></p>`, status)
}

function isWebCallback(url: URL): boolean {
  return url.protocol === 'http:' || url.protocol === 'https:'
}

// A web callback may itself redirect to a different site. Chromium applies the consent
// form's form-action to every redirect in that chain. Finish the POST here and start a
// separate navigation to the OAuth library's validated callback. Keep native app redirects.
function returnToClient(redirectTo: string, headers: Headers): Response {
  const url = new URL(redirectTo)
  if (!isWebCallback(url)) {
    headers.set('Location', redirectTo)
    return new Response(null, { status: 302, headers })
  }

  headers.delete('Location')
  headers.set('Content-Type', 'text/html; charset=utf-8')
  headers.set('Cache-Control', 'no-store')
  headers.set('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
  const target = escape(url.href)

  return new Response(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="refresh" content="0;url=${target}">
<title>Returning to your app</title>
<p><a href="${target}" rel="noreferrer">Continue to your app</a></p>
</html>`, { headers })
}

function consentPage(details: ConsentDescription, handle: string, requested: string[]): string {
  const name = escape(details.clientName || 'An app')
  const origin = details.clientDomain
    ? `It is published by <strong>${escape(details.clientDomain)}</strong>.`
    : 'It registered itself, so its name is not verified.'
  const wanted = new Set(requested.filter(isScope))
  // Nothing beyond the baseline asked for (as most assistants do): offer everything, ticked.
  const tickAll = [...wanted].every((scope) => scope === BASE_SCOPE)
  const choices = ALL_SCOPES.map((scope) => scope === BASE_SCOPE
    ? `<li><input type="hidden" name="scope" value="${scope}"><span class="always">Always</span> ${escape(SCOPES[scope])}</li>`
    : `<li><label><input type="checkbox" name="scope" value="${scope}"${tickAll || wanted.has(scope) ? ' checked' : ''}> ${escape(SCOPES[scope])}</label></li>`).join('\n')

  return `<h1>Allow ${name} to use your labelmerge lists?</h1>
<p>${origin} Access goes to <strong>${escape(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback ? '<p class="warning"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>' : ''}
<form method="post" action="/oauth/authorize">
<input type="hidden" name="handle" value="${escape(handle)}">
<ul class="scopes">
${choices}
</ul>
<p class="note">It acts as you, and sees only what you can. Disconnect it from the assistant at any time; unused connections end after 30 days.</p>
<p class="actions"><button name="decision" value="approve" class="primary">Allow</button> <button name="decision" value="deny">Deny</button></p>
</form>`
}

/** GET and POST /oauth/authorize: sign in with the site's own session, then ask for consent. */
export async function authorize(request: Request, env: OAuthEnv): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER
  const config = providerConfig(env)
  if (!config) {
    return problem('Sign-in is not configured on this site.', 503)
  }
  // Every authorization checks the account with the provider, as a write does on the website.
  const auth = await authenticate(request, env, config, true)
  if (auth.kind === 'limited') {
    const limited = problem('Too many requests. Try again in a minute.', 429)
    limited.headers.set('Retry-After', '60')

    return limited
  }
  if (auth.kind === 'unavailable') {
    return problem('The sign-in service cannot be reached right now. Try again in a minute.', 503)
  }
  const url = new URL(request.url)
  if (auth.kind === 'anonymous') {
    if (request.method !== 'GET') {
      return problem('Your sign-in ended. Start connecting again from your assistant.', 401)
    }
    const signIn = new Response(null, { status: 302, headers: { Location: `/auth/login?return=${encodeURIComponent(url.pathname + url.search)}` } })
    if (auth.setCookie) {
      signIn.headers.append('Set-Cookie', auth.setCookie)
    }

    return signIn
  }
  const session = auth.session
  // Check both requests: the sign-in can change after the consent page opens.
  if (session.canGrant !== true) {
    return problem('To connect an assistant, sign in again with a password, passkey or your organization’s sign-in service. Then restart the connection.', 403)
  }

  try {
    if (request.method === 'GET') {
      const parsed = await oauth.parseAuthRequest(request)
      const details = await oauth.describeConsent(parsed)
      const consent = await oauth.beginConsent(parsed)
      const callback = new URL(parsed.redirectUri)
      const formTarget = isWebCallback(callback) ? "'self'" : `'self' ${callback.protocol}`
      consent.headers.set('Content-Security-Policy', `default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action ${formTarget}`)
      if (auth.setCookie) {
        consent.headers.append('Set-Cookie', auth.setCookie)
      }

      return page(`Connect ${details.clientName || 'an app'}`, consentPage(details, consent.handle, parsed.scope), 200, consent.headers)
    }

    if (request.method !== 'POST') {
      return error(405, 'method_not_allowed', 'Method not allowed.')
    }
    const form = await request.formData().catch(() => null)
    if (!form) {
      return problem('The form was not understood. Start connecting again from your assistant.')
    }
    const handle = String(form.get('handle') ?? '')
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(request, handle)
      return returnToClient(denied.redirectTo, denied.headers)
    }
    const scope = [...new Set([BASE_SCOPE, ...form.getAll('scope').map(String).filter(isScope)])]
    const approved = await oauth.approveConsent(request, handle, { scope })
    const props: AgentProps = { sub: session.sub, email: session.email, ev: session.ev, cv: session.cv, re: session.re }
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: session.sub,
      metadata: { label: 'labelmerge' },
      scope: approved.request.scope,
      props,
    })

    return returnToClient(redirectTo, approved.headers)
  } catch (cause) {
    if (cause instanceof AuthorizationError && cause.redirectTo) {
      return request.method === 'POST' ? returnToClient(cause.redirectTo, new Headers()) : Response.redirect(cause.redirectTo, 302)
    }
    if (cause instanceof AuthorizationError) {
      return problem(cause.description ?? 'This request is not valid.')
    }
    if (cause instanceof CimdFetchError) {
      return problem('This app could not be verified: its published details could not be read.')
    }
    throw cause
  }
}

/** Anonymous OAuth endpoints (registration and tokens) count against a per-address limit. */
export async function overLimit(request: Request, env: Env): Promise<boolean> {
  const path = new URL(request.url).pathname
  if (path !== '/oauth/register' && path !== '/oauth/token') {
    return false
  }
  const key = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  const { success } = await env.OAUTH_LIMIT.limit({ key: `${path}:${key}` })

  return !success
}
