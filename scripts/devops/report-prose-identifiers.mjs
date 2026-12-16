#!/usr/bin/env node
/**
 * report-prose-identifiers.mjs — REPORT-ONLY candidate for backlog #103 ("no gate reads prose").
 *
 * For every `identifier` in backticks inside a code comment of the given (or changed) JS/TS files,
 * check that the name exists somewhere in the repo's code OUTSIDE comments; print the ones that do
 * not, as file:line, plus a summary. A name that only lives in comments is exactly the #607 shape:
 * `priorSettled` was referenced in seven comments and declared nowhere.
 *
 * Never exits non-zero on findings (the item is a candidate, not a gate). Exit 2 = usage / git error.
 *
 * Resolution: one pass over `git ls-files` (code, SQL, JSON, YAML, shell, CSS; never Markdown or
 * other prose) builds a token set; JS/TS files contribute their code with comments stripped, string
 * literals kept (SQL column names live in strings). Dotted names (`a.b.c()`) are checked by the last
 * segment. Paths, phrases and anything not shaped like an identifier are skipped.
 * shortcut: the comment lexer does not parse regex literals; a quote inside `/…/` can hide comments
 * on the rest of that line. Upgrade to the TypeScript scanner if this ever becomes a gate.
 * shortcut: comments in non-JS files (`--` in SQL, `#` in shell) count as code for resolution (so do shell test fixtures, e.g. the `priorSettled` heredoc in this script's test).
 *
 * MEASURED (2026-12-16, base 02bfe7103, `node scripts/devops/report-prose-identifiers.mjs apps/api/src`):
 *   SUMMARY files=2059 mentions=20595 unresolved=198 unresolved_distinct=149  (~1% of mentions)
 *   Hand-classified sample: every 5th finding, 40 of 198.
 *     16 real: repo-shaped names declared nowhere (e.g. `RssProvider` 11 comment mentions, 0 code;
 *        `PaymentChannelService`, `listDropObligations`, `isHrActor`, `mayDeriveSeniorRoster`);
 *        whether each misleads or narrates a removed variant still needs a human.
 *     2 ambiguous: history narration of a removed regex; a name that may be a DB object.
 *     22 false positives (55%): library / platform names absent from repo code (NestJS exception,
 *        dotenv, pdfjs, fast-xml-parser option, Postgres role and type, JSON-RPC method), commit
 *        shas (3), non-English words in role-classifier and transliteration comments (6),
 *        placeholder and memory-file names.
 *   Verdict for #103: too noisy for a gate as is (55-60% FP). Skipping hex shas and non-ASCII-
 *   language words would remove ~9 of the 22; library names would need an allowlist.
 *
 * Usage:
 *   node scripts/devops/report-prose-identifiers.mjs                 # files changed vs origin/main
 *   node scripts/devops/report-prose-identifiers.mjs <file|dir>...   # given tracked files / dirs
 *   node scripts/devops/report-prose-identifiers.mjs --summary-only <...>
 *
 * Test: scripts/devops/tests/test-report-prose-identifiers.sh
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const JS_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/
const CODE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|sql|json|ya?ml|sh|py|css|html)$/
const IDENT = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\(\))?$/
const SKIP = new Set(['true', 'false', 'null', 'undefined', 'this', 'new', 'return', 'void'])

function fail(msg) {
  process.stderr.write(`report-prose-identifiers: ${msg}\n`)
  process.exit(2)
}

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  } catch (e) {
    fail(`git ${args.join(' ')} failed: ${String(e.stderr || e.message).trim()}`)
  }
}

/** Splits JS/TS source into code (comments removed, strings kept) and comments with start lines. */
function splitComments(src) {
  const comments = []
  let code = ''
  let line = 1
  let i = 0
  const tpl = [] // brace depth per open `${`
  const n = src.length
  const scanTemplate = () => {
    // i is just after a backtick or a closing `}` of `${…}`; stop at the closing backtick or `${`
    while (i < n) {
      const c = src[i]
      if (c === '\\') {
        code += src.slice(i, i + 2)
        i += 2
        continue
      }
      if (c === '\n') line++
      if (c === '`') {
        code += c
        i++
        return
      }
      if (c === '$' && src[i + 1] === '{') {
        code += '${'
        i += 2
        tpl.push(0)
        return
      }
      code += c
      i++
    }
  }
  while (i < n) {
    const c = src[i]
    const d = src[i + 1]
    if (c === '\n') {
      line++
      code += c
      i++
    } else if (c === '/' && d === '/') {
      const end = src.indexOf('\n', i)
      const e = end === -1 ? n : end
      comments.push({ text: src.slice(i, e), line })
      i = e
    } else if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2)
      const e = end === -1 ? n : end + 2
      const text = src.slice(i, e)
      comments.push({ text, line })
      const nl = text.split('\n').length - 1
      line += nl
      code += '\n'.repeat(nl)
      i = e
    } else if (c === "'" || c === '"') {
      let j = i + 1
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
      code += src.slice(i, j + 1)
      i = j + 1
    } else if (c === '`') {
      code += c
      i++
      scanTemplate()
    } else if (c === '{' && tpl.length) {
      tpl[tpl.length - 1]++
      code += c
      i++
    } else if (c === '}' && tpl.length && tpl[tpl.length - 1] === 0) {
      tpl.pop()
      code += c
      i++
      scanTemplate()
    } else {
      if (c === '}' && tpl.length) tpl[tpl.length - 1]--
      code += c
      i++
    }
  }
  return { code, comments }
}

