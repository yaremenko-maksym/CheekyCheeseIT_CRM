/** What the mutation gate mutates: the package list, the changed lines, chunks and rotation. */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fail, git, REPO_ROOT } from './mutation-common.mjs'

/**
 * The Vitest-run packages. `apps/e2e` is deliberately absent: every mutant
 * there would cost a full browser run, which is not a gate, it is a night.
 * `apps/landing` is absent for a smaller reason — it has no unit specs of its own
 * worth mutating yet; add it here the day it does.
 *
 * `exclude` mirrors the coverage `exclude` lists already living in each package's
 * vitest config, plus generated files. Everything excluded here is excluded
 * because a UNIT suite structurally cannot kill mutants in it (DI wiring, the
 * Drizzle schema, generated route trees), not because it is unimportant — those
 * paths are guarded by the integration suite, the prod-DDL guard and E2E.
 */
export const PACKAGES = [
  {
    name: '@crm/shared',
    dir: 'packages/shared',
    globs: ['src/**/*.ts'],
    exclude: [
      'src/**/*.spec.ts',
      'src/**/*.test.ts',
      'src/**/*.d.ts',
      // Test data the specs import, as in @crm/inference below (backlog 261).
      'src/**/__fixtures__/**',
    ],
  },
  {
    // Added by backlog 461 (2026-11-19): the package existed since #1008 and was
    // NOT in this list, so every change under `packages/inference/src` passed the
    // gate with zero mutants of its own — PR #1396 had to substitute a red-then-
    // green test log for the proof rule of `FLAG_REJECTED` and the `CREDIT` probe
    // scope. Its vitest config (`packages/inference/vitest.config.mts`) is the same
    // node-environment shape `@crm/shared` already runs under, so no per-package
    // Stryker config of its own is needed: `writeConfig()` generates one.
    name: '@crm/inference',
    dir: 'packages/inference',
    globs: ['src/**/*.ts'],
    exclude: [
      'src/**/*.spec.ts',
      'src/**/*.test.ts',
      'src/**/*.d.ts',
      // Provider response fixtures + the fake-provider helper: test-only inputs the
      // specs import, never product behaviour. Mutating them mutates the test's own
      // data, which cannot be killed by that test.
      'src/**/__fixtures__/**',
    ],
  },
  {
    name: '@crm/api',
    dir: 'apps/api',
    globs: ['src/**/*.ts'],
    exclude: [
      'src/**/*.spec.ts',
      'src/**/*.test.ts',
      'src/**/*.d.ts',
      'src/main.ts',
      'src/**/*.module.ts',
      'src/test/**',
      // ATS suite fixtures + helpers (verified-base-resume Task 7): test-only, run by `test:ats`, not the unit suite.
      'src/**/__ats__/**',
      // Test doubles the specs import, as `__fixtures__` in @crm/shared above (backlog 261).
      // check-api-test-only-imports.mjs fails when product code imports from such a folder.
      'src/**/__test-helpers__/**',
      'src/db/**',
      // ── DECLARATIVE DRIZZLE SCHEMA DEFINITIONS — PATH-SCOPED EXCLUSION ────────
      // OWNER DECISION 2026-10-13 ("Исключить schema/** из mutation-гейта").
      // These files are pure declarations (`pgTable` / `pgEnum` / `relations`).
      // Their mutants (column-name strings, defaults, enum literals) are COVERED —
      // the tables are imported by tests everywhere — yet UNKILLABLE by a unit
      // assertion. Schema correctness is gated elsewhere: drizzle-kit (no-diff
      // against the migrations) + the integration suite. Applies to BOTH
      // `--changed` and `--full`, because both derive from this one list.
      // Trigger: the schema.ts split (#1003) exposed ~213 covered-but-unkillable
      // definition mutants.
      //
      // THIS IS NOT `ignoreStatic`. The owner rejected `ignoreStatic` globally on
      // 2026-09-03 because it hid module-level SECURITY-LOGIC constants (XSS
      // defenses) in ANY file. This exclusion names ONE directory + its barrel;
      // every module-level const anywhere else (services, validation, guards)
      // stays fully mutated. Do NOT widen this to a wildcard outside
      // `database/schema` — tests/test-mutation-gate-schema-exclude.sh pins it.
      'src/database/schema/**',
      'src/database/schema.ts',
    ],
    // Backlog 238: `src/test/**` stays excluded wholesale (the integration globalSetup guard,
    // fixtures and mocks are unkillable by a unit suite), but the live-database guard is product
    // behaviour with its own unit spec, and a diff confined to it used to exit 0 on "nothing to
    // mutate". A NARROW, NAMED re-include — never a wildcard; test-mutation-gate-schema-exclude.sh
    // pins it. Read by isExcludedFromMutation() (--changed) and planFull() (--full).
    reinclude: ['src/test/assert-not-live-db.ts'],
  },
  {
    name: '@crm/web',
    dir: 'apps/web',
    globs: ['app/**/*.ts', 'app/**/*.tsx'],
    exclude: [
      'app/**/*.spec.ts',
      'app/**/*.spec.tsx',
      'app/**/*.test.ts',
      'app/**/*.test.tsx',
      'app/**/__tests__/**',
      'app/**/*.d.ts',
      'app/routeTree.gen.ts',
      'app/client.tsx',
      'app/test/**',
    ],
  },
]

