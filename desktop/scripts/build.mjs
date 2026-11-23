// Builds what the app runs, for `pnpm start` and for packaging alike:
//   dist/main.js       the main process with @circle/client-core, @circle/protocol and ws
//                      bundled in, so the packaged app needs no node_modules (core and
//                      protocol are linked from sibling folders and would not survive packaging)
//   renderer/vendor/   marked and DOMPurify, copied from node_modules for the page
// Type checking stays with `tsc` (pnpm test).
import { build } from 'esbuild'
import { copyFileSync, mkdirSync } from 'node:fs'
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

const vendor = join(root, 'renderer/vendor')
mkdirSync(vendor, { recursive: true })
// The package folders themselves: neither package's "exports" lists these files.
const packageDir = name => join(root, 'node_modules', name)
copyFileSync(join(packageDir('marked'), 'lib/marked.umd.js'), join(vendor, 'marked.umd.js'))
copyFileSync(join(packageDir('dompurify'), 'dist/purify.min.js'), join(vendor, 'purify.min.js'))
console.log('built dist/main.js and renderer/vendor/')
