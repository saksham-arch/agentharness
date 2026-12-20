// Builds the TUFFUI islands: web/vendor/tuff/index.js plus one chunk per component, and web/vendor/tuff.css.
//   node web-src/tuff/build.mjs
// Phosphor's package entry imports its whole SSR icon set, so a single named import from
// "@phosphor-icons/react" costs every icon (~540 KB). The plugin below rewrites each named import to the
// icon's own module, so a chunk carries only the icons its component draws.
import { build } from 'esbuild'
import { readFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
execFileSync(process.execPath, [path.join(here, 'gen-index.mjs')], { stdio: 'inherit' })

const TYPES = new Set(['Icon', 'IconProps', 'IconWeight'])
const phosphorPerIcon = {
  name: 'phosphor-per-icon',
  setup(b) {
    b.onLoad({ filter: /web-src\/tuff\/.*\.tsx?$/ }, async (args) => {
      let src = await readFile(args.path, 'utf8')
      if (!src.includes('@phosphor-icons/react')) return
      src = src.replace(/import\s*(type\s*)?\{([^}]*)\}\s*from\s*["']@phosphor-icons\/react["'];?/g, (_, typeOnly, list) => {
        const names = list.split(',').map((x) => x.trim()).filter(Boolean)
        return names.map((n) => {
          const isType = typeOnly || n.startsWith('type ')
          const bare = n.replace(/^type\s+/, '')
          const [orig, alias] = bare.split(/\s+as\s+/)
          if (isType || TYPES.has(orig)) return `import type { ${bare} } from "@phosphor-icons/react";`
          return `import { ${orig}${alias ? ` as ${alias}` : ''} } from "@phosphor-icons/react/dist/csr/${orig}";`
        }).join('\n')
      })
      return { contents: src, loader: args.path.endsWith('x') ? 'tsx' : 'ts' }
    })
  },
}

const out = path.join(root, 'web/vendor/tuff')
await rm(out, { recursive: true, force: true })
const result = await build({
  entryPoints: [path.join(here, 'index.tsx')],
  bundle: true, splitting: true, format: 'esm', minify: true, target: 'es2020', jsx: 'automatic',
  tsconfig: path.join(here, 'tsconfig.json'), define: { 'process.env.NODE_ENV': '"production"' },
  outdir: out, entryNames: '[name]', chunkNames: 'chunk-[hash]', legalComments: 'eof', metafile: true,
  plugins: [phosphorPerIcon], logLevel: 'warning',
})
const outputs = Object.entries(result.metafile.outputs).filter(([f]) => f.endsWith('.js'))
const kb = (n) => `${(n / 1024).toFixed(0)} KB`
const total = outputs.reduce((n, [, o]) => n + o.bytes, 0)
const entry = outputs.find(([f]) => f.endsWith('/index.js'))?.[1].bytes ?? 0
const largest = outputs.filter(([f]) => !f.endsWith('/index.js')).sort((a, b) => b[1].bytes - a[1].bytes)[0]
console.log(`tuff: entry ${kb(entry)}, ${outputs.length - 1} chunks, ${kb(total)} in all, largest chunk ${kb(largest?.[1].bytes ?? 0)}`)

execFileSync(path.join(root, 'node_modules/.bin/tailwindcss'), ['-i', path.join(here, 'tuff.css'), '-o', path.join(root, 'web/vendor/tuff.css'), '--minify'], { stdio: 'inherit', cwd: root })
