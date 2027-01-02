#!/usr/bin/env node
/**
 * check-mutation-suppressions.mjs — a mutation suppression must say WHY
 * (task-mutation-gate, 2026-08-11).
 *
 * WHY THIS EXISTS
 * ---------------
 * The mutation gate (scripts/devops/mutation-gate.mjs) fails a PR when a mutant
 * survives in changed code. That pressure has to have a legitimate release
 * valve, because EQUIVALENT mutants are real: this repo contains one —
 * `img: () => null` mutated to `img: () => undefined` renders identically in
 * React, so no assertion can distinguish them. Without a suppression mechanism
 * the first equivalent mutant makes someone disable the whole gate.
 *
 * But a suppression with no stated reason IS the disease, one level up: it is a
 * check switched off silently. StrykerJS makes the reason OPTIONAL — write
 * `Stryker disable next-line ArrowFunction` with nothing after it and the
 * mutant is ignored, no complaint. Worse for anyone trying to detect that
 * afterwards: Stryker fills the empty reason in with its own placeholder string
 * `'Ignored using a comment'` (@stryker-mutator/instrumenter,
 * directive-bookkeeper.js `DEFAULT_REASON`), which is 22 alphanumerics long and
 * therefore sails straight through a naive "the reason must be at least N
 * characters" test. That is not hypothetical: the first version of the gate's
 * report-side check had exactly that bug and passed a reasonless suppression.
 * Both this guard and the gate now reject that exact string by value.
 *
 * WHAT IT REQUIRES
 * ----------------
 *   1. Every `// Stryker disable …` comment carries `: <reason>` with at least
 *      12 letters/digits of actual prose.
 *   2. The reason is not Stryker's placeholder.
 *   3. No FILE-SCOPED disable (`// Stryker disable …` without `next-line`).
 *      A file-scoped directive silently switches the gate off for everything
 *      below it, forever, including code written years later by someone who
 *      never saw the comment. `next-line` is the only granularity where the
 *      reason a reviewer reads is actually attached to the thing it excuses.
 *      Files that genuinely should not be mutated at all (generated code, DI
 *      wiring, the Drizzle schema) are excluded by path in lib/mutation-plan.mjs,
 *      where the exclusion is visible in one list instead of scattered.
 *   4. The directive binds to code (see `directiveBinding` below).
 *
 * `// Stryker restore …` needs no reason — it turns mutation back ON.
 *
 * RELATIONSHIP TO THE GATE: overlapping on purpose. The gate only sees mutants
 * it actually generated, i.e. inside the CHANGED lines of one PR; this guard
 * reads the whole repository on every CI run, so a suppression that drifts into
 * untouched code is still caught. Neither one alone covers the other's blind
 * spot.
 *
 * Usage:
 *   scripts/devops/check-mutation-suppressions.mjs            # this repo
 *   scripts/devops/check-mutation-suppressions.mjs <root>     # a fixture tree
 *
 * The one-argument form exists ONLY so this guard's own test can point it at
 * fabricated files. It changes what is inspected, never how strictly.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SELF_DIR, '../..')

const SCAN_ROOT = process.argv[2] ? path.resolve(process.argv[2]) : REPO_ROOT
const USING_FIXTURE = Boolean(process.argv[2])

const SOURCE_EXT = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', '.turbo', '.stryker-tmp'])

const MIN_REASON_LENGTH = 12
const STRYKER_DEFAULT_IGNORE_REASON = 'Ignored using a comment'

/**
 * STRYKER_RE is the regex of @stryker-mutator/instrumenter 9.6.1 for a directive directly after
 * `//` or `/*`. Like Stryker's, it has no `$`: text after the mutator names does not disarm it.
 * LOOSE_RE takes the other places (a JSDoc line, the middle of a comment), which Stryker may not
 * honour. Flagging a malformed directive that does nothing is a cheap false positive; missing a
 * real one is not.
 */
const STRYKER_RE = /^Stryker\s+disable(\s+next-line)?(?!\s+next-line)\s+([a-zA-Z, ]+)(?::(.*))?/
const LOOSE_RE = /^Stryker\s+disable(\s+next-line)?\s+([a-zA-Z, ]+?)\s*(?::(.*))?$/