/** Backtick identifier mentions inside comments: [{ name, raw, line }]. */
function mentions(comments) {
  const out = []
  for (const { text, line } of comments) {
    for (const m of text.matchAll(/`([^`\n]+)`/g)) {
      const raw = m[1].trim()
      if (!IDENT.test(raw)) continue
      const name = raw.replace(/\(\)$/, '').split('.').pop()
      if (name.length < 2 || SKIP.has(name)) continue
      out.push({ name, raw, line: line + (text.slice(0, m.index).split('\n').length - 1) })
    }
  }
  return out
}

function main() {
  const args = process.argv.slice(2)
  const summaryOnly = args.includes('--summary-only')
  const targets = args.filter((a) => a !== '--summary-only')
  if (targets.some((a) => a.startsWith('-'))) fail(`unknown option in: ${targets.join(' ')}`)

  const root = git(['rev-parse', '--show-toplevel'], process.cwd()).trim()
  let files
  if (targets.length) {
    for (const t of targets) if (!existsSync(t)) fail(`no such path: ${t}`)
    files = git(['ls-files', '--full-name', '--', ...targets], process.cwd()).split('\n')
  } else {
    let base = 'origin/main'
    try {
      execFileSync('git', ['rev-parse', '--verify', '-q', base], { cwd: root, stdio: 'ignore' })
    } catch {
      base = 'HEAD'
    }
    files = git(['diff', '--name-only', '--diff-filter=ACMR', base], root).split('\n')
  }
  files = files.filter((f) => JS_EXT.test(f) && existsSync(join(root, f)))

  const tokens = new Set()
  for (const f of git(['ls-files'], root).split('\n')) {
    if (!CODE_EXT.test(f) || !existsSync(join(root, f))) continue
    let src
    try {
      src = readFileSync(join(root, f), 'utf8')
    } catch {
      continue // a submodule dir or unreadable file has no tokens to give
    }
    const body = JS_EXT.test(f) ? splitComments(src).code : src
    for (const t of body.match(/[A-Za-z_$][\w$]*/g) ?? []) tokens.add(t)
  }

  let total = 0
  const unresolved = []
  for (const f of files) {
    const found = mentions(splitComments(readFileSync(join(root, f), 'utf8')).comments)
    total += found.length
    for (const m of found) if (!tokens.has(m.name)) unresolved.push({ file: f, ...m })
  }
  if (!summaryOnly)
    for (const u of unresolved) console.log(`${u.file}:${u.line}: \`${u.raw}\` unresolved`)
  const distinct = new Set(unresolved.map((u) => u.name)).size
  console.log(
    `SUMMARY files=${files.length} mentions=${total} unresolved=${unresolved.length} unresolved_distinct=${distinct}`,
  )
}

main()
