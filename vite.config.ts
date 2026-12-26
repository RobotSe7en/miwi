import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  build: { outDir: 'dist/ui', rollupOptions: { input: ['index.html', 'mobile.html'] } },
  esbuild: { jsx: 'automatic' },
})