// ── tiny helpers ──────────────────────────────────────────────────────────────

/** Minimal glob → RegExp (`**`, `*`, `?`). Enough for the patterns above. */
function globToRegExp(glob) {
  let out = '^'
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        // `**/` swallows the slash so `a/**/b` also matches `a/b`
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (c === '?') {
      out += '[^/]'
    } else if ('.+^${}()|[]\\'.includes(c)) {
      out += '\\' + c
    } else {
      out += c
    }
  }
  return new RegExp(out + '$')
}

function matchesAny(relPath, globs) {
  return globs.some((g) => globToRegExp(g).test(relPath))
}

/** True when `rel` (path relative to the package dir) is on the package's never-mutate list. */
export function isExcludedFromMutation(pkg, rel) {
  if (matchesAny(rel, pkg.reinclude ?? [])) return false
  return matchesAny(rel, pkg.exclude)
}

/** True when a package mutates this file (path relative to the repository root). */
function isMutated(repoPath) {
  return PACKAGES.some((pkg) => {
    const rel = repoPath.slice(pkg.dir.length + 1)
    return (
      repoPath.startsWith(`${pkg.dir}/`) &&
      matchesAny(rel, pkg.globs) &&
      !isExcludedFromMutation(pkg, rel)
    )
  })
}

/**
 * git quotes a name that holds a tab, a quote or a backslash, and no package matches it then.
 * `name` is what git printed, without the `b/` of a diff header.
 */
function refuseQuotedName(name) {
  if (name.startsWith('"') && isMutated(name.slice(1, -1))) {
    fail(`${name} holds a character that git quotes, so it cannot be mutated. Rename the file.`)
  }
}

// ── diff → changed line ranges ────────────────────────────────────────────────

/**
 * Resolve the commit to diff against. Order matters and every branch is loud:
 * "I could not work out what changed" must never look like "nothing changed".
 *
 *  1. MUTATION_BASE_SHA — what CI passes explicitly.
 *  2. HEAD^1 when HEAD is a merge commit AND the event is `pull_request`. There
 *     GitHub checks out the merge commit, so HEAD^1 is the base branch tip and
 *     HEAD^1..HEAD is exactly the PR's net change — available with the
 *     fetch-depth: 2 that ci.yml already uses. Anywhere else HEAD^1 of a merge
 *     is the developer's own tip before `git merge origin/main`, and diffing
 *     against it drops the whole task from the gate (backlog 73).
 *  3. merge-base with MUTATION_BASE_REF (default origin/main) — the local case.
 */
