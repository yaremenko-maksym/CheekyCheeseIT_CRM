#!/usr/bin/env node
// Reconciles the project-local skill catalog in .claude/skills/README.md
// with what actually exists in .claude/skills/.
//
// Why. 2026-07-28: the mandatory trigger prescribed `superpowers:security-review`,
// which is not in the installed package. The trigger was unfulfillable exactly on
// the PRs (finance / auth) it was meant to protect, and broken links had spread
// across seven files. The refusal was silent: `Skill` failed at runtime of live
// dispatch, and nobody counted it.
//
// What is checked (project-local only — see "Scope" below):
//   1. every .claude/skills/<name>/ directory has SKILL.md;
//   2. frontmatter carries `name`, matching the directory name;
//   3. frontmatter carries non-empty `when_to_use`;
//   4. every skill on disk is present in the catalog in .claude/skills/README.md;
//   5. every catalog line corresponds to an existing skill.
//
// Scope. `<pack>:<skill>` references (`superpowers:brainstorming`) are NOT
// checked: the CI runner cannot see the operator's ~/.claude/plugins, so they cannot be
// verified machine-wise. For them a procedural reconciliation remains, described
// in .claude/skills/README.md (reconcile procedure); the 2026-07-28 incident
// history — docs/architecture/rules-rationale/skills-invocation.md.
//
// Usage:
//   node scripts/architect/check-skill-registry.mjs           # report, exit 1 on mismatch
//   node scripts/architect/check-skill-registry.mjs --list     # just list skills on disk

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SKILLS_DIR = '.claude/skills'
const REGISTRY = '.claude/skills/README.md'
const SECTION = 'Project-local skills'

const listOnly = process.argv.includes('--list')
const problems = []

// --- what's on disk ----------------------------------------------------------
if (!existsSync(SKILLS_DIR)) {
  console.error(`No directory ${SKILLS_DIR}`)
  process.exit(1)
}

const onDisk = new Map()
for (const name of readdirSync(SKILLS_DIR).sort()) {
  const dir = join(SKILLS_DIR, name)
  if (!statSync(dir).isDirectory()) continue
  const file = join(dir, 'SKILL.md')
  if (!existsSync(file)) {
    problems.push(`${name}: directory exists, SKILL.md missing`)
    continue
  }
  const text = readFileSync(file, 'utf8')
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!fm) {
    problems.push(`${name}: SKILL.md without YAML-frontmatter`)
    continue
  }
  const block = fm[1]
  const declared = block
    .match(/^name:\s*(.+)$/m)?.[1]
    ?.trim()
    .replace(/^['"]|['"]$/g, '')
  const whenToUse = block.match(/^when_to_use:\s*(.+)$/m)?.[1]?.trim()

  if (!declared) problems.push(`${name}: frontmatter has no name field`)
  else if (declared !== name) {
    problems.push(`${name}: frontmatter name = «${declared}», does not match directory name`)
  }
  if (!whenToUse || whenToUse.replace(/^['"]|['"]$/g, '').length === 0) {
    problems.push(`${name}: no when_to_use — the skill loader cannot invoke it by trigger`)
  }
  onDisk.set(name, { declared, whenToUse })
}

if (listOnly) {
  for (const name of onDisk.keys()) console.log(name)
  process.exit(0)
}

// --- what's in the rules catalog -------------------------------------------------
if (!existsSync(REGISTRY)) {
  console.error(`No catalog file ${REGISTRY}`)
  process.exit(1)
}

const registryText = readFileSync(REGISTRY, 'utf8')
const lines = registryText.split('\n')
const start = lines.findIndex((l) => l.startsWith('#') && l.includes(SECTION))
if (start === -1) {
  console.error(`Section «${SECTION}» not found in ${REGISTRY}`)
  process.exit(1)
}
let end = lines.length
for (let i = start + 1; i < lines.length; i++) {
  if (lines[i].startsWith('## ')) {
    end = i
    break
  }
}

const inRegistry = new Set()
for (const line of lines.slice(start, end)) {
  if (!line.trimStart().startsWith('|')) continue
  const first = line.split('|')[1]?.trim() ?? ''
  const m = first.match(/^`([a-z0-9-]+)`$/) // unprefixed only: <pack>:<skill> out of scope
  if (m) inRegistry.add(m[1])
}

// --- reconciliation ----------------------------------------------------------------
for (const name of onDisk.keys()) {
  if (!inRegistry.has(name)) {
    problems.push(`${name}: on disk but missing from catalog ${REGISTRY} (§${SECTION})`)
  }
}
for (const name of inRegistry) {
  if (!onDisk.has(name)) {
    problems.push(`${name}: listed in catalog ${REGISTRY} but no such skill on disk`)
  }
}

// --- report -----------------------------------------------------------------
console.log(`Skills on disk: ${onDisk.size} · catalog lines: ${inRegistry.size}`)

if (problems.length === 0) {
  console.log('Catalog and disk match.')
  process.exit(0)
}

console.error(`\nMismatches: ${problems.length}`)
for (const p of problems) console.error(`  ✗ ${p}`)
console.error(`\nFix: align ${REGISTRY} (section «${SECTION}») and contents of ${SKILLS_DIR}/.`)
process.exit(1)
