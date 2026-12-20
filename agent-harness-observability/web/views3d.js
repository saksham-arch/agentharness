import { traceLayout } from './graph-layout.js'
// Three.js scenes drawn with the dashboard's own tokens: ordered trace lanes,
// Fault layer stack (diagnosis) and Run map (all runs). Matte materials, no glow,
// no looping motion — colour only where it carries meaning.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'

const tok = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888'
const col = (name) => new THREE.Color(tok(name).startsWith('rgba') ? tok(name).replace(/rgba\(([^,]+),([^,]+),([^,]+),[^)]+\)/, 'rgb($1,$2,$3)') : tok(name))
const palette = () => ({
  surface: col('--surface'), text1: col('--text-1'), text2: col('--text-2'), text3: col('--text-3'), text4: col('--text-4'),
  accent: col('--accent'), ok: col('--ok'), warn: col('--warn'), err: col('--err'), model: col('--lane-model'), tool: col('--lane-tool'),
})
const isDark = () => (document.documentElement.dataset.theme ?? 'dark') === 'dark'
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const fmtMs = (ms) => (ms == null ? '' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)

let active = null
export function disposeActive() { if (active) { active(); active = null } }

function stage(el, { camPos, target = [0, 0, 0] }) {
  disposeActive()
  el.querySelectorAll('canvas, .css2d').forEach((n) => n.remove())
  const P = palette()
  const w = el.clientWidth, h = el.clientHeight
  let renderer
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }) }
  catch {
    // No GPU or WebGL disabled by policy: say so in place instead of failing the page.
    el.insertAdjacentHTML('afterbegin', '<div class="no3d">3D views need WebGL, which this browser has turned off. Everything shown here is also in the tables and charts</div>')
    throw Object.assign(new Error('webgl unavailable'), { quiet: true })
  }
  renderer.setPixelRatio(Math.min(2, devicePixelRatio))
  renderer.setSize(w, h)
  el.prepend(renderer.domElement)
  const labels = new CSS2DRenderer()
  labels.setSize(w, h)
  Object.assign(labels.domElement.style, { position: 'absolute', top: 0, left: 0, pointerEvents: 'none' })
  labels.domElement.className = 'css2d'
  el.appendChild(labels.domElement)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 5000)
  camera.position.set(...camPos)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.target.set(...target)
  controls.enableDamping = false
  controls.dampingFactor = 0.1
  scene.add(new THREE.HemisphereLight(0xffffff, isDark() ? 0x202022 : 0xdfe3ea, isDark() ? 1.6 : 2.2))
  const key = new THREE.DirectionalLight(0xffffff, isDark() ? 1.2 : 1.4); key.position.set(40, 90, 60); scene.add(key)

  const pickables = []
  const ray = new THREE.Raycaster(); const mouse = new THREE.Vector2()
  const tip = el.querySelector('.tip')
  let hovered = null, onPick = null, dirty = true
  const onMove = (ev) => {
    const r = renderer.domElement.getBoundingClientRect()
    mouse.x = ((ev.clientX - r.left) / r.width) * 2 - 1; mouse.y = -((ev.clientY - r.top) / r.height) * 2 + 1
    ray.setFromCamera(mouse, camera)
    const hit = ray.intersectObjects(pickables, false)[0]?.object ?? null
    if (hovered !== hit) { hovered = hit }
    renderer.domElement.style.cursor = hit ? 'pointer' : ''
    if (tip) {
      if (hit?.userData.tip) { tip.style.display = 'block'; tip.style.left = `${Math.max(8, Math.min(ev.clientX - r.left + 12, r.width - Math.min(300,r.width - 16) - 8))}px`; tip.style.top = `${Math.max(8,Math.min(ev.clientY-r.top+12,r.height-80))}px`; tip.innerHTML = hit.userData.tip }
      else tip.style.display = 'none'
    }
  }
  const onLeave = () => { if (tip) tip.style.display = 'none'; if (hovered) hovered = null }
  let press = null
  renderer.domElement.addEventListener('pointerdown',e=>{press=[e.clientX,e.clientY]})
  const onClick = e => { if (press && Math.hypot(e.clientX-press[0],e.clientY-press[1]) < 5 && hovered && onPick) onPick(hovered.userData.data) }
  renderer.domElement.addEventListener('pointermove', onMove)
  renderer.domElement.addEventListener('pointerleave', onLeave)
  renderer.domElement.addEventListener('click', onClick)
  controls.addEventListener('change', () => { dirty = true })
  const ro = new ResizeObserver(() => { const W = el.clientWidth, H = el.clientHeight; if (!W || !H) return; camera.aspect = W / H; camera.updateProjectionMatrix(); renderer.setSize(W, H); labels.setSize(W, H); dirty = true })
  ro.observe(el)
  // Render on demand only: nothing in these scenes animates by itself.
  let raf
  const loop = () => { raf = requestAnimationFrame(loop); controls.update(); if (dirty) { renderer.render(scene, camera); labels.render(scene, camera); dirty = false } }
  loop()
  active = () => { cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); renderer.dispose(); scene.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.() }); renderer.domElement.remove(); labels.domElement.remove() }

  const mat = (color, opacity = 1) => new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0, transparent: opacity < 1, opacity })
  return {
    scene, camera, controls, P,
    reset() { camera.position.set(...camPos); controls.target.set(...target); controls.update(); dirty=true },
    focus(seq) { const node=pickables.find(n=>n.userData.data?.seq===seq);if(!node)return;const delta=node.position.clone().sub(controls.target);camera.position.add(delta);controls.target.copy(node.position);controls.update();dirty=true },
    select(seq) { for(const node of pickables) { node.material.emissive?.copy(node.userData.data?.seq===seq?P.accent:new THREE.Color(0));node.material.emissiveIntensity=.3 };dirty=true },
    pick(fn) { onPick = fn },
    node(pos, color, radius, data, tipHtml, opacity = 1) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(radius, 24, 18), mat(color, opacity))
      m.position.set(...pos)
      m.userData = { data, tip: tipHtml }
      scene.add(m)
      if (data) pickables.push(m)
      return m
    },
    line(a, b, color, opacity = 0.5) {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)])
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity }))
      scene.add(l)
      return l
    },
    tube(points, color, radius = 0.22, opacity = 0.9) {
      const c = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)))
      const m = new THREE.Mesh(new THREE.TubeGeometry(c, Math.max(16, points.length * 16), radius, 8, false), new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity }))
      scene.add(m)
      return m
    },
    ring(pos, radius, color, flat = true) {
      const m = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.12, 8, 48), new THREE.MeshBasicMaterial({ color }))
      m.position.set(...pos)
      if (flat) m.rotation.x = Math.PI / 2
      scene.add(m)
      return m
    },
    label(text, pos, cls = '') {
      const div = document.createElement('div')
      div.className = `label3d ${cls}`
      div.textContent = text
      const o = new CSS2DObject(div)
      o.position.set(...pos)
      scene.add(o)
      return o
    },
    mat,
  }
}