function listFiles(root) {
  if (!USING_FIXTURE) {
    // Tracked files only — the repo's own convention, and it keeps the scan off
    // build output and other people's scratch files.
    const out = execFileSync('git', ['ls-files', '-z'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    return out
      .split('\0')
      .filter((f) => f && SOURCE_EXT.test(f))
      .map((f) => path.join(root, f))
  }
  const acc = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue
      const full = path.join(dir, entry)
      if (statSync(full).isDirectory()) walk(full)
      else if (SOURCE_EXT.test(entry)) acc.push(full)
    }
  }
  walk(root)
  return acc
}

/**
 * What a `next-line` directive binds to. StrykerJS 9.6.1 attaches it to the AST
 * node the comment leads and matches mutants by `loc.start.line`. Two bad cases:
 *   'head'    — above the first line of a member chain. Every call node of the
 *               chain starts there, so the method mutants of EVERY link below go
 *               too. REPORT-ONLY (backlog 123).
 *   'unbound' — no node starts on the target line, so Stryker ignores the
 *               directive and the reason excuses nothing. An error (backlogs 315,
 *               579): the next code line is a chain link, closes a block, list or
 *               tag, or starts with `else`; there is no next code line; or the
 *               directive is alone in JSX braces (`{/* … *\/}`), where it is a child.
 * The target is the first code after the comment, past blank lines and other
 * comments: after a block comment that can be the rest of its own last line. A
 * `...` spread is not a chain link.
 */
const CHAIN_LINK_RE = /^\s*\??\.(?!\.)/
const NO_NODE_RE = /^(?:[)\]}>]|\/>|else\b)/
function directiveBinding(lines, index, at, inBlock) {
  let i = index
  let code = inBlock ? lines[i].slice(at) : ''
  let inComment = inBlock
  for (;;) {
    if (inComment) {
      const end = code.indexOf('*/')
      inComment = end === -1
      code = inComment ? '' : code.slice(end + 2)
    }
    code = code.trimStart()
    if (code.startsWith('/*')) {
      inComment = true
      code = code.slice(2)
    } else if (code === '' || code.startsWith('//')) {
      if (++i >= lines.length) return 'unbound'
      code = lines[i]
    } else break
  }
  if (CHAIN_LINK_RE.test(code) || NO_NODE_RE.test(code)) return 'unbound'
  return CHAIN_LINK_RE.test(lines[i + 1] ?? '') ? 'head' : null
}

// Unbound directives that were on main when the check arrived: the file and how the comment
// starts, one entry per comment. Each entry excuses one comment. Only ever shrinks.
const DIALOGS = 'apps/web/app/routes/_authenticated/finance/components/dialogs'
const KNOWN_UNBOUND = [
  'apps/api/src/job-sourcing/runtime/job-run-worker.ts BlockStatement: defensive only, `execute` catches',
  'apps/api/src/resumes/verification/contact-scan.ts ConditionalExpression: fallback only if index is out',
  'apps/api/src/users/users-access.service.ts ObjectLiteral: the SELECTED-COLUMNS shape',
  `${DIALOGS}/AdminEditTransactionDialog.tsx OptionalChaining: unreachable`,
  `${DIALOGS}/PayoutPaymentForm.tsx StringLiteral: \`PayoutDetailDialog.test.tsx\``,
  `${DIALOGS}/PayoutPaymentForm.tsx StringLiteral: \`PayoutDetailDialog.test.tsx\``,
  'packages/shared/src/schemas/meeting-recorder.ts ObjectLiteral: this Zod shape is constructed once',
]

const problems = []
const chainWarnings = []
let directiveCount = 0
let fileCount = 0

