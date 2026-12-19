import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare({ types: { generate: false } })],
  // Keep fontkit a dynamic import inside the PDF worker.
  worker: { format: 'es' },
  build: {
    sourcemap: true,
  },
})