export function resolveBase() {
  const explicit = process.env.MUTATION_BASE_SHA?.trim()
  if (explicit) {
    const check = git(['cat-file', '-e', `${explicit}^{commit}`], { allowFail: true })
    if (check.code !== 0) {
      fail(
        `MUTATION_BASE_SHA=${explicit} is not a commit in this checkout. ` +
          `Fetch it first (git fetch --depth=1 origin <sha>) — refusing to guess a base, ` +
          `because guessing wrong means mutating nothing and reporting green.`,
      )
    }
    return { sha: explicit, how: 'MUTATION_BASE_SHA' }
  }

  const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD']).output.trim().split(/\s+/)
  if (parents.length === 3 && process.env.GITHUB_EVENT_NAME === 'pull_request') {
    return { sha: parents[1], how: 'HEAD^1 (merge commit — PR merge ref)' }
  }

  const ref = process.env.MUTATION_BASE_REF?.trim() || 'origin/main'
  const mb = git(['merge-base', ref, 'HEAD'], { allowFail: true })
  if (mb.code !== 0 || !mb.output.trim()) {
    fail(
      `cannot resolve a diff base: no merge-base between '${ref}' and HEAD. ` +
        `Fetch the base branch (git fetch origin main) or pass MUTATION_BASE_SHA.`,
    )
  }
  return { sha: mb.output.trim(), how: `merge-base with ${ref}` }
}

/**
 * Changed line ranges per file, from `git diff --unified=0`.
 * Only ADDED/modified lines on the new side count — a hunk that only deletes
 * lines has nothing left to mutate.
 */
