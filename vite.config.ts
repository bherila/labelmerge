import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

import { switcherArtwork } from './scripts/switcher-artwork'

const { manifest, files } = switcherArtwork(process.env.SWITCHER_ARTWORK)

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare(), {
    name: 'switcher-images',
    applyToEnvironment: environment => environment.name === 'client',
    generateBundle() {
      for (const [fileName, source] of files) this.emitFile({ type: 'asset', fileName, source })
    },
  }],
  // Only the Worker knows which image belongs to which application.
  environments: { labelmerge: { define: { __SWITCHER_ARTWORK__: JSON.stringify(manifest) } } },
  // Keep fontkit a dynamic import inside the PDF worker.
  worker: { format: 'es' },
  build: {
    sourcemap: true,
  },
})
