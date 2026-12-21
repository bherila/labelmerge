// Verify the actual Vite artifact before applying migrations or publishing.
import { readFileSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { parse } from 'jsonc-parser'

const source = parse(readFileSync('wrangler.jsonc', 'utf8'))
const root = '.cloudflare/output/v1/workers/default'
const worker = JSON.parse(readFileSync(root + '/worker.config.json', 'utf8'))
const id = process.env.OAUTH_KV_ID
if (!id || !/^[0-9a-f]{32}$/.test(id) || worker.env.OAUTH_KV?.id !== id) {
  throw new Error('A production build requires the configured OAuth KV namespace')
}
assert.equal(worker.name, source.name)
assert.equal(worker.env.DB.id, source.d1_databases[0].database_id)
for (const limit of source.ratelimits) {
  assert.deepEqual(worker.env[limit.name].simple, limit.simple)
}
assert.deepEqual(worker.triggers.map(t => t.schedule), source.triggers.crons)
assert.deepEqual(worker.domains, source.routes.map(r => r.pattern))
assert.deepEqual(worker.compatibilityFlags, source.compatibility_flags)
assert.deepEqual(worker.assets.runWorkerFirst, ['/api/*', '/auth/*', '/oauth/*', '/.well-known/*'])
assert.equal(worker.assets.notFoundHandling, 'single-page-application')
assert.equal(worker.env.ASSETS.type, 'assets')
assert.ok(existsSync(root + '/assets/index.html'))
assert.equal(worker.env.APP_URL.value, source.vars.APP_URL)
// Sign-in and invitation credentials are optional. Declaring a secret in the
// production artifact makes cf reject an installation that has not set it.
for (const key of ['SESSION_SECRET', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'OAUTH_ISSUER', 'INVITATION_KEY_ID', 'INVITATION_PRIVATE_KEY']) {
  assert.ok(!(key in worker.env), key + ' must remain optional at deploy time')
}