// Ordered events run along X, event kinds form lanes, and parent depth uses Z.
export function traceHelix(el, graph, onPick) {
  const layout=traceLayout(graph), L=layout.width
  const S=stage(el,{camPos:[0,12,L*.85+40]})
  const {P}=S
  const colorOf = (n) => {
    if (n.status === 'error' || n.kind === 'error' || n.kind === 'security.finding') return P.err
    switch (n.kind) {
      case 'thread': return P.text1
      case 'turn': return P.accent
      case 'step': return P.text4
      case 'llm.response': case 'message.assistant': return P.model
      case 'tool.call': return P.ok
      case 'policy.decision': return P.warn
      case 'subagent': case 'subagent.spawn': return n.status === 'failed' ? P.err : P.text2
      default: return P.text3
    }
  }
  const pos=new Map()
  layout.lanes.forEach((name,i)=>{const y=(3-i)*9;S.line([-L/2-3,y,0],[L/2+3,y,0],P.text4,.22);S.label(name,[-L/2-12,y,0])})
  for(const n of layout.nodes) {
    const p=n.position;pos.set(n.id,p)
    const radius = n.kind === 'thread' ? 2.4 : n.kind === 'turn' ? 1.5 : n.kind === 'step' ? 0.45 : Math.min(2.2, 0.6 + Math.log10(1 + (n.durationMs ?? 0) / 300) * 0.5 + (n.tokens ? Math.log10(1 + n.tokens) * 0.1 : 0))
    const tip = `<b>${esc(n.label)}</b><br>${esc(n.kind)}${n.seq != null ? ` · #${n.seq}` : ''}${n.status && n.status !== 'ok' ? ` · ${esc(n.status)}` : ''}${n.durationMs ? `<br>${fmtMs(n.durationMs)}` : ''}${n.tokens ? ` · ${n.tokens.toLocaleString('en-US')} tokens` : ''}`
    S.node(p, colorOf(n), radius, n.kind === 'step' ? null : n, tip)
    if (n.kind === 'turn' && graph.nodes.filter(x=>x.kind==='turn').length<=12) S.label(n.label, [p[0], p[1]+3, p[2]])
    if (n.kind === 'thread') S.label(n.label.slice(0, 40), [p[0], p[1]+5, p[2]], 'strong')
    if (n.kind === 'subagent') S.label(n.label.slice(0, 40), [p[0], p[1] + 2.6, p[2]])
  }
  for (const l of graph.links) {
    const a = pos.get(l.source), b = pos.get(l.target)
    if (a && b) S.line(a, b, l.type === 'delegation' ? P.text2 : P.text4, l.type === 'delegation' ? 0.7 : 0.35)
  }
  S.pick(onPick)
  const controls=document.createElement('div');controls.className='graph-controls';controls.innerHTML='<button class="btn" data-camera="reset">Reset view</button><button class="btn" data-camera="focus">Focus selected</button><span class="small faint">Order → · depth = parent / child</span>'
  el.append(controls);let selected=null
  const focusButton=controls.querySelector('[data-camera="focus"]');focusButton.disabled=true
  controls.onclick=e=>{const action=e.target.closest('[data-camera]')?.dataset.camera;if(action==='reset')S.reset();if(action==='focus'&&selected!=null)S.focus(selected)}
  const choose=e=>{selected=e.detail?.seq;focusButton.disabled=selected==null||!graph.nodes.some(n=>n.seq===selected);S.select(selected)};addEventListener('aho:select-event',choose)
  const cleanup=active;active=()=>{removeEventListener('aho:select-event',choose);controls.remove();cleanup()}
  return S
}

