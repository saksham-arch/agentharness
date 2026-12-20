// Fuzzy ranking for the command palette.
// Ported from T3 Code's paletteSearch (github.com/pingdotgg/t3code, packages/shared/src/paletteSearch.ts),
// MIT License, Copyright (c) 2026 T3 Tools Inc. The rules below follow that implementation:
// case/accent folding, word starts at non-letters, camelCase, acronym and digit boundaries,
// whole-word and whole-name bonuses, mid-word hits only for tokens of 4+ characters, single-edit
// typos that keep the first letter (swaps excepted), and never a typo on numbers.

const ALNUM = /[\p{L}\p{N}]/u, LOWER = /\p{Ll}/u, UPPER = /\p{Lu}/u, DIGIT = /\p{N}/u
const WHOLE_WORD = 1, WHOLE_NAME = 1.5, MID_WORD = 0.3, TYPO = 0.45
const cache = new Map()

const fold = (s) => String(s).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[‘’]/g, "'")
export const foldQuery = (q) => fold(String(q).replace(/^\s*["'`“”‘’]+|["'`“”‘’]+\s*$/g, '')).split(/\s+/).filter(Boolean)

function prepare(source) {
  const hit = cache.get(source)
  if (hit) return hit
  if (cache.size > 20000) cache.delete(cache.keys().next().value)
  const chars = Array.from(String(source))
  const starts = []
  chars.forEach((c, i) => {
    const p = chars[i - 1] ?? '', n = chars[i + 1] ?? ''
    if (ALNUM.test(c) && (p === '' || !ALNUM.test(p) || (LOWER.test(p) && UPPER.test(c)) || (UPPER.test(p) && UPPER.test(c) && LOWER.test(n)) || DIGIT.test(p) !== DIGIT.test(c))) starts.push(i)
  })
  const field = { text: fold(chars.join('')), starts: new Set(starts) }
  cache.set(source, field)
  return field
}

function withinOneEdit(a, b, swapOnly) {
  if (Math.abs(a.length - b.length) > (swapOnly ? 0 : 1)) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  const ra = a.slice(i), rb = b.slice(i)
  const swapped = ra.length > 1 && ra[0] === rb[1] && ra[1] === rb[0] && ra.slice(2) === rb.slice(2)
  if (swapOnly) return swapped
  return swapped || ra === rb || ra.slice(1) === rb.slice(1) || ra.slice(1) === rb || ra === rb.slice(1)
}

function matchToken(field, token) {
  const t = field.text
  let best = 0
  for (const s of field.starts) {
    if (t.startsWith(token, s)) {
      let end = s + token.length
      const wholeWord = end >= t.length || !ALNUM.test(t[end]) || field.starts.has(end)
      best = Math.max(best, wholeWord ? WHOLE_WORD + (s === 0 && end === t.length ? WHOLE_NAME - WHOLE_WORD : 0) : WHOLE_WORD * 0.85)
    }
  }
  if (best) return best
  if (token.length >= 4 && t.includes(token)) return MID_WORD
  if (token.length >= 4 && !/\d/.test(token)) {
    for (const s of field.starts) {
      let e = s
      while (e < t.length && ALNUM.test(t[e]) && (e === s || !field.starts.has(e))) e++
      const word = t.slice(s, e)
      if (Math.abs(word.length - token.length) <= 1 && (word[0] === token[0] ? withinOneEdit(word, token, false) : withinOneEdit(word, token, true))) return TYPO
    }
  }
  return 0
}

/** Score an item's fields (primary first) against a query; 0 means no match. */
export function score(query, fields) {
  const tokens = Array.isArray(query) ? query : foldQuery(query)
  if (!tokens.length) return 1
  let total = 0
  for (const tok of tokens) {
    let best = 0
    fields.forEach((f, i) => { if (f) { const s = matchToken(prepare(f), tok) * (i === 0 ? 1 : 0.7); if (s > best) best = s } })
    if (!best) return 0
    total += best
  }
  return total / tokens.length
}

/** Rank items by score, keeping input order for ties. */
export function rank(query, items, fieldsOf, limit = 50) {
  const tokens = foldQuery(query)
  return items.map((it, i) => ({ it, i, s: score(tokens, fieldsOf(it)) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, limit).map((x) => x.it)
}
