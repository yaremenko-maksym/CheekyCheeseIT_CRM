// OD-1 / OD-2 (owner decisions 2026-11-29): the UI-text rules, in ONE place.
// Reason (research 2026-11-29, docs/design/research/2026-11-29-owner-design-rules.md): the glyphs are not wrong in
// themselves (Primer and YouTube use «·»); a dotted meta line hid a missing grid, so UI meta uses structure.
// Every generator writes meta parts the old way («14:20 · Витрата»), and page() in base.mjs passes the whole
// frame through uiText() below, so a change of rule (for example after the best-practice research) is one
// edit here and a re-render, never a sweep through the generators.
//
//   SEP.mode 'gap'  (OD-1, current): the parts of a composed line become separate elements with real spacing
//                   from the scale (SEP.gap px, an inline spacer that holds a breakable space, so a wrapped line
//                   never starts indented). No glyph is drawn.
//   SEP.mode 'dot'  (the pre-OD form, R5-28): «·» with a normal space before and a NBSP after.
//   NAME_SEP        how parts join inside an accessible name (aria-label, title, alt …): a comma (OD-1).
//   EMPTY / NONE    the words for an empty value (OD-2: never «—»).
//   Dashes          (OD-2) are not rewritten mechanically: a dash carries meaning, so each string is rewritten by
//                   hand in its generator; uitext.mjs fails any that is left.
//
//   range()         OD-2, owner answer to A2 (2026-11-29): an UNSPACED en dash is allowed for a range inside a
//                   DATA CELL only («1–15 листопада», «10:00–12:00»), drawn by range(a, b, { cell: true }), which
//                   marks the element `data-range`. Everywhere else (sentences, banners, confirms, toasts, empty
//                   states, labels) a range is words: «з 1 до 15». uitext.mjs accepts «–» only inside a
//                   `[data-range]` element whose whole text is number–number or date–date.
//
// Structured rows (time column, type label, project line) are NOT made here: they are the row anatomy of
// primitives-v2 §12.0, drawn by `txnRow()` in mobile.mjs. This pass only removes the glyph from the composed
// lines that remain (board meta, sheet captions, pills).
export const SEP = { mode: 'gap', gap: 12 }
export const NAME_SEP = ', '
export const EMPTY = { uk: 'Не вказано', en: 'Not set' }
export const NONE = { uk: 'Немає', en: 'None' }
// A record without a project: the table cell names it (OD-2), the composed tail leaves it out.
export const NO_PROJECT = { uk: 'Без проєкту', en: 'No project' }
export const RANGE_RE = /^\d[\d.:]*\u2013\d[\d.:]*( [\p{L}.]+)?$/u
/** A range. In a data cell: «1–15» marked `data-range`; elsewhere words («з 1 до 15» / "1 to 15"). */
export const range = (a, b, { cell = false, lang = 'uk', tail = '' } = {}) =>
  cell
    ? `<span data-range class="num" style="white-space:nowrap">${a}\u2013${b}${tail ? ` ${tail}` : ''}</span>`
    : lang === 'uk'
      ? `з ${a} до ${b}${tail ? ` ${tail}` : ''}`
      : `${a} to ${b}${tail ? ` ${tail}` : ''}`

const NAME_ATTRS =
  /(\s(?:aria-label|aria-description|aria-valuetext|title|alt|placeholder)=")([^"]*)(")/g
const SPACER = `<span class="ui-gap"> </span>`
// The spacer's width: the breakable space plus a margin, so the visible gap is SEP.gap at body sizes.
export const SEP_CSS = `.ui-gap{margin-inline-start:${SEP.gap - 4}px}`

const nameFix = (v) =>
  v
    .replace(/\s*·\s*/g, NAME_SEP)
    .replace(/,\s*,/g, ',')
    .trim()

function dotText(t) {
  return t.replace(/[  ]·[  ]/g, ' · ')
}

/** The frame HTML -> the same HTML with the OD-1 separator applied (text nodes and accessible names). */
export function uiText(html) {
  if (SEP.mode === 'dot') return dotText(html) // sepNbsp in base.mjs binds «з» / «о» in this mode
  let inStyle = false
  return html.replace(/(<[^>]*>)|([^<]+)/g, (m, tag, text) => {
    if (tag) {
      if (/^<style/i.test(tag)) inStyle = true
      if (/^<\/style/i.test(tag)) inStyle = false
      return tag.includes('·') ? tag.replace(NAME_ATTRS, (_, a, v, q) => a + nameFix(v) + q) : tag
    }
    if (inStyle) return text
    // «з» / «о» bind to the value after them («з 9.11», «о 22:00»), whatever the separator mode.
    text = text.replace(/(^|[\s(«])([зоЗО]) (?=\d)/g, '$1$2\u00a0')
    if (!text.includes('·')) return text
    // A part boundary: the glyph and the spaces around it become one spacer. A line that starts or ends on a
    // part boundary (a meta line built from a tag and the rest) keeps the spacer between the two elements.
    return text.replace(/[  ]*·[  ]*/g, SPACER)
  })
}
