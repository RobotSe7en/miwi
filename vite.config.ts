import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist/ui',
    rollupOptions: {
      input: ['index.html', 'mobile.html'],
      output: { manualChunks: { markdown: ['./src/core/message-text.ts'] } },
    },
  },
  esbuild: { jsx: 'automatic' },
})
