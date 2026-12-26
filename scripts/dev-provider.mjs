#!/usr/bin/env node
// A stand-in identity provider for `pnpm dev`, so sign-in, lists and sharing can be tried on
// this machine. It listens on 127.0.0.1 only, accepts any of a few made-up people, and keeps
// nothing on disk. Never point a deployed Worker at it (the Worker refuses a plain-HTTP issuer
// unless it also runs on loopback).
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

const PORT = Number(process.env.DEV_PROVIDER_PORT ?? 8788)
const ISSUER = `http://127.0.0.1:${PORT}`
const CLIENT_ID = 'labelmerge-dev'
const CLIENT_SECRET = 'labelmerge-dev-secret'
const PEOPLE = {
  1: { name: 'Jane Doe', email: 'jane@example.test' },
  2: { name: 'Sam Roe', email: 'sam@example.test' },
  3: { name: 'Unverified Uma', email: 'uma@example.test', unverified: true },
}
const codes = new Map()
const tokens = new Map()
const clientTokens = new Set()
const invitations = new Map()
const links = new Map()

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json', ...headers })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}
const readBody = (req) => new Promise((resolve) => {
  let data = ''
  req.on('data', (chunk) => { data += chunk })
  req.on('end', () => resolve(data))
})
const basicOk = (req) => req.headers.authorization === `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
const escape = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const identity = (sub) => {
  const person = PEOPLE[sub]
  return { sub, name: person.name, email: person.email, ...(person.unverified ? {} : { email_verified: true }), credential_version: 1, recovery_epoch: 1, acr: 'urn:auth-manager:acr:single', amr: ['pwd'], apps: [] }
}

createServer(async (req, res) => {
  const url = new URL(req.url, ISSUER)
  if (url.pathname === '/oauth/end-session' && req.method === 'GET') {
    // This stand-in asks who to sign in on every visit. Return only to the local app root.
    const home = URL.parse(url.searchParams.get('post_logout_redirect_uri') ?? '')
    if (url.searchParams.get('client_id') !== CLIENT_ID || home?.protocol !== 'http:'
        || !['localhost', '127.0.0.1', '[::1]'].includes(home.hostname) || home.href !== home.origin + '/') {
      return send(res, 400, '<p>Unknown client or return address.</p>')
    }
    return send(res, 303, '', { Location: home.href })
  }
  if (url.pathname === '/oauth/authorize' && req.method === 'GET') {
    const params = url.searchParams
    if (params.get('client_id') !== CLIENT_ID || params.get('code_challenge_method') !== 'S256') {
      return send(res, 400, '<p>Unknown client or missing PKCE.</p>')
    }
    const hidden = [...params].map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`).join('')
    const buttons = Object.entries(PEOPLE).map(([sub, p]) => `<button name="sub" value="${sub}">${escape(p.name)} &lt;${escape(p.email)}&gt;${p.unverified ? ' (email not verified)' : ''}</button>`).join('<br>')
    return send(res, 200, `<!doctype html><title>Dev sign-in</title><body style="font:16px system-ui;margin:2rem"><h1>Dev identity provider</h1><p>Sign in as:</p><form method="post">${hidden}${buttons}<br><br><button name="deny" value="1">Cancel</button></form>`)
  }
  if (url.pathname === '/oauth/authorize' && req.method === 'POST') {
    const form = new URLSearchParams(await readBody(req))
    const back = new URL(form.get('redirect_uri'))
    back.searchParams.set('state', form.get('state') ?? '')
    // Like the real provider, no RFC 9207 `iss` on the redirect.
    if (form.get('deny') || !PEOPLE[form.get('sub')]) {
      back.searchParams.set('error', 'access_denied')
    } else {
      const code = randomBytes(16).toString('hex')
      codes.set(code, { sub: form.get('sub'), challenge: form.get('code_challenge'), redirect: form.get('redirect_uri') })
      back.searchParams.set('code', code)
    }
    return send(res, 303, '', { Location: back.toString() })
  }
  if (url.pathname === '/oauth/token' && req.method === 'POST') {
    const form = new URLSearchParams(await readBody(req))
    if (form.get('grant_type') === 'client_credentials') {
      if (form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET || form.get('scope') !== 'invitations:admit') {
        return send(res, 401, { error: 'invalid_client' })
      }
      const token = randomBytes(24).toString('hex')
      clientTokens.add(token)
      return send(res, 200, { access_token: token, token_type: 'Bearer', expires_in: 300 })
    }
    const grant = codes.get(form.get('code'))
    codes.delete(form.get('code'))
    const verifier = form.get('code_verifier') ?? ''
    if (!basicOk(req) || !grant || grant.redirect !== form.get('redirect_uri') || createHash('sha256').update(verifier).digest('base64url') !== grant.challenge) {
      return send(res, 400, { error: 'invalid_grant' })
    }
    const token = randomBytes(24).toString('hex')
    tokens.set(token, grant.sub)
    return send(res, 200, { access_token: token, token_type: 'Bearer', expires_in: 300 })
  }
  if (url.pathname === '/api/oauth/user') {
    const sub = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''))
    return sub ? send(res, 200, identity(sub)) : send(res, 401, { error: 'unauthenticated' })
  }
  if (url.pathname === '/api/reconciliation/identity-status' && req.method === 'POST') {
    if (!basicOk(req)) return send(res, 401, { error: 'unauthenticated' })
    const { subject } = JSON.parse(await readBody(req) || '{}')
    return send(res, 200, { contract_version: 1, active: Boolean(PEOPLE[subject]), subject, credential_version: 1, recovery_epoch: 1 })
  }
  // Application-requested invitations, for trying the sharing panel's invite option. Unlike the
  // real provider this checks only the client token, not the actor assertion's signature, sends
  // no email, and lets everyone invite: set INVITATION_PRIVATE_KEY to any RSA key and
  // INVITATION_KEY_ID to any id in .dev.vars to turn the option on.
  if (url.pathname.startsWith('/api/application-invitations') && req.method === 'POST') {
    if (!clientTokens.has((req.headers.authorization ?? '').replace(/^Bearer /, '')) || !req.headers['actor-assertion']) {
      return send(res, 401, { error: 'invalid_token' })
    }
    const body = JSON.parse(await readBody(req) || '{}')
    const issue = (id, status) => {
      const link = `${ISSUER}/invitations/${randomBytes(16).toString('hex')}`
      console.log(`invitation ${id} for ${invitations.get(id).email}: ${link}`)
      return send(res, status, { invitation: { id, status: 'pending', expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z'), link, email_sent: false } })
    }
    if (url.pathname === '/api/application-invitations/authority') {
      return send(res, 200, { authority: { in_force: true, allowed: true, error: null, allowance: null } })
    }
    if (url.pathname === '/api/application-invitations') {
      const id = invitations.size + 1
      invitations.set(id, { email: body.email, status: 'pending' })
      return issue(id, 201)
    }
    const [, id, action] = /^\/api\/application-invitations\/(\d+)\/(resend|revoke)$/.exec(url.pathname) ?? []
    const invitation = invitations.get(Number(id))
    if (!invitation) return send(res, 404, { error: 'invitation_not_found' })
    if (action === 'resend') return invitation.status === 'pending' ? issue(Number(id), 200) : send(res, 409, { error: 'invitation_not_pending' })
    invitation.status = 'revoked'
    return send(res, 200, { invitation: { id: Number(id), status: 'revoked' } })
  }
  if (url.pathname.startsWith('/api/application-invite-links') && req.method === 'POST') {
    if (!clientTokens.has((req.headers.authorization ?? '').replace(/^Bearer /, '')) || !req.headers['actor-assertion']) {
      return send(res, 401, { error: 'invalid_token' })
    }
    const shape = (id) => ({ id, status: links.get(id).status, expires_at: links.get(id).expires, created_at: links.get(id).expires, payload: null })
    if (url.pathname === '/api/application-invite-links') {
      const id = links.size + 1
      const code = [...randomBytes(12)].map((byte) => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[byte % 31]).join('').replace(/(.{4})(?=.)/g, '$1-')
      links.set(id, { code, status: 'active', expires: new Date(Date.now() + 14 * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z') })
      return send(res, 201, { link: shape(id), code, url: `${ISSUER}/codes?code=${code}` })
    }
    const id = Number(/^\/api\/application-invite-links\/(\d+)\/revoke$/.exec(url.pathname)?.[1])
    if (!links.has(id)) return send(res, 404, { error: 'code_not_found' })
    if (links.get(id).status !== 'used') links.get(id).status = 'revoked'
    return send(res, 200, { link: shape(id) })
  }
  // Using a link: pick who signs up with it, then sign in to labelmerge as them.
  if (url.pathname === '/codes') {
    const link = [...links.values()].find((item) => item.code === url.searchParams.get('code'))
    const sub = url.searchParams.get('sub')
    if (link?.status === 'active' && PEOPLE[sub]) {
      Object.assign(link, { status: 'used', sub })
      return send(res, 200, `<p>${escape(PEOPLE[sub].name)} used the link. Now sign in to labelmerge as them.</p>`)
    }
    return send(res, 200, link?.status === 'active' ? Object.entries(PEOPLE).map(([id, p]) => `<p><a href="?code=${escape(link.code)}&sub=${id}">Use it as ${escape(p.name)}</a></p>`).join('') : '<p>This link has ended.</p>')
  }
  if (url.pathname === '/api/reconciliation/code-redemptions') {
    const subject = url.searchParams.get('subject')
    const used = [...links].filter(([, link]) => link.sub === subject).map(([id], index) => ({ id: index + 1, subject, code_id: id, redeemed_at: new Date().toISOString(), payload: null }))
    return basicOk(req) ? send(res, 200, { contract_version: 1, application: 'labelmerge', redemptions: used, next_after: null }) : send(res, 401, { error: 'unauthenticated' })
  }
  if (url.pathname === '/api/reconciliation/identity-tombstones') {
    return basicOk(req) ? send(res, 200, { contract_version: 1, data: [], has_more: false, next_cursor: null }) : send(res, 401, { error: 'unauthenticated' })
  }
  send(res, 404, { error: 'not_found' })
}).listen(PORT, '127.0.0.1', () => {
  console.log(`dev identity provider on ${ISSUER}`)
  console.log(`in .dev.vars: OAUTH_ISSUER=${ISSUER}  OAUTH_CLIENT_ID=${CLIENT_ID}  OAUTH_CLIENT_SECRET=${CLIENT_SECRET}`)
})
