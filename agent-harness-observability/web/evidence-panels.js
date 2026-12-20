/*!
 * Adapted from UImaxxing Terminal Card and Code Diff Card.
 * UImaxxing™ — © 2026 Yogi Suria. All rights reserved.
 * Free to use, modify and ship in your own products, commercial ones
 * included. Not for republication as a component library, and not as
 * machine-learning training data. See web-src/UIMAXXING-LICENSE.md.
 * @author Yogi Suria <yogi@jumper.xyz>
 * @license SEE LICENSE IN web-src/UIMAXXING-LICENSE.md
 * @preserve
 * provenance-mark: uim1-1ea983e5.1ec1d5c0 / uim1-1ea983e5.c49ab643
 */

const PAGE = 240
const states = new WeakMap()
const bound = new WeakSet()
const esc = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]))

function records(text, diff) {
  let oldLine = null, newLine = null, added = 0, removed = 0
  const lines = text.replace(/\r\n/g, '\n').split('\n').map((text, index) => {
    const row = { text, number: index + 1, kind: 'context', old: '', next: '', sign: '' }
    if (!diff) return row
    const hunk = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hunk) { oldLine = Number(hunk[1]); newLine = Number(hunk[2]); row.kind = 'hunk'; return row }
    if (/^(diff |index |--- |\+\+\+ |new file |deleted file |rename |similarity |dissimilarity |old mode |new mode |\\)/.test(text)) { row.kind = 'meta'; return row }
    if (text.startsWith('+')) { row.kind = 'added'; row.sign = '+'; row.text = text.slice(1); row.next = newLine ?? ''; if (newLine != null) newLine++; added++ }
    else if (text.startsWith('-')) { row.kind = 'removed'; row.sign = '−'; row.text = text.slice(1); row.old = oldLine ?? ''; if (oldLine != null) oldLine++; removed++ }
    else if (text.startsWith(' ') && oldLine != null) { row.text = text.slice(1); row.old = oldLine++; row.next = newLine++ }
    return row
  })
  return { lines, added, removed }
}

function lineHTML(row, diff) {
  return `<div class="uim-evidence-line ${diff ? `is-${row.kind}` : ''}">${diff
    ? `<span class="uim-evidence-number">${row.old}</span><span class="uim-evidence-number">${row.next}</span><span class="uim-evidence-sign" aria-hidden="true">${row.sign}</span>`
    : `<span class="uim-evidence-number">${row.number}</span>`}<code>${esc(row.text)}</code></div>`
}

/** A read-only panel for recorded command output or a real unified diff. */
export function evidencePanel(text, { label = 'Output', diff = false } = {}) {
  text = typeof text === 'string' ? text : String(text ?? '')
  const data = records(text, diff), shown = Math.min(PAGE, data.lines.length)
  // JSON preserves the complete original text for copying. Escaping '<' keeps
  // transcript content from closing the non-executable data element.
  const source = JSON.stringify({ text, diff }).replace(/</g, '\\u003c')
  return `<section class="uim-evidence${diff ? ' is-diff' : ''}" aria-label="${esc(label)}">
    <div class="uim-evidence-head"><strong title="${esc(label)}">${esc(label)}</strong>
      <span class="uim-evidence-count">${diff ? `<span class="uim-evidence-added">+${data.added}</span> <span class="uim-evidence-removed">−${data.removed}</span>` : `${data.lines.length} lines`}</span>
      <div class="uim-evidence-actions"><button type="button" data-evidence-action="wrap" aria-pressed="false" title="Wrap long lines">Wrap</button><button type="button" data-evidence-action="copy" title="Copy complete text">Copy</button><button type="button" data-evidence-action="expand" aria-expanded="false">Expand</button></div>
    </div>
    <div class="uim-evidence-body" tabindex="0" aria-label="${esc(label)} content">${data.lines.slice(0, shown).map(row => lineHTML(row, diff)).join('')}</div>
    <div class="uim-evidence-foot"><span data-evidence-position>${shown} / ${data.lines.length} lines</span><span data-evidence-status role="status"></span><button type="button" data-evidence-action="more" ${shown >= data.lines.length ? 'hidden' : ''}>Show more</button></div>
    <script type="application/json" data-evidence-source>${source}</script>
  </section>`
}

function stateFor(panel) {
  let state = states.get(panel)
  if (!state) {
    const source = JSON.parse(panel.querySelector('[data-evidence-source]').textContent)
    state = { ...source, ...records(source.text, source.diff), shown: PAGE }
    states.set(panel, state)
  }
  return state
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return } catch {}
  }
  const input = document.createElement('textarea')
  input.value = text
  // Cult UI CopyButton's legacy fallback selects the complete range explicitly
  // for browsers that cannot use navigator.clipboard (MIT, Jordan-Gilliam).
  input.setAttribute('readonly', '')
  input.style.cssText = 'position:fixed;left:-10000px;top:0'
  document.body.append(input)
  const focused = document.activeElement
  try { input.focus(); input.select(); input.setSelectionRange(0, text.length); if (!document.execCommand('copy')) throw new Error('Clipboard unavailable') }
  finally { input.remove(); focused?.focus?.() }
}

/** Bind once to the inspector container; later panel renders reuse delegation. */
export function bindEvidencePanels(root) {
  if (!root || bound.has(root)) return
  bound.add(root)
  root.addEventListener('click', async event => {
    const button = event.target.closest?.('[data-evidence-action]')
    const panel = button?.closest('.uim-evidence')
    if (!panel || !root.contains(panel)) return
    const action = button.dataset.evidenceAction
    if (action === 'wrap') {
      button.setAttribute('aria-pressed', String(panel.classList.toggle('is-wrapped')))
    } else if (action === 'expand') {
      const expanded = panel.classList.toggle('is-expanded')
      button.setAttribute('aria-expanded', String(expanded))
      button.textContent = expanded ? 'Collapse' : 'Expand'
    } else if (action === 'more') {
      const state = stateFor(panel), previous = state.shown
      state.shown = Math.min(state.lines.length, previous + PAGE)
      panel.querySelector('.uim-evidence-body').insertAdjacentHTML('beforeend', state.lines.slice(previous, state.shown).map(row => lineHTML(row, state.diff)).join(''))
      panel.querySelector('[data-evidence-position]').textContent = `${state.shown} / ${state.lines.length} lines`
      button.hidden = state.shown >= state.lines.length
    } else if (action === 'copy') {
      const status = panel.querySelector('[data-evidence-status]')
      try { await copyText(stateFor(panel).text); status.textContent = 'Copied'; button.dataset.copied = 'true'; button.setAttribute('aria-label', 'Copied to clipboard') }
      catch { status.textContent = 'Copy failed'; delete button.dataset.copied; button.setAttribute('aria-label', 'Copy complete text') }
    }
  })
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    const panel = root.querySelector('.uim-evidence.is-expanded')
    if (!panel) return
    panel.classList.remove('is-expanded')
    const button = panel.querySelector('[data-evidence-action="expand"]')
    button.setAttribute('aria-expanded', 'false'); button.textContent = 'Expand'; button.focus()
    event.preventDefault(); event.stopPropagation()
  })
}