// ------------------------------------------------------------------ Fault layer stack
// Eight planes, L1 at the bottom. Findings sit on their layer by time; the root
// cause carries a ring and the cascade is one red tube climbing the stack.
export function layerStack(el, dx, events, onPick) {
  const S = stage(el, { camPos: [82, 36, 112], target: [0, 21, 0] })
  const { P } = S
  const W = 96, D = 28, GAP = 6.5
  const t0 = events[0]?.ts ?? 0, t1 = events.at(-1)?.ts ?? 1
  const X = (ts) => (t1 > t0 ? ((ts - t0) / (t1 - t0)) * (W - 16) - (W - 16) / 2 : 0)
  const sevColor = (s) => (s === 'critical' || s === 'high' ? P.err : s === 'medium' ? P.warn : P.text3)
  const sevR = { critical: 1.9, high: 1.6, medium: 1.3, low: 1.0, info: 0.8 }
  dx.layers.forEach((l, i) => {
    const y = i * GAP
    const hurt = l.health < 92
    const plane = new THREE.Mesh(new THREE.BoxGeometry(W, 0.2, D), S.mat(hurt ? (l.health <= 60 ? P.err : P.warn) : P.text4, hurt ? 0.14 : 0.08))
    plane.position.set(0, y, 0)
    S.scene.add(plane)
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(plane.geometry), new THREE.LineBasicMaterial({ color: P.text4, transparent: true, opacity: 0.5 }))
    edges.position.copy(plane.position)
    S.scene.add(edges)
    S.label(`${l.id} ${l.name}`, [-W / 2 + 16, y + 0.6, D / 2], hurt ? 'strong' : '')
  })
  const idx = Object.fromEntries(dx.layers.map((l, i) => [l.id, i]))
  const fpos = new Map()
  const per = {}
  for (const f of dx.findings) {
    const i = idx[f.layer]
    const k = (per[f.layer] = (per[f.layer] ?? 0) + 1)
    const p = [X(f.firstTs), i * GAP + sevR[f.severity] + 0.15, ((k % 5) - 2) * 5]
    fpos.set(f.id, p)
    const root = dx.rootCause?.id === f.id
    S.node(p, sevColor(f.severity), sevR[f.severity], f, `<b>${esc(f.layer)} · ${esc(f.title)}</b><br>${esc(f.severity)}${root ? ' · root cause' : ''}<br>${esc(f.detail).slice(0, 200)}`)
    S.line([p[0], i * GAP, p[2]], p, sevColor(f.severity), 0.6)
    // Evidence: small marks on the plane where the cited events happened.
    for (const e of f.evidence.slice(0, 24)) S.node([X(e.ts), i * GAP + 0.3, p[2]], sevColor(f.severity), 0.22, null, null, 0.8)
    if (root) { S.ring([p[0], i * GAP + 0.2, p[2]], sevR[f.severity] + 1.2, P.err); S.label('Root cause', [p[0], p[1] + 3.2, p[2]], 'root') }
  }
  const chain = dx.chain.map((id) => fpos.get(id)).filter(Boolean)
  if (chain.length > 1) {
    const pts = []
    chain.forEach((c, i) => { pts.push(c); if (i < chain.length - 1) pts.push([(c[0] + chain[i + 1][0]) / 2, Math.max(c[1], chain[i + 1][1]) + 2, (c[2] + chain[i + 1][2]) / 2]) })
    S.tube(pts, P.err, 0.2, 0.85)
  }
  S.label('time', [W / 2 - 4, -1.6, D / 2 + 1])
  S.pick(onPick)
  return S
}

