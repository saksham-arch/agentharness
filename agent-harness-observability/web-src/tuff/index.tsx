// TUFFUI (https://tuffui.com, MIT) islands for the dashboard.
// Built with `npm run build:tuff` into web/vendor/tuff/ (an entry plus one chunk per component).
//
// Pages are plain ES modules that render HTML strings. They place a host with
// `tuff(name, props)` from lib.js; this bundle finds every `[data-tuff]` host,
// mounts the component, and unmounts it when the host leaves the document.
//
// Cost is paid only for what a reader sees:
//   · a component's code is fetched the first time a page uses it (one chunk per component);
//   · block hosts (charts, panels) mount when they come within a screen of the viewport, so a long page
//     builds its first screen first; inline hosts (pills, avatars) mount at once;
//   · each render runs as a React transition, so typing and clicking stay responsive while charts draw.
//
// Props are JSON with a few tagged values:
//   "icon": "Warning"           any key named icon / *Icon → Phosphor icon
//   { "$fn": "k12" }            a function the page registered (window.__tuffFns)
//   { "$html": "<b>…</b>" }     trusted app markup (already escaped by the page)
//   { "$el": "Name", "props": {…} }  a nested TUFFUI component
//   { "$date": 1731000000000 }  a Date
import React, { startTransition } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ICON_LOADERS } from "./icons";
import { LOADERS } from "./all";
import { Toaster, toast as tuffToast } from "./registry/toast-stack/toast-stack";

type AnyComponent = React.ComponentType<any>;
const REG: Record<string, AnyComponent> = {};
const pending = new Map<string, Promise<void>>();

/** Loads the chunk that holds a component (and registers everything it exports). */
function load(name: string): Promise<void> {
  if (REG[name]) return Promise.resolve();
  const loader = LOADERS[name];
  if (!loader) return Promise.reject(new Error(`no component named ${name}`));
  let p = pending.get(name);
  if (!p) {
    p = loader().then((mod) => {
      for (const [k, v] of Object.entries(mod)) {
        if (/^[A-Z]/.test(k) && (typeof v === "function" || (typeof v === "object" && v !== null && "$$typeof" in (v as object)))) REG[k] ??= v as AnyComponent;
      }
    });
    pending.set(name, p);
  }
  return p;
}
/** Every component a set of props needs, including nested { $el } ones. */
function needs(name: string, props: unknown, out = new Set<string>(), icons = new Set<string>()) {
  out.add(name);
  const walk = (v: any) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach(walk);
    if (typeof v.$el === "string") return needs(v.$el, v.props, out, icons);
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === "string" && (k === "icon" || /Icon$/.test(k))) icons.add(x);
      else walk(x);
    }
  };
  walk(props);
  return { out, icons };
}

const ICONS: Record<string, AnyComponent> = {};
const iconPending = new Map<string, Promise<void>>();
function loadIcon(name: string): Promise<void> {
  if (ICONS[name] || !ICON_LOADERS[name]) return Promise.resolve();
  let p = iconPending.get(name);
  if (!p) { p = ICON_LOADERS[name]().then((m) => { ICONS[name] = m[name] as AnyComponent; }); iconPending.set(name, p); }
  return p;
}
const fns = ((window as any).__tuffFns ??= new Map<string, Function>());

function resolve(value: any, key: string, used: string[]): any {
  if (value == null) return value;
  if (typeof value === "string") {
    if ((key === "icon" || /Icon$/.test(key)) && ICONS[value]) return ICONS[value];
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => resolve(v, "", used));
  if (typeof value !== "object") return value;
  if ("$fn" in value) {
    used.push(value.$fn);
    return (...args: unknown[]) => fns.get(value.$fn)?.(...args);
  }
  if ("$html" in value) return <span className="tuff-html" dangerouslySetInnerHTML={{ __html: value.$html }} />;
  if ("$date" in value) return value.$date == null ? null : new Date(value.$date);
  if ("$el" in value) {
    const C = REG[value.$el];
    return C ? <C {...resolveProps(value.props ?? {}, used)} /> : null;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = resolve(v, k, used);
  return out;
}
function resolveProps(props: Record<string, any>, used: string[]) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) out[k] = resolve(v, k, used);
  return out;
}

