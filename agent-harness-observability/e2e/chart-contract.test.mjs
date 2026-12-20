import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { build } from 'esbuild'

// Exercise the JSX adapters with their real dependencies without opening a
// browser or adding test-only exports to the production chart module.
const root = fileURLToPath(new URL('../', import.meta.url))
const source = fs.readFileSync(path.join(root, 'web-src/charts.jsx'), 'utf8')
const { outputFiles } = await build({
  stdin: {
    contents: `${source}\nexport { render, FixedBarListSeries, FixedHeatmapCell, FixedSunburstArc };`,
    resolveDir: root,
    loader: 'jsx',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
})
const context = {
  exports: {}, module: { exports: {} }, require: createRequire(import.meta.url),
  console, process, setTimeout, clearTimeout, performance, queueMicrotask,
}
vm.runInNewContext(outputFiles[0].text, context)
const { render, FixedBarListSeries, FixedHeatmapCell, FixedSunburstArc } = context.module.exports

test('bar-list rows retain their datum, formatter and native keyboard activation', () => {
  let clicked
  const onClick = value => { clicked = value }
  const item = { key: 'Debugging', data: 80, metadata: { value: 4 } }
  const chart = render({ type: 'barList', data: [], onClick, format: value => `${value} runs` })
  const rows = FixedBarListSeries({ ...chart.props.series.props, data: [item] })
  const button = rows.props.children[0].props.children
  assert.equal(button.type, 'button')
  assert.equal(button.props.type, 'button')
  button.props.onClick()
  assert.equal(clicked, item)
  assert.equal(button.props.children[2].props.children, '4 runs')
  assert.equal(button.props.children[1].props.children.props.style.width, '80%')
  assert.equal(FixedBarListSeries({ data: [] }).props.children.length, 0)
})

test('scatter and bubble clicks return the complete datum rather than a scalar or MouseEvent', () => {
  let clicked
  const onClick = value => { clicked = value }
  const point = { id: 'event-9', value: 9, metadata: { label: 'tool' } }
  render({ type: 'scatter', data: [], onClick }).props.series.props.point.props.onClick(point)
  assert.equal(clicked, point)
  const bubble = { key: 'Bash', data: 4 }
  render({ type: 'bubble', data: [], onClick }).props.series.props.bubble.props.onClick({}, { data: bubble })
  assert.equal(clicked, bubble)
})

test('hover inspection does not alter chart marks or dim unrelated Sankey records', () => {
  for (const type of ['bar', 'stackedBar']) {
    const bar = render({ type, data: [] }).props.series.props.bar
    assert.equal(bar.props.activeBrightness, 0)
    assert.equal(bar.props.guide, null)
  }
  for (const type of ['line', 'area', 'sparkline']) {
    const series = render({ type, data: [] }).props.series
    assert.equal(series.props.symbols, null)
    assert.equal(series.props.markLine, null)
  }
  const sankey = render({ type: 'sankey', nodes: [{ title: 'A' }], links: [{ source: '0', target: '1' }] })
  for (const active of [true, false]) for (const disabled of [true, false]) {
    assert.equal(sankey.props.nodes[0].props.opacity(active, disabled), 0.9)
    assert.equal(sankey.props.nodes[0].props.label.props.opacity(active, disabled), 0.9)
    assert.equal(sankey.props.links[0].props.opacity(active, disabled), 0.25)
  }
  const cell = FixedHeatmapCell({ fill: '#abcdef', tooltip: null })
  assert.equal(cell.props.style.stroke, '#abcdef')
  assert.equal(cell.props.tooltip, null)
  assert.equal(FixedSunburstArc({ fill: '#123456' }).props.gradient.props.stops[0].props.color, '#123456')
  assert.equal(render({ type: 'radialGauge', data: [] }).props.series.props.innerArc.props.animated, false)
})
