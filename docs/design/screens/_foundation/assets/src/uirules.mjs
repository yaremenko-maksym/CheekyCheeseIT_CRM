// OD-1 / OD-2 (owner decisions 2026-11-29): the UI-text rules, in ONE place.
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
// Structured rows (time column, type label, project line) are NOT made here: they are the row anatomy of
// primitives-v2 §12.0, drawn by `metaRow()` in base.mjs. This pass only removes the glyph from the composed
// lines that remain (board meta, sheet captions, pills).
export const SEP = { mode: 'gap', gap: 12 }
export const NAME_SEP = ', '
export const EMPTY = { uk: 'Не вказано', en: 'Not set' }
export const NONE = { uk: 'Немає', en: 'None' }
// A record without a project: the table cell names it (OD-2), the composed tail leaves it out.
export const NO_PROJECT = { uk: 'Без проєкту', en: 'No project' }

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
  if (SEP.mode === 'dot') return dotText(html)
  let inStyle = false
  return html.replace(/(<[^>]*>)|([^<]+)/g, (m, tag, text) => {
    if (tag) {
      if (/^<style/i.test(tag)) inStyle = true
      if (/^<\/style/i.test(tag)) inStyle = false
      return tag.includes('·') ? tag.replace(NAME_ATTRS, (_, a, v, q) => a + nameFix(v) + q) : tag
    }
    if (inStyle || !text.includes('·')) return text
    // A part boundary: the glyph and the spaces around it become one spacer. A line that starts or ends on a
    // part boundary (a meta line built from a tag and the rest) keeps the spacer between the two elements.
    return text.replace(/[  ]*·[  ]*/g, SPACER)
  })
}
