# Third-party software

| Project | Use | Licence |
|---|---|---|
| DeepSeek Harness observability packages (`upstream/deepseek-harness/`, commit `141eb6f`, see its NOTICE.md) | the starting point for the event schema, trajectory model and importers | MIT, Copyright (c) 2026 DeepSeek |
| [reaviz](https://github.com/reaviz/reaviz) 16.2.2 | chart components, bundled into `web/vendor/charts.js` with React 18 | Apache-2.0 |
| [Base UI](https://base-ui.com/react/overview/about) 1.9.0 | accessible timeline scrubber, bundled in `web/vendor/controls.js` | MIT |
| [React](https://react.dev) 18.3.1 and React DOM | runtime for charts and controls | MIT |
| [T3 Code](https://github.com/pingdotgg/t3code) `paletteSearch` | ported to `web/search.js` for the command palette | MIT, Copyright (c) 2026 T3 Tools Inc. |
| [Lucide](https://lucide.dev) 0.460.0 | icons, loaded from jsDelivr | ISC |
| [three.js](https://threejs.org) 0.160.0 | 3D run and trace views, loaded from jsDelivr | MIT |
| [esbuild](https://esbuild.github.io) 0.24.2 | builds the chart bundle (dev only) | MIT |
| [playwright-core](https://playwright.dev) 1.49.1 | drives Chrome in the UI system tests (dev only) | Apache-2.0 |

The chart bundle keeps each package's licence comments at the end of `web/vendor/charts.js` (`--legal-comments=eof`).

UImaxxing™ © 2026 Yogi Suria: base surfaces/strokes, CategoryNav, TerminalCard and CodeDiffCard adapted for this product. Custom product-use licence permits commercial use and modification but forbids republication as a component library, template, UI kit or starter. See `web-src/UIMAXXING-LICENSE.md`. Source: https://uimaxx.ing/ and its `/r/` registry. Original notices and provenance marks are retained in the adapted sources.

[Cult UI](https://github.com/nolly-studio/cult-ui), Copyright (c) 2023 Jordan-Gilliam, MIT: Halo Button, Input, Search, Segmented, Dropzone, Progress and Copy Button source patterns adapted to native controls and the existing import/inspection handlers. The original sources and MIT notice are retained under `web-src/cult-ui/`. Motion, shaders and decorative demo state are omitted from these product adapters.

shadcn/ui Item (MIT, copyright shadcn): compact media/content list layout adapted for recent and related runs. Source: https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/new-york-v4/ui/item.tsx

Cult UI workbench adapters: HaloCard, HaloBadge, HaloNotification, CollabToolbar. Upstream source retained in web-src/cult-ui; MIT license retained there. Native HTML adapters preserve grouped controls and panel slots; animation and colorful rims omitted for debugging.

Cult UI AnalyticsLineChart: geometry, SVG grid, per-point tooltips, and color stops adapted in web/cult-analytics.js. Original TSX and MIT license retained. Added event selection, keyboard access, zero baseline, and static rendering; omitted animated tooltips and fabricated default series.

Cult UI TextureOverlay, TextureCard and TextureButton are adapted in web/sidebar.css (sidebar crosshatch, layered panel edges, inset button surfaces). Original sources and MIT license retained in web-src/cult-ui.

web/cult-system.css applies native TextureCard, TextureButton, HaloInput, HaloSegmented and HaloBadge adapters across fleet pages and run inspectors. Static textures and native control behavior are preserved.

Investigation presets and saved queues adapt Cult UI DynamicToolbarExpandable; review details and import receipts adapt IntroDisclosure. Original sources and license retained in web-src/cult-ui. Animation is omitted for immediate keyboard and pointer access.

## TUFFUI

- Source: https://github.com/yurigdesigner/tuffui (MIT, Copyright (c) 2026 TUFFUI contributors). Licence copy: `web-src/tuff/LICENSE.md`.
- Used for: charts (DivergingBars, RadarChart, MirrorStrips, TickGauge, RadialDots, DotHistogram, HexDensity, IsoBars, DeliveryHeatmap, DeployTimeline, MatchField, UsageSummary, ToolCallGraph, BlastRadius, EvalRace, EvalResults, RunTrace, ContextWindowMeter, ChartCard); the run transcript (UserMessage, StreamingMessage, ToolCallBlock, TerminalOutput, ResponseFeedback, AgentStatus, CheckpointTimeline); payloads (JsonViewer, CodeBlock); controls (Segmented, Select, Slider, Switch, ProgressBar, StatusPill, Avatar, Button, KeyCombo, Dialog); live work (BackgroundAgents); and states (EmptyState, SkeletonGroup, CardSkeleton, the toaster).
- Component sources are copied unchanged into `web-src/tuff/registry/` and bundled by `npm run build:tuff` (`web-src/tuff/build.mjs`) into `web/vendor/tuff/` (an entry plus one chunk per component) and `web/vendor/tuff.css`. StatusPill and Avatar are also drawn as static markup with the same classes and glyphs in `web/lib.js`.

## Geist and Geist Mono

- Source: Vercel, via `@fontsource-variable/geist` and `@fontsource-variable/geist-mono` (SIL Open Font License 1.1). Files: `web/fonts/geist.woff2`, `web/fonts/geist-mono.woff2`.
