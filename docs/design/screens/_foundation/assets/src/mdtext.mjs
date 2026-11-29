// R9-10 (council r9): the spec string tables and quoted UI strings follow OD-1 / OD-2 too, because coders build
// from the spec. Usage: node mdtext.mjs   (no browser). Reads foundation.md, shell-v2.md and primitives-v2.md,
// skips the history (every «Council rN ledger», «Review fixes», the OD change log), and checks:
//   quoted — every «…» quoted string (nesting-aware) with the uitext.mjs offences (dot, dash, empty);
//   table  — every uk / en token of the §12 Strings table (the cell's own « · » and « / » are the table's notation).
// Exit 1 on any offence or when nothing was read.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { offences } from './uitext-rules.mjs'
import { RANGE_RE } from './uirules.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const FILES = ['../../../../foundation.md', '../../shell-v2.md', '../../primitives-v2.md']
const HISTORY =
  /^## (Council r\d+ ledger|Review fixes|Owner decisions OD-1 … OD-5 \(2026-11-29\) — change log|Council r9 ledger)/
const out = []
let nQuoted = 0
let nTokens = 0
for (const rel of FILES) {
  const name = rel.split('/').pop()
  const lines = readFileSync(join(here, rel), 'utf8').split('\n')
  let skip = false
  let inStrings = false
  lines.forEach((l, i) => {
    if (l.startsWith('## ')) skip = HISTORY.test(l)
    if (l.startsWith('### ')) inStrings = l.startsWith('### Strings (F0-27)')
    if (skip) return
    if (inStrings && l.startsWith('| `')) {
      const c = l.split('|').map((x) => x.trim())
      for (const cell of [c[3], c[4]])
        for (const part of (cell || '').split(/\s·\s/))
          for (const t of part.split(/\s\/\s/)) {
            nTokens++
            for (const k of offences(t)) out.push(`${name}:${i + 1} table ${k} «${t.slice(0, 70)}»`)
          }
      return
    }
    // nesting-aware «…» extraction
    let depth = 0
    let start = -1
    for (let j = 0; j < l.length; j++) {
      if (l[j] === '«') {
        if (depth === 0) start = j + 1
        depth++
      } else if (l[j] === '»' && depth) {
        depth--
        if (depth === 0) {
          const q = l.slice(start, j)
          // A rule that cites the glyph itself («·», «—») or the allowed A2 cell range («1–15») is notation, not UI.
          if (/^\s*[·—–…-]\s*$/.test(q) || RANGE_RE.test(q)) continue
          nQuoted++
          for (const k of offences(q)) out.push(`${name}:${i + 1} quoted ${k} «${q.slice(0, 70)}»`)
        }
      }
    }
  })
}
for (const o of out) console.log(o)
console.log(
  `mdtext: ${FILES.length} files, ${nQuoted} quoted strings, ${nTokens} table tokens, offences ${out.length}`,
)
process.exitCode = out.length || !nQuoted || !nTokens ? 1 : 0
