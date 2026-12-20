import {build} from 'esbuild'
import {execFileSync} from 'node:child_process'
import path from 'node:path'
const root=path.resolve('../integrations'), upstream=root+'/agentsight/frontend',output=path.resolve('web/vendor/companions')
await build({entryPoints:['web-src/companions/money.ts','web-src/companions/navigation.ts'],format:'esm',outdir:output})
await build({entryPoints:['web-src/companions/sight.jsx'],bundle:true,jsx:'automatic',minify:true,format:'iife',outfile:output+'/sight.js',nodePaths:[root+'/build/node_modules'],tsconfig:upstream+'/tsconfig.json',alias:{react:root+'/build/node_modules/react','react-dom':root+'/build/node_modules/react-dom','next/dynamic':path.resolve('web-src/companions/dynamic.jsx')},define:{'process.env.NEXT_PUBLIC_CONTROLLER_URL':'""','process.env.NEXT_PUBLIC_CONTROL_PLANE_URL':'""','process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_BASE_PATH':'""'}})
execFileSync(root+'/build/node_modules/.bin/tailwindcss',['-i','src/app/globals.css','-o',output+'/sight.css','--minify'],{cwd:upstream,stdio:'inherit'})
