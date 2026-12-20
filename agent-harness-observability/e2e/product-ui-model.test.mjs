import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { reconcileRecent } from '../web/recent.js'
import { traceLayout } from '../web/graph-layout.js'

test('recent runs never retain titles from another workspace or deleted runs', () => {
  const fleet = [{ id: 'one', title: 'Current title', status: 'failed' }, {id:'two',title:'Second',status:'running'}]
  assert.deepEqual(reconcileRecent(['missing','one','one','two'], fleet), fleet)
  assert.deepEqual(reconcileRecent(['one'], []), [])
  assert.deepEqual(reconcileRecent({ malformed: true }, fleet), [])
  assert.deepEqual(reconcileRecent([{id:'one',title:'stale'}], fleet), [])
})
test('3D trace places ordered records in semantic lanes and parent depth', () => {
  const graph = { nodes: [{id:'tool',kind:'tool.call',seq:2},{id:'root',kind:'thread'},{id:'model',kind:'llm.response',seq:1},{id:'error',kind:'error',seq:3}], links: [{source:'root',target:'model'},{source:'model',target:'tool'}] }
  const result = traceLayout(graph)
  assert.deepEqual(result.nodes.map(n=>n.id), ['root','model','tool','error'])
  assert.deepEqual(result.nodes.map(n=>n.lane), [0,1,2,4])
  assert.deepEqual(result.nodes.map(n=>n.position[2]), [0,3,6,0])
  assert.ok(result.nodes.every((n,i,a)=>!i||n.position[0]>a[i-1].position[0]))
  assert.ok(traceLayout({nodes:[],links:[]}).width > 0)
  const cyclic = traceLayout({nodes:graph.nodes,links:[{source:'tool',target:'model'},{source:'model',target:'tool'}]})
  assert.ok(cyclic.nodes.every(n=>n.position.every(Number.isFinite)))
})
test('metric bars cannot inherit page header layout and compact sidebar keeps complete names', () => {
  const css=fs.readFileSync(new URL('../web/style.css',import.meta.url),'utf8')
  // The original collision put sticky positioning, padding and backdrop blur on chart bars.
  for (const rule of css.split('}')) {
    const [selector,body]=rule.split('{')
    if (/\.bar(?![-\w])/.test(selector??'')) assert.doesNotMatch(body??'', /position:\s*sticky|backdrop-filter|min-height:\s*64px/)
  }
  assert.match(css,/\.recent \.run-row \.t\s*\{[^}]*white-space:\s*normal/)
  const lib=fs.readFileSync(new URL('../web/lib.js',import.meta.url),'utf8')
  assert.doesNotMatch(lib,/getItem\('aho-recent'\)/)
})
