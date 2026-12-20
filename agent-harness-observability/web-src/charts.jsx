import { Tooltip } from 'reablocks'
// reaviz (github.com/reaviz/reaviz, Apache-2.0) chart layer for the dashboard.
// Built once with esbuild into web/vendor/charts.js; pages call mount(el, spec).
// Every chart reads its colours from the caller so it follows the app theme.
import React, { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  StackedBarChart, StackedBarSeries, Bar, BarChart, BarSeries, LineChart, LineSeries, AreaChart, AreaSeries, Area, Line,
  Heatmap, HeatmapSeries, HeatmapCell, CalendarHeatmap, BarList, Sankey, SankeyNode, SankeyLink, SankeyLabel,
  TreeMap, TreeMapSeries, TreeMapLabel, SunburstChart, SunburstSeries, SunburstArc, RadialGauge, RadialGaugeSeries, RadialGaugeArc,
  LinearGauge, LinearGaugeSeries, LinearGaugeBar, BubbleChart, BubbleSeries, Bubble, BubbleLabel, FunnelChart, FunnelSeries, FunnelArc, FunnelAxis, FunnelAxisLabel,
  RadarChart, RadarChartSeries, PieChart, PieArcSeries, PieArcLabel, AreaSparklineChart, ScatterPlot, ScatterSeries, ScatterPoint,
  LinearXAxis, LinearYAxis, LinearXAxisTickSeries, LinearYAxisTickSeries, LinearXAxisTickLabel, LinearYAxisTickLabel, GridlineSeries, Gridline,
  ChartTooltip, Count, Gradient, GradientStop, getColor,
} from 'reaviz'

Tooltip.defaultProps = { ...Tooltip.defaultProps, animated: false, enterDelay: 0, leaveDelay: 0 }
ChartTooltip.defaultProps = { ...ChartTooltip.defaultProps, animated: false, enterDelay: 0, leaveDelay: 0 }
const h = React.createElement
export const CATEGORICAL = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767']
const roots = new Map()

const tick = (label, extra = {}) => h(label, { fill: 'var(--chart-label, #8F979F)', fontSize: 11, ...extra })
const xAxis = (type = 'category', opts = {}) => h(LinearXAxis, { type, axisLine: null, tickSeries: h(LinearXAxisTickSeries, { line: null, label: opts.hide ? null : tick(LinearXAxisTickLabel, { padding: 8, rotation: opts.rotate ?? 0 }), tickSize: opts.tickSize }) })
const yAxis = (type = 'value', opts = {}) => h(LinearYAxis, { type, axisLine: null, tickSeries: h(LinearYAxisTickSeries, { line: null, label: tick(LinearYAxisTickLabel, { padding: 8, format: opts.format }) }) })
const grid = () => h(GridlineSeries, { line: h(Gridline, { direction: 'y', strokeColor: 'var(--chart-grid, rgba(255,255,255,0.08))' }) })

// Reaviz's animated:false leaves some hover treatments enabled. These adapters
// keep the measured shapes and colours fixed while retaining value tooltips.
function FixedHeatmapCell(props) {
  return h(HeatmapCell, { ...props, style: { ...props.style, stroke: props.stroke || props.fill, transition: 'none' } })
}

function FixedSunburstArc(props) {
  return h(SunburstArc, { ...props, gradient: h(Gradient, { stops: [h(GradientStop, { key: 'fill', offset: '0%', color: props.fill, stopOpacity: 1 })] }) })
}

