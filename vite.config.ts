import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { bindings } from 'cf/config'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

function localAppUrl(mode: string) {
  const file = [`.dev.vars.${mode}`, '.dev.vars'].find(path => existsSync(path))
  return (file && parseEnv(readFileSync(file, 'utf8')).APP_URL) || 'http://localhost:5173'
}

// The public directory is independent of the provider's account switcher.
const toolbox = process.env.TOOLBOX_URL ? new URL(process.env.TOOLBOX_URL) : null
if (toolbox && (toolbox.protocol !== 'https:' || toolbox.username || toolbox.password)) {
  throw new Error('TOOLBOX_URL must be a public HTTPS link without credentials.')
}

export default defineConfig(({ command, mode }) => ({
  define: { __TOOLBOX_URL__: JSON.stringify(toolbox?.href ?? '') },
  plugins: [
    react(),
    tailwindcss(),
    cloudflare({
      persistState: { path: '.wrangler/state' },
      types: { generate: false },
      // Text bindings do not automatically pick up .dev.vars in plugin v2.
      config: command === 'serve' ? config => ({
        ...config,
        worker: {
          ...config.worker,
          env: {
            ...config.worker.env,
            APP_URL: bindings.text(localAppUrl(mode)),
            // Local .dev.vars needs explicit bindings. In a deployment these
            // would require credentials even for sites without invitations.
            SESSION_SECRET: bindings.secret(),
            OAUTH_CLIENT_ID: bindings.secret(),
            OAUTH_CLIENT_SECRET: bindings.secret(),
            OAUTH_ISSUER: bindings.secret(),
            INVITATION_KEY_ID: bindings.secret(),
            INVITATION_PRIVATE_KEY: bindings.secret(),
          },
        },
      }) : undefined,
    }),
  ],
  // Keep fontkit a dynamic import inside the PDF worker.
  worker: { format: 'es' },
  build: {
    sourcemap: true,
  },
}))