// ------------------------------------------------------------------ Run map
// Runs clustered by harness, height = estimated cost, size = tool calls,
// lines from parent agents to subagents, a red ring for a serious root cause.
export function fleetTopology(el, fleet, onPick) {
  const S = stage(el, { camPos: [0, 78, 128], target: [0, 6, 0] })
  const { P } = S
  const grid = new THREE.GridHelper(220, 22, P.text4, P.text4)
  grid.material.transparent = true; grid.material.opacity = 0.25
  S.scene.add(grid)
  const harness = (t) => t.harness ?? t.source
  const groups = [...new Set(fleet.threads.map(harness))]
  const centers = {}
  groups.forEach((g, gi) => {
    const a = (gi / groups.length) * Math.PI * 2 - Math.PI / 2
    const r = groups.length === 1 ? 0 : 58
    centers[g] = { x: Math.cos(a) * r, z: Math.sin(a) * r, n: 0 }
    S.label(g, [Math.cos(a) * (r + 26), 0.5, Math.sin(a) * (r + 26)], 'strong')
  })
  const statusColor = { completed: P.ok, running: P.accent, failed: P.err, aborted: P.warn }
  const pos = new Map()
  const ids = new Set(fleet.threads.map((t) => t.id))
  const place = (t, parent) => {
    let p
    if (!parent) {
      const c = centers[harness(t)]
      const k = c.n++
      const a = k * 2.399963, r = 2 + Math.sqrt(k) * 4
      p = [c.x + Math.cos(a) * r, 1.5 + Math.log10(1 + (t.stats.costUsd ?? 0) * 100) * 7, c.z + Math.sin(a) * r]
    } else {
      const k = pos.size
      p = [parent[0] + Math.cos(k * 1.7) * 8, parent[1] + 6, parent[2] + Math.sin(k * 1.7) * 8]
    }
    pos.set(t.id, p)
    const radius = 0.8 + Math.log10(1 + t.stats.toolCalls) * 0.8
    const tip = `<b>${esc(t.title)}</b><br>${esc(t.harness)} · ${esc(t.status)} · health ${t.score}<br>${t.stats.toolCalls} tool calls · ${t.stats.toolErrors} failed${t.root ? `<br>${esc(t.root.layer)} ${esc(t.root.title)}` : ''}`
    S.node(p, statusColor[t.status] ?? P.text3, radius, t, tip)
    S.line([p[0], 0, p[2]], p, P.text4, 0.45)
    if (t.root && (t.root.severity === 'critical' || t.root.severity === 'high')) S.ring(p, radius + 0.7, P.err, false)
    for (const c of fleet.threads.filter((x) => x.parentId === t.id)) {
      place(c, p)
      const q = pos.get(c.id)
      S.tube([p, [(p[0] + q[0]) / 2, Math.max(p[1], q[1]) + 3, (p[2] + q[2]) / 2], q], P.text3, 0.1, 0.7)
    }
  }
  for (const t of fleet.threads.filter((t) => !t.parentId || !ids.has(t.parentId))) place(t, null)
  S.pick(onPick)
  return S
}