function FixedTreeMapRect({ data, fill, id, onClick, tooltip = h(ChartTooltip) }) {
  const reference = useRef(null)
  const [visible, setVisible] = useState(false)
  const path = []
  for (let node = data; node?.parent; node = node.parent) path.unshift(node.data.key)
  const value = { x: path.join(' → '), y: data.value }
  const activate = event => onClick?.(event, data)
  return h(React.Fragment, null,
    h('rect', { ref: reference, id, width: Math.max(0, data.x1 - data.x0), height: Math.max(0, data.y1 - data.y0), fill,
      tabIndex: 0, role: onClick ? 'button' : 'img', 'aria-label': `${value.x}: ${value.y}`,
      style: { cursor: onClick ? 'pointer' : 'default' },
      onPointerEnter: () => setVisible(true), onPointerLeave: () => setVisible(false),
      onFocus: () => setVisible(true), onBlur: () => setVisible(false), onClick: activate,
      onKeyDown: event => { if (onClick && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); activate(event) } } }),
    tooltip && !tooltip.props.disabled ? React.cloneElement(tooltip, { visible, reference, value }) : null)
}

// BarListSeries has an unconditional width animation and no animated prop.
// Keep BarList's sorting/normalisation and render its rows as static controls.
function FixedBarListSeries({ data = [], colorScheme, valueFormat, onItemClick }) {
  return h(React.Fragment, null, data.map((item, index) => {
    const value = valueFormat ? valueFormat(item.metadata.value, index) : String(item.metadata.value)
    return h('div', { key: String(item.key), role: 'listitem', className: 'chart-bar-row' },
      h(onItemClick ? 'button' : 'div', { type: onItemClick ? 'button' : undefined,
        onClick: onItemClick ? () => onItemClick(item) : undefined, title: `${item.key}: ${value}`,
        style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) max-content', gap: '4px 12px', width: '100%', padding: '5px 0', margin: 0, border: 0, background: 'none', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: onItemClick ? 'pointer' : 'default' } },
        h('span', { style: { gridColumn: '1 / -1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(item.key)),
        h('span', { style: { display: 'flex', height: 10, alignItems: 'center' } },
          h('span', { style: { display: 'block', width: `${Math.min(100, Math.max(0, Number(item.data) || 0))}%`, height: 5, background: getColor({ data, colorScheme, point: item, index }) } })),
        h('span', { style: { fontVariantNumeric: 'tabular-nums', fontSize: 11, lineHeight: '12px' } }, value)))
  }))
}

function render(spec) {
  // Categorical slots in validated order (dataviz reference palette, dark steps); never cycled.
  const c = spec.colors ?? CATEGORICAL
  const common = { height: spec.height ?? 240, width: spec.width, id: spec.id }
  const click = (fn) => (spec.onClick ? (e) => spec.onClick(fn(e)) : undefined)
  switch (spec.type) {
    case 'stackedBar':
      return h(StackedBarChart, { ...common, data: spec.data, xAxis: xAxis('category', { tickSize: spec.tickSize }), yAxis: yAxis('value'), gridlines: grid(),
        series: h(StackedBarSeries, { animated: false,  colorScheme: c, bar: h(Bar, { animated: false, activeBrightness: 0, guide: null, rounded: false, width: spec.barWidth ?? 14, gradient: null, onClick: click((e) => e.value) }) }) })
    case 'bar':
      return h(BarChart, { ...common, data: spec.data, xAxis: spec.horizontal ? yAxis('value') : xAxis('category'), yAxis: spec.horizontal ? xAxis('category') : yAxis('value'), gridlines: grid(),
        series: h(BarSeries, { animated: false,  layout: spec.horizontal ? 'horizontal' : 'vertical', type: spec.grouped ? 'grouped' : 'standard', colorScheme: c, bar: h(Bar, { animated: false, activeBrightness: 0, guide: null, rounded: true, gradient: null, onClick: click((e) => e.value) }) }) })
    case 'line':
      return h(LineChart, { ...common, data: spec.data, xAxis: xAxis(spec.xType ?? 'time'), yAxis: yAxis('value', { format: spec.yFormat }), gridlines: grid(),
        series: h(LineSeries, { animated: false, symbols: null, markLine: null, type: spec.multi ? 'grouped' : 'standard', colorScheme: c, interpolation: spec.interpolation ?? 'smooth', line: h(Line, { animated: false, strokeWidth: 2 }) }) })
    case 'area':
      return h(AreaChart, { ...common, data: spec.data, xAxis: xAxis(spec.xType ?? 'time', { hide: spec.hideX, tickSize: spec.tickSize }), yAxis: yAxis('value', { format: spec.yFormat }), gridlines: grid(),
        series: h(AreaSeries, { animated: false, symbols: null, markLine: null, type: spec.multi ? (spec.stacked ? 'stacked' : 'grouped') : 'standard', colorScheme: c, interpolation: spec.interpolation ?? 'smooth', line: h(Line, { animated: false, strokeWidth: 2 }),
          area: h(Area, { animated: false, gradient: h(Gradient, { stops: [h(GradientStop, { key: 'a', offset: '10%', stopOpacity: 0 }), h(GradientStop, { key: 'b', offset: '80%', stopOpacity: 0.35 })] }) }) }) })
    case 'heatmap':
      return h(Heatmap, { ...common, data: spec.data, xAxis: xAxis('category', { rotate: spec.rotate ?? 0 }), yAxis: yAxis('category'),
        series: h(HeatmapSeries, { animated: false,  padding: spec.padding ?? 0.12, colorScheme: spec.scheme ?? ['rgba(255,255,255,0.05)', ...c], emptyColor: 'rgba(127,127,127,0.08)',
          cell: h(FixedHeatmapCell, { animated: false, rx: 3, ry: 3, onClick: click((e) => e.value), tooltip: spec.tooltip === false ? null : undefined }) }) })
    case 'calendar':
      return h(CalendarHeatmap, { ...common, data: spec.data, view: spec.view ?? 'year',
        series: h(HeatmapSeries, { animated: false,  padding: 0.25, colorScheme: spec.scheme ?? c, emptyColor: 'rgba(127,127,127,0.1)', cell: h(FixedHeatmapCell, { animated: false, rx: 2, ry: 2, onClick: click((e) => e.value) }) }) })
    case 'barList':
      return h(BarList, { data: spec.data, sortDirection: spec.sort ?? 'desc', style: { width: '100%' },
        series: h(FixedBarListSeries, { colorScheme: c, valueFormat: spec.format, onItemClick: spec.onClick }) })
    case 'sankey':
      return h(Sankey, { ...common, animated: false, colorScheme: c, nodeWidth: 8, nodePadding: spec.nodePadding ?? 12, labelPosition: 'outside', justification: 'justify',
        nodes: spec.nodes.map((n, i) => h(SankeyNode, { key: `n${i}`, animated: false, opacity: () => 0.9, style: { transition: 'none' }, title: n.title, id: n.id ?? String(i), label: h(SankeyLabel, { opacity: () => 0.9, fill: 'var(--chart-label, #c9ced6)', fontSize: 11 }), onClick: spec.onClick ? () => spec.onClick(n) : undefined })),
        links: spec.links.map((l, i) => h(SankeyLink, { key: `l${i}`, animated: false, ...l, opacity: () => 0.25, style: { transition: 'none' } })) })
    case 'treemap':
      return h(TreeMap, { ...common, data: spec.data, series: h(TreeMapSeries, { animated: false, rect: h(FixedTreeMapRect, { onClick: spec.onClick ? (_event, data) => spec.onClick(data.data) : undefined }), colorScheme: c, label: h(TreeMapLabel, { placement: 'start', fill: 'var(--text-1, #ededed)', fontSize: 12 }) }) })
    case 'sunburst':
      return h(SunburstChart, { ...common, data: spec.data, series: h(SunburstSeries, { animated: false, arc: h(FixedSunburstArc), colorScheme: c }) })
    case 'radialGauge':
      return h(RadialGauge, { ...common, data: spec.data, minValue: spec.min ?? 0, maxValue: spec.max ?? 1, startAngle: -Math.PI * 0.75, endAngle: Math.PI * 0.75,
        series: h(RadialGaugeSeries, { arcWidth: spec.arcWidth ?? 10, colorScheme: c, innerArc: h(RadialGaugeArc, { animated: false, gradient: null }), outerArc: h(RadialGaugeArc, { disabled: true, fill: 'rgba(127,127,127,0.18)', animated: false }) }) })
    case 'linearGauge':
      return h(LinearGauge, { height: spec.height ?? 12, data: spec.data, minValue: spec.min ?? 0, maxValue: spec.max ?? 1, series: h(LinearGaugeSeries, { animated: false, bar: h(LinearGaugeBar, { animated: false, activeBrightness: 0, guide: null }), colorScheme: c }) })
    case 'bubble':
      return h(BubbleChart, { ...common, data: spec.data, series: h(BubbleSeries, { animated: false, colorScheme: c, bubble: h(Bubble, { animated: false, onClick: spec.onClick ? (_event, data) => spec.onClick(data.data) : undefined }), label: h(BubbleLabel, { fill: '#0b0d12', fontSize: 11 }) }) })
    case 'funnel':
      return h(FunnelChart, { ...common, data: spec.data, series: h(FunnelSeries, { animated: false,  arc: h(FunnelArc, { colorScheme: c[0], gradient: null, variant: 'layered' }), axis: h(FunnelAxis, { label: h(FunnelAxisLabel, { fill: 'var(--chart-label, #c9ced6)', fontSize: 12 }) }) }) })
    case 'radar':
      return h(RadarChart, { ...common, data: spec.data, series: h(RadarChartSeries, { animated: false,  colorScheme: c, type: 'grouped' }) })
    case 'donut':
      return h(PieChart, { ...common, data: spec.data, displayAllLabels: true, series: h(PieArcSeries, { animated: false,  doughnut: true, colorScheme: c, arcWidth: 0.2, padAngle: 0.02, cornerRadius: 4, label: spec.labels === false ? null : h(PieArcLabel, { fontFill: 'var(--chart-label, #c9ced6)', format: (d) => d.data.key }) }) })
    case 'sparkline':
      return h(AreaSparklineChart, { height: spec.height ?? 32, width: spec.width, data: spec.data, series: h(AreaSeries, { animated: false, symbols: null, markLine: null, colorScheme: c, interpolation: spec.interpolation ?? 'smooth', line: h(Line, { animated: false, strokeWidth: 1.5 }),
        area: h(Area, { animated: false, gradient: h(Gradient, { stops: [h(GradientStop, { key: 'a', offset: '0%', stopOpacity: 0 }), h(GradientStop, { key: 'b', offset: '100%', stopOpacity: 0.28 })] }) }) }) })
    case 'scatter':
      return h(ScatterPlot, { ...common, data: spec.data, xAxis: xAxis(spec.xType ?? 'value'), yAxis: yAxis('value'), gridlines: grid(),
        series: h(ScatterSeries, { animated: false, point: h(ScatterPoint, { animated: false, color: (d) => d.metadata?.color ?? c[0], size: (d) => d.metadata?.size ?? 4, onClick: spec.onClick }) }) })
    case 'count':
      return h(Count, { from: spec.to, to: spec.to, decimalPlaces: spec.decimals ?? 0, duration: 0.6, format: spec.format })
    default:
      return h('div', { className: 'faint small' }, `Unknown chart ${spec.type}`)
  }
}

/** Mount (or update) a chart in an element. Returns the element for chaining. */
export function mount(el, spec) {
  if (!el) return null
  let root = roots.get(el)
  if (!root) { root = createRoot(el); roots.set(el, root) }
  try { root.render(render(spec)) } catch (e) { el.textContent = `Chart failed: ${e.message}` }
  return el
}

/** Unmount every chart whose element left the document (call on navigation). */
export function sweep() {
  for (const [el, root] of roots) if (!document.contains(el)) { root.unmount(); roots.delete(el) }
}

export const version = 'reaviz@16.2.2'
