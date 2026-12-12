import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4179'

export default defineConfig({
  testDir: './e2e',
  use: { baseURL },
  webServer: {
    command: 'python3 -m http.server 4179 --bind 127.0.0.1 --directory dist/client',
    url: baseURL,
    stderr: 'ignore',
  },
})
