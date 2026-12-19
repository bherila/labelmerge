import { readFileSync } from 'node:fs'
import { bindings, defineConfig, triggers } from 'cf/config'
import { parse, type ParseError } from 'jsonc-parser'

// Wrangler still runs D1 migrations and generates the Worker types. Share its
// resource identifiers and routing rules with the Vite build.
const errors: ParseError[] = []
const config = parse(readFileSync('wrangler.jsonc', 'utf8'), errors)
if (errors.length) throw new Error('Invalid wrangler.jsonc')
const [database] = config.d1_databases
const [limit] = config.ratelimits
const id = process.env.OAUTH_KV_ID
if (id !== undefined && !/^[0-9a-f]{32}$/.test(id)) throw new Error('Invalid OAuth KV namespace')

export default defineConfig({
  worker: {
    name: config.name,
    entrypoint: config.main,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    workersDev: config.workers_dev,
    previewUrls: config.preview_urls,
    domains: config.routes.map(({ pattern }: { pattern: string }) => pattern),
    observability: {
      enabled: config.observability.enabled,
      headSamplingRate: config.observability.head_sampling_rate,
    },
    assets: {
      notFoundHandling: config.assets.not_found_handling,
      runWorkerFirst: config.assets.run_worker_first,
    },
    triggers: config.triggers.crons.map((schedule: string) => triggers.scheduled({ schedule })),
    env: {
      APP_URL: bindings.text(config.vars.APP_URL),
      SESSION_SECRET: bindings.secret(),
      OAUTH_CLIENT_ID: bindings.secret(),
      OAUTH_CLIENT_SECRET: bindings.secret(),
      OAUTH_ISSUER: bindings.secret(),
      INVITATION_KEY_ID: bindings.secret(),
      INVITATION_PRIVATE_KEY: bindings.secret(),
      DB: bindings.d1({ name: database.database_name, id: database.database_id }),
      OAUTH_KV: bindings.kv(id ? { id } : {}),
      OAUTH_LIMIT: bindings.rateLimit({ namespace: limit.namespace_id, simple: limit.simple }),
      ASSETS: bindings.assets(),
    },
  },
})
