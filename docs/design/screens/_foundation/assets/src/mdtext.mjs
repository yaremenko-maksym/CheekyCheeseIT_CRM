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
let nMulti = 0
let nUndo = 0
let nRetired = 0
let depth = 0
let buf = ''
let qline = 0
for (const rel of FILES) {
  const name = rel.split('/').pop()
  const lines = readFileSync(join(here, rel), 'utf8').split('\n')
  let skip = false
  let inStrings = false
  lines.forEach((l, i) => {
    if (l.startsWith('## ')) skip = HISTORY.test(l)
    if (l.startsWith('### ')) inStrings = l.startsWith('### Strings (F0-27)')
    if (skip) return
    // R11-01: the undo window is one number, 6 s (R10-05): «5 s» beside an undo, a toast or «Скасувати» is stale prose
    // (the server-time tolerance «t + offset − 5 s» is a different number and is not matched)
    if (/(?<!− )\b5 (s|с)\b/.test(l) && /Скасувати|[Uu]ndo|toast|snackbar/.test(l)) {
      nUndo++
      out.push(`${name}:${i + 1} undo-5s «${l.trim().slice(0, 70)}»`)
    }
    // R12-02: retired money-slot prose. A success is a snackbar (it never «stays in the pill»), the precedence
    // line ends at «armed», and the old «defaults row» is the Деталі rows. The previous line is joined, so a
    // precedence wrapped by the formatter is still read whole.
    const two = `${i ? lines[i - 1] : ''} ${l}`
    const stale = /stays in the pill/i.test(l)
      ? 'pill-success'
      : /armed\s*(\*\*)?\s*>\s*(\*\*)?\s*saved/.test(two) && /saved/.test(l)
        ? 'precedence-saved'
        : /defaults row/i.test(l)
          ? 'defaults-row'
          : ''
    if (stale) {
      nRetired++
      out.push(`${name}:${i + 1} ${stale} «${l.trim().slice(0, 70)}»`)
    }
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
    // nesting-aware «…» extraction; r10 (R10-01): a quote may run across a Markdown line break, so the open quote
    // and its depth carry over to the next line of the same paragraph (a blank line or a table row ends it)
    if (!l.trim() || l.startsWith('|')) {
      depth = 0
      buf = ''
    }
    for (let j = 0; j < l.length; j++) {
      if (l[j] === '«') {
        if (depth === 0) {
          buf = ''
          qline = i + 1
        } else buf += l[j]
        depth++
      } else if (l[j] === '»' && depth) {
        depth--
        if (depth === 0) {
          const q = buf
          // A rule that cites the glyph itself («·», «—») or the allowed A2 cell range («1–15») is notation, not UI.
          if (/^\s*[·—–…-]\s*$/.test(q) || RANGE_RE.test(q)) continue
          nQuoted++
          if (q.includes('\n')) nMulti++
          for (const k of offences(q.replace(/\n/g, ' ')))
            out.push(`${name}:${qline} quoted ${k} «${q.replace(/\n/g, ' ').slice(0, 70)}»`)
        } else buf += l[j]
      } else if (depth) buf += l[j]
    }
    if (depth) buf += '\n'
  })
}
for (const o of out) console.log(o)
console.log(
  `mdtext: ${FILES.length} files, ${nQuoted} quoted strings (${nMulti} across a line break), ${nTokens} table tokens, undo «5 s» ${nUndo}, retired prose ${nRetired}, offences ${out.length}`,
)
process.exitCode = out.length || !nQuoted || !nTokens ? 1 : 0
