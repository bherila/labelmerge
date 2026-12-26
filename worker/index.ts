import { OAuthProvider } from '@cloudflare/workers-oauth-provider'

import { applicationArtwork, applicationIcon } from './artwork'
import { callback, login, logout } from './auth'
import { type Env, invitationConfig, providerConfig } from './env'
import { BadRequest, error, isSameOrigin, json, rateLimited, readJson, withSecurityHeaders } from './http'
import { authorityResponse, pendingAddresses, revokeUnshared } from './invitations'
import * as labels from './labels'
import * as links from './links'
import * as lists from './lists'
import { mcpHandler } from './mcp'
import * as members from './members'
import { type OAuthEnv, authorize, oauthOptions, overLimit } from './oauth'
import { authenticate } from './session'
import { canConnectShippo, shippo } from './shippo'
import { pruneChanges } from './store'
import { reconcileTombstones } from './tombstones'

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const LIST_PATH = new RegExp(`^/api/lists/(${UUID})(/copy|/links(?:/(${UUID}))?|/members(?:/(${UUID})(/invitation)?)?)?$`)
const LABEL_PATH = new RegExp(`^/api/labels/(${UUID})$`)
const JOIN_PATH = /^\/api\/join\/([A-Za-z0-9-]{8,48})$/

function withCookie(response: Response, setCookie: string | null): Response {
  if (setCookie === null) {
    return response
  }
  const result = new Response(response.body, response)
  result.headers.append('Set-Cookie', setCookie)

  return result
}

async function api(request: Request, env: Env, path: string): Promise<Response> {
  const config = providerConfig(env)
  const method = request.method

  const icon = /^\/api\/application-icons\/([a-f0-9]{64})\.png$/.exec(path)
  if (method === 'GET' && config && icon) return applicationIcon(config, icon[1]!)

  if ((path === '/api/me' || path === '/api/application-artwork') && method === 'GET') {
    const auth = await authenticate(request, env, config)
    if (auth.kind === 'limited') {
      return rateLimited()
    }
    if (auth.kind === 'unavailable') {
      return error(503, 'provider_unavailable', 'The sign-in service cannot be reached right now.')
    }
    if (path === '/api/application-artwork') {
      if (!config || auth.kind !== 'user') {
        return withCookie(error(401, 'unauthenticated', 'Sign in to continue.'), auth.setCookie)
      }
      return withCookie(json({ artwork: await applicationArtwork(config, auth.session.apps ?? []) }), auth.setCookie)
    }
    const user = auth.kind === 'user' ? { subject: auth.session.sub, name: auth.session.name, email: auth.session.email } : null

    const switcher = auth.kind === 'user' && config
      ? { providerUrl: config.issuer, applications: auth.session.apps ?? [] }
      : undefined

    return withCookie(json({ signInAvailable: config !== null, user, switcher, ...(user && canConnectShippo(env, user.subject) ? { shippoAvailable: true } : {}) }), auth.setCookie)
  }

  const code = JOIN_PATH.exec(path)?.[1]
  if (code && method === 'GET') {
    // Open to anyone with the link, so limited by address like the other anonymous endpoints.
    const { success } = await env.OAUTH_LIMIT.limit({ key: `/api/join:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}` })
    return success ? links.lookup(env, code) : rateLimited()
  }

  const labelId = LABEL_PATH.exec(path)?.[1]
  const labelPath = path === '/api/labels' || labelId !== undefined
  const shippoPath = path === '/api/shippo' || path.startsWith('/api/shippo/')
  if (!shippoPath && !path.startsWith('/api/lists') && path !== '/api/invitations' && !labelPath && !code) {
    return error(404, 'not_found', 'Not found.')
  }

  const write = method !== 'GET'
  if (write && !isSameOrigin(request)) {
    return error(403, 'cross_origin', 'Cross-site request refused.')
  }
  const auth = await authenticate(request, env, config, write || shippoPath)
  if (auth.kind === 'limited') {
    return rateLimited()
  }
  if (auth.kind === 'unavailable') {
    return error(503, 'provider_unavailable', 'The sign-in service cannot be reached right now.')
  }
  if (auth.kind === 'anonymous') {
    return withCookie(error(401, 'unauthenticated', `Sign in to use saved ${labelPath ? 'labels' : 'lists'}.`), auth.setCookie)
  }
  const { sub: subject, email, ev } = auth.session
  const match = LIST_PATH.exec(path)
  const id = match?.[1]
  const action = match?.[2] && /^\/(?:members|links|copy)/.exec(match[2])?.[0]
  const linkId = match?.[3]
  const memberId = match?.[4]
  const invitation = match?.[5] === '/invitation'
  const invitations = invitationConfig(env)
  // Shares made to this person's verified address become theirs when they look at their lists.
  const claim = () => members.claimWaitingShares(env, auth.session)

  let response: Response
  if (shippoPath) {
    response = await shippo(request, env, subject)
  } else if (path === '/api/invitations') {
    response = method === 'GET' ? await authorityResponse(invitations, subject) : error(405, 'method_not_allowed', 'Method not allowed.')
  } else if (code) {
    response = method === 'POST' ? await links.join(env, auth.session, code) : error(405, 'method_not_allowed', 'Method not allowed.')
  } else if (path === '/api/labels' && method === 'GET') {
    response = await labels.index(env.DB, subject)
  } else if (path === '/api/labels' && method === 'POST') {
    const owner = request.headers.get('X-Label-Owner')
    if (owner !== null && owner !== encodeURIComponent(subject)) return error(409, 'account_changed', 'Your account changed. Reload before saving.')
    response = await labels.create(env.DB, subject, await readJson(request))
  } else if (labelId && method === 'GET') {
    response = await labels.show(env.DB, subject, labelId)
  } else if (labelId && method === 'PUT') {
    response = await labels.update(env.DB, subject, labelId, await readJson(request))
  } else if (labelId && method === 'DELETE') {
    response = await labels.destroy(env.DB, subject, labelId)
  } else if (path === '/api/lists' && method === 'GET') {
    await claim()
    response = await lists.index(env.DB, subject)
  } else if (path === '/api/lists' && method === 'POST') {
    response = await lists.create(env.DB, subject, await readJson(request))
  } else if (id && action === '/copy' && method === 'POST') {
    response = await lists.copy(env.DB, subject, id, await readJson(request))
  } else if (id && action === '/links' && !linkId && method === 'POST') {
    response = await links.make(env, subject, id, await readJson(request))
  } else if (id && linkId && method === 'DELETE') {
    response = await links.cancel(env, subject, id, linkId)
  } else if (id && action === '/members' && !memberId && method === 'POST') {
    response = await members.add(env.DB, subject, email, id, await readJson(request), invitations)
  } else if (id && memberId && invitation && method === 'POST') {
    response = await members.sendInvitation(env.DB, invitations, subject, id, memberId)
  } else if (id && memberId && !invitation && method === 'PATCH') {
    response = await members.update(env.DB, subject, id, memberId, await readJson(request))
  } else if (id && memberId && !invitation && method === 'DELETE') {
    response = await members.remove(env.DB, subject, id, memberId, invitations)
  } else if (id && !action && method === 'GET') {
    response = await lists.show(env.DB, subject, id)
    if (response.status === 404 && ev) {
      // Opened from a shared link before the list was claimed.
      await claim()
      response = await lists.show(env.DB, subject, id)
    }
  } else if (id && !action && method === 'PATCH') {
    response = await lists.update(env.DB, subject, id, await readJson(request))
  } else if (id && !action && method === 'DELETE') {
    const waiting = await pendingAddresses(env.DB, id)
    response = await lists.destroy(env.DB, subject, id)
    if (response.ok) {
      // Its pending shares went with it; so do invitations nobody else is waiting on.
      await revokeUnshared(env.DB, invitations, subject, waiting)
      await links.revokeEnded(env.DB, invitations, subject)
    }
  } else {
    response = path === '/api/lists' || labelPath || id ? error(405, 'method_not_allowed', 'Method not allowed.') : error(404, 'not_found', 'Not found.')
  }

  return withCookie(response, auth.setCookie)
}

