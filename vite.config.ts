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

export default defineConfig(({ command, mode }) => ({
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
          env: { ...config.worker.env, APP_URL: bindings.text(localAppUrl(mode)) },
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