class Boundary extends React.Component<{ name: string; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn(`TUFFUI ${this.props.name} failed to render`, error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type Island = { root: Root | null; used: string[]; name: string; props: Record<string, any>; version: number };
const islands = new Map<Element, Island>();

function draw(el: Element, island: Island) {
  const version = ++island.version;
  const { out, icons } = needs(island.name, island.props);
  Promise.all([...[...out].map(load), ...[...icons].map(loadIcon)]).then(
    () => {
      // A newer update or an unmount happened while the chunk loaded.
      if (island.version !== version || islands.get(el) !== island || !el.isConnected) return;
      const C = REG[island.name];
      for (const k of island.used) fns.delete(k);
      island.used = [];
      const props = resolveProps(island.props, island.used);
      island.root ??= createRoot(el);
      const root = island.root;
      startTransition(() =>
        root.render(
          <Boundary name={island.name}>
            <C {...props} />
          </Boundary>,
        ),
      );
    },
    (error) => console.warn("TUFFUI:", error.message),
  );
}

export function mount(el: Element, name: string, props: Record<string, any> = {}) {
  let island = islands.get(el);
  if (!island) {
    el.setAttribute("data-tuff-mounted", "");
    island = { root: null, used: [], name, props, version: 0 };
    islands.set(el, island);
  }
  island.name = name;
  island.props = props;
  draw(el, island);
  const it = island;
  return {
    update(next: Record<string, any>) {
      it.props = { ...it.props, ...next };
      draw(el, it);
    },
    destroy() {
      unmount(el);
    },
  };
}

export function unmount(el: Element) {
  const island = islands.get(el);
  if (!island) return;
  islands.delete(el);
  island.version++;
  for (const k of island.used) fns.delete(k);
  const root = island.root;
  if (root) queueMicrotask(() => root.unmount());
}

// ------------------------------------------------------------------ hydration
const parse = (el: Element) => {
  try {
    return JSON.parse(el.getAttribute("data-props") || "{}");
  } catch (error) {
    console.warn("TUFFUI: bad props", el, error);
    return {};
  }
};
const start = (el: Element) => {
  if (el.hasAttribute("data-tuff-mounted") || !el.isConnected) return;
  mount(el, el.getAttribute("data-tuff")!, parse(el));
};

// Block hosts wait until they are within a screen of view of their scroll container.
const observers = new Map<Element | null, IntersectionObserver>();
const watching = new WeakSet<Element>();
function observerFor(el: Element) {
  const root = el.closest("#center, #details, .pal-list") as Element | null;
  let io = observers.get(root);
  if (!io) {
    io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          io!.unobserve(e.target);
          start(e.target);
        }
      },
      { root, rootMargin: "900px 0px 900px 0px" },
    );
    observers.set(root, io);
  }
  return io;
}
// A display:contents host has no box; observe a placeholder-sized box instead (block hosts are blocks).
function hydrate(root: ParentNode = document) {
  for (const el of root.querySelectorAll("[data-tuff]:not([data-tuff-mounted])")) {
    if (watching.has(el)) continue;
    if (el.classList.contains("tuff-block") && !el.hasAttribute("data-eager") && "IntersectionObserver" in window) {
      watching.add(el);
      observerFor(el).observe(el);
    } else start(el);
  }
}
function sweep() {
  for (const el of islands.keys()) if (!el.isConnected) unmount(el);
}

let queued = false;
new MutationObserver(() => {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    sweep();
    hydrate();
  });
}).observe(document.documentElement, { childList: true, subtree: true });

// One toaster for the whole app.
const toasterHost = document.createElement("div");
toasterHost.setAttribute("data-tuff-portal", "");
document.body.appendChild(toasterHost);
createRoot(toasterHost).render(<Toaster position="bottom-right" />);

/** Fetch component chunks ahead of use, e.g. while the page's data loads. */
export const preload = (...names: string[]) => Promise.all(names.filter((n) => LOADERS[n]).map(load)).then(() => undefined);
export const toast = tuffToast;
export const components = Object.keys(LOADERS).sort();

const api = { mount, unmount, hydrate, preload, toast: tuffToast, components };
(window as any).tuff = api;
hydrate();
dispatchEvent(new Event("tuff-ready"));
export default api;