for (const file of listFiles(SCAN_ROOT)) {
  let content
  try {
    content = readFileSync(file, 'utf8')
  } catch {
    continue
  }
  if (!content.includes('Stryker ')) continue
  fileCount++

  // A trailing `\r` would stop LOOSE_RE from matching a directive that has a reason.
  const lines = content.split(/\r?\n/)
  const directives = lines.flatMap((line, index) =>
    [...line.matchAll(/Stryker\s+disable\b/g)].map((m, nth) => ({ line, index, at: m.index, nth })),
  )
  directives.forEach(({ line, index, at, nth }) => {
    const before = line.slice(0, at)
    // Stryker allows one whitespace after the opener, and that can be the line break.
    const openedAbove = before.trim() === '' && /\/\*+\s*$/.test(lines[index - 1] ?? '')
    const opened = openedAbove || /\/[/*]\s*$/.test(before)
    // A later directive on the line counts only with its own opener: else it is part of a reason.
    if (nth > 0 && !opened) return
    // Code after a block comment is not part of its reason. The comment is a block only when
    // `/*` or a JSDoc `*` stands directly before the directive.
    const inBlock = openedAbove || /(\/\*+|^\s*\*)\s*$/.test(before)
    const text = inBlock ? line.slice(at).replace(/\*\/.*/, '') : line.slice(at)
    const match = (opened ? STRYKER_RE : LOOSE_RE).exec(text)
    if (!match) return
    const [, nextLine, mutators, rawReason] = match

    directiveCount++
    // Forward slashes on Windows too: KNOWN_UNBOUND and `::error file=` use them.
    const rel = path.relative(SCAN_ROOT, file).replaceAll('\\', '/')
    const where = `${rel}:${index + 1}`
    const reason = (rawReason ?? '').trim()
    const binding = nextLine ? directiveBinding(lines, index, at, inBlock) : null
    if (binding === 'head') {
      chainWarnings.push(
        `${where} — above a chain head: it also suppresses the method mutants of every link below`,
      )
    }
    if (binding === 'unbound') {
      const id = `${rel} ${mutators}: ${reason}`
      const known = KNOWN_UNBOUND.findIndex((k) => id.startsWith(k))
      if (known !== -1) KNOWN_UNBOUND.splice(known, 1)
      else {
        problems.push({
          where,
          why: 'the directive binds to nothing: no node starts on the line it points at, so Stryker ignores it. Put it directly above the statement or expression it excuses',
        })
      }
    }

    if (!nextLine) {
      problems.push({
        where,
        why: `file-scoped \`Stryker disable ${mutators.trim()}\` — use \`Stryker disable next-line ${mutators.trim()}: <why>\` so the reason is attached to the one mutant it excuses`,
      })
      return
    }
    if (reason === '') {
      problems.push({
        where,
        why: `suppression with no reason. Write \`// Stryker disable next-line ${mutators.trim()}: <why this mutant cannot be killed>\``,
      })
      return
    }
    if (reason === STRYKER_DEFAULT_IGNORE_REASON) {
      problems.push({
        where,
        why: `the reason is Stryker's own placeholder for "no reason given" — write a real one`,
      })
      return
    }
    if (reason.replace(/[^\p{L}\p{N}]/gu, '').length < MIN_REASON_LENGTH) {
      problems.push({
        where,
        why: `reason too short to mean anything: "${reason}"`,
      })
    }
  })
}

console.log('== check-mutation-suppressions.mjs ==')
console.log(`   root: ${SCAN_ROOT}`)
console.log(`   ${directiveCount} suppression(s) across ${fileCount} file(s)`)
for (const where of chainWarnings) console.log(`WARN chained-call suppression: ${where}`)
console.log(
  `   ${chainWarnings.length} chained-call suppression warning(s) (report-only: Stryker binds a next-line directive by node start line, and every link of a chain starts on its head line)`,
)

if (problems.length === 0) {
  console.log('\nOK: every mutation suppression is line-scoped and states a reason.')
  process.exit(0)
}

console.log('')
for (const p of problems) {
  console.log(`::error file=${p.where.split(':')[0]},line=${p.where.split(':')[1]}::${p.why}`)
  console.log(`FAIL  ${p.where}`)
  console.log(`      ${p.why}`)
}
console.log('')
console.log(
  'Rule: a mutation suppression is a check switched off. Switching one off without\n' +
    'saying why — in the diff, where a reviewer reads it — is the exact defect the\n' +
    'mutation gate exists to catch, applied to the gate itself.',
)
process.exit(1)
