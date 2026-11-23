// The page: React + TypeScript, built to dist/renderer/ and loaded from disk by Electron.
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: import.meta.dirname,
  // Relative asset URLs: the page is opened with file://.
  base: './',
  plugins: [react()],
  build: {
    outDir: '../dist/renderer',
    emptyOutDir: true,
    target: 'chrome130',
    // One stylesheet and one script; no inline <style> (the CSP has no 'unsafe-inline').
    cssCodeSplit: false,
    assetsInlineLimit: 0,
  },
})
