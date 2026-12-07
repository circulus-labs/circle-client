// The page: React + TypeScript. Built to dist/ for Tauri (`pnpm dev` serves it on :5173), or with
// `--mode web` to dist-web/ as the web app (`pnpm web` serves it on :5174).
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/**
 * The web app's own files (public/: service worker, manifest, icons) and the links to them, for a
 * browser and a phone's home screen. The Tauri app has none of them.
 */
const webAppHead = (): Plugin => ({
  name: 'circle-web-app-head',
  transformIndexHtml: () => [
    { tag: 'link', attrs: { rel: 'manifest', href: './manifest.webmanifest' }, injectTo: 'head' },
    { tag: 'link', attrs: { rel: 'apple-touch-icon', href: './apple-touch-icon.png' }, injectTo: 'head' },
    { tag: 'link', attrs: { rel: 'icon', type: 'image/png', sizes: '192x192', href: './icon-192.png' }, injectTo: 'head' },
  ],
})

// Set by pnpm when run through a package.json script.
const version = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.npm_package_version

export default defineConfig(({ mode }) => {
  const web = mode === 'web'
  return {
    root: import.meta.dirname,
    base: './',
    plugins: web ? [react(), webAppHead()] : [react()],
    publicDir: web ? 'public' : false,
    clearScreen: false,
    define: { __CIRCLE_VERSION__: JSON.stringify(version ?? null) },
    server: {
      port: web ? 5174 : 5173,
      strictPort: true,
      // Rust's build output: nothing for the page there, and on Windows watching it fails with EBUSY
      // on files the compiler holds open.
      watch: { ignored: ['**/src-tauri/target/**'] },
    },
    build: {
      outDir: web ? 'dist-web' : 'dist',
      emptyOutDir: true,
      // App: WKWebView on macOS 11+, WebView2 on Windows, WebKitGTK on Linux. Web: current
      // Safari (iOS too), Chrome, Edge and Firefox.
      target: web ? ['safari16', 'chrome110', 'firefox115'] : ['safari15', 'chrome110'],
      cssCodeSplit: false,
      assetsInlineLimit: 0,
    },
  }
})
