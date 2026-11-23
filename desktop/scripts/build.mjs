// Builds what the app runs, for `pnpm start` and for packaging alike:
//   dist/main.js       the main process with @circle/client-core, @circle/protocol and ws
//                      bundled in, so the packaged app needs no node_modules (core and
//                      protocol are linked from sibling folders and would not survive packaging)
//   dist/renderer/     the page (React + TypeScript), built by Vite from renderer/
// Type checking stays with `tsc` (pnpm test).
import { build } from 'esbuild'
import { build as buildPage } from 'vite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

await build({
  entryPoints: [join(root, 'src/main.ts')],
  outfile: join(root, 'dist/main.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  // electron is provided by the runtime; ws's optional native speedups are not shipped.
  external: ['electron', 'bufferutil', 'utf-8-validate'],
  // Bundled CommonJS (ws) calls require() for Node built-ins; give the ES module one.
  banner: { js: "import { createRequire as __circleRequire } from 'node:module'; const require = __circleRequire(import.meta.url);" },
  logLevel: 'warning',
})

await buildPage({ configFile: join(root, 'renderer/vite.config.ts'), logLevel: 'warn' })
console.log('built dist/main.js and dist/renderer/')
