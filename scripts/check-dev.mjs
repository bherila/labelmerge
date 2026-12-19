// Exercise the real plugin with a fresh database and synthetic local settings.
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'vite'

const root = mkdtempSync(join(tmpdir(), 'worker-dev-'))
const cwd = process.cwd()
const keys = ['SESSION_SECRET', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'OAUTH_ISSUER', 'INVITATION_KEY_ID', 'INVITATION_PRIVATE_KEY']
let server
try {
  for (const file of ['package.json', 'vite.config.ts', 'cloudflare.config.ts', 'wrangler.jsonc', 'migrations']) {
    cpSync(file, join(root, file), { recursive: true })
  }
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir')
  process.chdir(root)
  mkdirSync('worker')
  writeFileSync('worker/index.ts', `
    export default { async fetch(request, env) {
      return Response.json({
        migrated: !!await env.DB.prepare("SELECT name FROM sqlite_master WHERE name='lists'").first(),
        url: env.APP_URL,
        configured: ${JSON.stringify(keys)}.every(key => env[key] === 'fixture'),
      })
    } }
  `)
  writeFileSync('.dev.vars', ['APP_URL=http://localhost:5199', ...keys.map(key => key + '=fixture')].join('\n'))
  execFileSync('node_modules/.bin/wrangler', ['d1', 'migrations', 'apply', 'labelmerge', '--local'], { stdio: ['ignore', 'pipe', 'inherit'] })
  server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
  await server.listen()
  const response = await fetch(new URL('/api/check', server.resolvedUrls.local[0]))
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.configured, true)
  assert.equal(result.migrated, true, 'Local Worker must see the tables migrated by Wrangler')
  assert.equal(result.url, 'http://localhost:5199')
} finally {
  await server?.close()
  process.chdir(cwd)
  rmSync(root, { recursive: true, force: true })
}