export function changedRanges(baseSha) {
  // Every option spelled out, so that a user's git config or an attribute cannot change the text:
  // `diff.mnemonicPrefix` writes `w/` for `b/`, `diff.renames` turns moves off or adds copies, and
  // a NUL byte, `-diff` or a textconv leaves out the hunks. Sources only: `--text` prints images too.
  const res = git(
    [
      ...['diff', '--unified=0', '--no-color', '--no-ext-diff', '--text', '--no-textconv'],
      ...['--find-renames', '--src-prefix=a/', '--dst-prefix=b/', baseSha, '--', '*.ts', '*.tsx'],
    ],
    { allowFail: true },
  )
  if (res.code !== 0) {
    // Almost always one thing in CI: a shallow checkout that has the base
    // COMMIT but not its tree. Worth naming, because the raw git message
    // ("bad object" / "could not read") sends people looking at the gate
    // instead of at `fetch-depth`.
    fail(
      `git diff against ${baseSha.slice(0, 12)} failed. If this is CI, the checkout is ` +
        `probably too shallow to hold that commit's tree — raise \`fetch-depth\` on the ` +
        `actions/checkout step (2 is enough for a pull_request merge ref, since the base ` +
        `is HEAD^1). Refusing to continue: an unreadable base is not an empty diff.\n${res.output}`,
    )
  }
  const diff = res.output
  const byFile = new Map()
  let current = null
  let inHeader = false
  let movedFrom = ''

  for (const line of diff.split('\n')) {
    // The names are read only between `diff --git` and the first `@@`. After that a changed content
    // line can look like a header: `-- old` replaced by `++ new` prints `--- old` and `+++ new`.
    if (line.startsWith('diff --git ')) {
      inHeader = true
      current = null
      continue
    }
    if (line.startsWith('@@')) inHeader = false
    if (inHeader) {
      if (line.startsWith('rename from ')) movedFrom = line.slice('rename from '.length)
      if (line.startsWith('rename to ')) {
        const to = line.slice('rename to '.length)
        refuseQuotedName(to)
        // Never mutated where it was, so the whole file is new to the gate, not only its edits.
        if (!isMutated(movedFrom) && isMutated(to)) {
          const text = readFileSync(path.join(REPO_ROOT, to), 'utf8')
          byFile.set(to, [[1, text.replace(/\n$/, '').split('\n').length]])
        }
      }
      if (line.startsWith('+++ ')) {
        const p = line.slice(4).trim()
        refuseQuotedName(p.replace(/^"b\//, '"'))
        current = p === '/dev/null' ? null : p.replace(/^b\//, '')
        if (current && !byFile.has(current)) byFile.set(current, [])
      }
      continue
    }
    if (!current || !line.startsWith('@@')) continue
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!m) continue
    const start = Number(m[1])
    const count = m[2] === undefined ? 1 : Number(m[2])
    if (count === 0) continue // pure deletion
    byFile.get(current).push([start, start + count - 1])
  }

  for (const [file, ranges] of byFile) {
    if (ranges.length === 0) {
      byFile.delete(file)
      continue
    }
    ranges.sort((a, b) => a[0] - b[0])
    const merged = [ranges[0]]
    for (const r of ranges.slice(1)) {
      const last = merged[merged.length - 1]
      // Merge touching/adjacent ranges — fewer, wider patterns cost Stryker less
      // to match and read better in the log.
      if (r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1])
      else merged.push(r)
    }
    byFile.set(file, merged)
  }
  return byFile
}

/**
 * Parse MUTATION_ONLY_FILES into `path → ranges | null` (null = whole file).
 * Applied as an INTERSECTION with what the diff says changed, never as a
 * replacement — see the env docs at the top for why that distinction matters.
 */
function parseOnlyFiles() {
  const raw = (process.env.MUTATION_ONLY_FILES || '').trim()
  if (!raw) return null
  const map = new Map()
  for (const item of raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const m = /^(.*?):(\d+)-(\d+)$/.exec(item)
    if (m) {
      const list = map.get(m[1]) ?? []
      list.push([Number(m[2]), Number(m[3])])
      map.set(m[1], list)
    } else {
      map.set(item, null)
    }
  }
  return map
}

function intersectRanges(changed, filter) {
  if (filter === null) return changed
  const out = []
  for (const [cFrom, cTo] of changed) {
    for (const [fFrom, fTo] of filter) {
      const from = Math.max(cFrom, fFrom)
      const to = Math.min(cTo, fTo)
      if (from <= to) out.push([from, to])
    }
  }
  return out
}

/** Group changed files into per-package Stryker `mutate` patterns. */
export function planChanged(baseSha) {
  const ranges = changedRanges(baseSha)
  const onlyFiles = parseOnlyFiles()
  if (onlyFiles) {
    for (const file of [...ranges.keys()]) {
      if (!onlyFiles.has(file)) {
        ranges.delete(file)
        continue
      }
      const narrowed = intersectRanges(ranges.get(file), onlyFiles.get(file))
      if (narrowed.length === 0) ranges.delete(file)
      else ranges.set(file, narrowed)
    }
    console.log(
      `mutation-gate: MUTATION_ONLY_FILES narrowed the scope to ${ranges.size} file(s) — ` +
        `this run is NOT a full check of the diff.`,
    )
  }
  const plan = []
  const skipped = []

  for (const pkg of PACKAGES) {
    const byFile = []
    for (const [repoPath, fileRanges] of ranges) {
      if (!repoPath.startsWith(pkg.dir + '/')) continue
      const rel = repoPath.slice(pkg.dir.length + 1)
      if (!matchesAny(rel, pkg.globs)) continue
      if (isExcludedFromMutation(pkg, rel)) {
        skipped.push(`${repoPath} (excluded from mutation — see PACKAGES in lib/mutation-plan.mjs)`)
        continue
      }
      if (!existsSync(path.join(REPO_ROOT, repoPath))) continue // deleted file
      byFile.push({
        rel,
        patterns: fileRanges.map(([from, to]) => `${rel}:${from}-${to}`),
        lines: fileRanges.reduce((sum, [from, to]) => sum + to - from + 1, 0),
      })
    }
    if (byFile.length > 0) plan.push(planEntry(pkg, byFile))
  }
  return { plan, skipped }
}

export function planEntry(pkg, byFile) {
  return {
    pkg,
    byFile,
    patterns: byFile.flatMap((f) => f.patterns),
    files: byFile.length,
    lines: byFile.reduce((sum, f) => sum + f.lines, 0),
  }
}

/**
 * Splits changed files (`{ rel, lines }`) into n chunks: every file is in exactly one.
 *
 * Stryker's dry run executes every test that imports a mutated file, directly or not, so
 * one widely imported file (`app/lib/axios-utils.ts`) costs its chunk nearly the whole
 * suite. Those files live outside `components/` and `routes/`: they go first, so they
 * share a chunk instead of making every chunk heavy. The ordered list (then by path, which
 * keeps files with the same tests together) is cut into n runs of about equal changed lines.
 * On five real web diffs this matched an order by true import reach (runbook, "Web chunks").
 */
export function chunkFiles(files, n) {
  const narrow = (f) => Number(/^app\/(components|routes)\//.test(f.rel))
  const ordered = [...files].sort((a, b) => narrow(a) - narrow(b) || (a.rel < b.rel ? -1 : 1))
  const total = ordered.reduce((sum, f) => sum + f.lines, 0)
  const chunks = Array.from({ length: n }, () => [])
  let before = 0
  for (const f of ordered) {
    // The chunk that holds the middle of this file's share of the changed lines.
    chunks[Math.floor(((before + f.lines / 2) / total) * n)].push(f)
    before += f.lines
  }
  return chunks
}

/** FNV-1a 32-bit over the UTF-8 bytes of `str`, as an unsigned integer. */
export function fnv1a32(str) {
  let h = 0x811c9dc5
  for (const byte of Buffer.from(str, 'utf8')) {
    h ^= byte
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

/**
 * The rotation slice k of n (1-based k): the files with
 * `fnv1a32(prefix + file) % n + 1 === k`; planFull passes `<package dir>/`, so
 * the key is the repo-relative path. A file's slice depends only on its own path,
 * so adding or removing other files never moves it, and every file present all
 * week lands in exactly one of the n nights. Slice sizes are uneven (hash).
 * Pure — the rotation test imports it.
 */
export function rotationSlice(files, k, n, prefix = '') {
  return [...files].sort().filter((f) => (fnv1a32(prefix + f) % n) + 1 === k)
}

/**
 * Whole-package plan for the nightly run. With `rotation` ({k, n}, from
 * MUTATION_ROTATION) each package mutates only its k-th slice of n of the
 * tracked, eligible files, so a 7-night cycle sweeps every file once. An empty
 * slice stays in the plan (`files: 0`); main() fails on it after the
 * MUTATION_PACKAGES filter.
 */
export function planFull(rotation = null) {
  if (!rotation) {
    return {
      plan: PACKAGES.map((pkg) => ({
        pkg,
        // `reinclude` LAST: Stryker applies `mutate` patterns in order, so a later positive
        // pattern re-adds a file an earlier `!` removed (project-reader.js resolveFileDescriptions).
        patterns: [...pkg.globs, ...pkg.exclude.map((e) => `!${e}`), ...(pkg.reinclude ?? [])],
        files: -1,
        lines: -1,
      })),
      skipped: [],
    }
  }
  const plan = []
  const skipped = []
  for (const pkg of PACKAGES) {
    const listed = git(['ls-files', '--', pkg.dir]).output.split('\n')
    listed.forEach(refuseQuotedName)
    const eligible = listed
      .filter((repoPath) => repoPath.startsWith(pkg.dir + '/'))
      .map((repoPath) => repoPath.slice(pkg.dir.length + 1))
      .filter((rel) => matchesAny(rel, pkg.globs) && !isExcludedFromMutation(pkg, rel))
    if (pkg.globs.length > 0 && eligible.length === 0) {
      fail(
        `enumerated 0 files for ${pkg.name} — git ls-files saw nothing; refusing to report a clean sweep`,
      )
    }
    const slice = rotationSlice(eligible, rotation.k, rotation.n, pkg.dir + '/')
    plan.push({ pkg, patterns: slice, files: slice.length, filesTotal: eligible.length, lines: -1 })
  }
  return { plan, skipped }
}
