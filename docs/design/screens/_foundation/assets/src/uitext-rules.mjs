// The pure OD-1 / OD-2 string rule, shared by uitext.mjs (frames) and mdtext.mjs (spec strings).
import { RANGE_RE } from './uirules.mjs'

/** One string -> the list of offences in it (pure, shared by the self-test and the page walk). */
export function offences(s, { rangeCell = false } = {}) {
  const t = s.replace(/[  ]/g, ' ')
  const out = []
  if (t.includes('·')) out.push('dot')
  if (t.includes('—')) out.push('dash')
  // «–» is a dash everywhere except the whole text of a range() data cell (`[data-range]`, owner A2 2026-11-29).
  if (/–/.test(t) && !(rangeCell && RANGE_RE.test(t.trim()))) out.push('dash')
  if (/^\s*[—–-]\s*$/.test(t)) out.push('empty')
  return [...new Set(out)]
}
