// The page: React + TypeScript, built to dist/ for Tauri (`pnpm dev` serves it on :5173).
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [react()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // WKWebView on macOS 11+, WebView2 on Windows, WebKitGTK on Linux.
    target: ['safari15', 'chrome110'],
    cssCodeSplit: false,
    assetsInlineLimit: 0,
  },
})
