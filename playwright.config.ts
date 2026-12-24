import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4179'

export default defineConfig({
  testDir: './e2e',
  use: { baseURL },
  webServer: {
    command: 'python3 e2e/serve.py 4179 .cloudflare/output/v1/workers/default/assets',
    url: baseURL,
    stderr: 'ignore',
  },
})