async function route(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname

  try {
    if (path === '/oauth/authorize') {
      return await authorize(request, env as OAuthEnv)
    }
    if (path === '/auth/login' && request.method === 'GET') {
      return await login(request, env)
    }
    if (path === '/auth/callback' && request.method === 'GET') {
      return await callback(request, env)
    }
    if (path.startsWith('/api/')) {
      return await api(request, env, path)
    }
    if (path.startsWith('/auth/') || path.startsWith('/oauth/') || path.startsWith('/.well-known/')) {
      return error(404, 'not_found', 'Not found.')
    }
  } catch (cause) {
    if (cause instanceof BadRequest) {
      return error(cause.status, cause.code, cause.message)
    }
    console.error('request failed', cause instanceof Error ? cause.message : 'unknown')

    return error(500, 'server_error', 'Something went wrong.')
  }

  return env.ASSETS.fetch(request)
}

const site = { fetch: (request: Request, env: Env) => route(request, env) }

// The OAuth library answers its own endpoints (discovery, registration, token) and checks agent
// tokens on the MCP route; everything else, /oauth/authorize included, reaches `site`. One
// provider per configured origin, since its metadata names this site's URLs.
const providers = new Map<string, OAuthProvider<Env>>()

function providerFor(env: Env): OAuthProvider<Env> {
  let provider = providers.get(env.APP_URL)
  if (!provider) {
    provider = new OAuthProvider<Env>(oauthOptions(env, { apiHandler: mcpHandler, defaultHandler: site }))
    providers.set(env.APP_URL, provider)
  }

  return provider
}

export default {
  async fetch(request, env, context): Promise<Response> {
    // Invalid site configuration can prevent OAuth metadata initialization. Local
    // sign-out must still clear cookies in that case.
    if (request.method === 'POST' && new URL(request.url).pathname === '/auth/logout') {
      return withSecurityHeaders(logout(request, env))
    }
    if (await overLimit(request, env)) {
      return withSecurityHeaders(rateLimited())
    }

    return withSecurityHeaders(await providerFor(env).fetch(request, env, context))
  },

  async scheduled(_controller, env, context): Promise<void> {
    context.waitUntil(reconcileTombstones(env))
    // Separate, so it still runs when the identity provider cannot be reached.
    context.waitUntil(pruneChanges(env.DB))
  },
} satisfies ExportedHandler<Env>
