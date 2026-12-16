# Unreferenced exports in `packages/shared` — post-epic triage (2026-12-15)

Closes backlog item 254 ("the 225 unreferenced exports in `packages/shared` are forward contracts, not
dead code"). That item said to re-measure once the vacancy-sourcing epic had shipped, then triage
whatever was left module by module. The epic has shipped. This is that re-measurement.

**Result: 285 exports have zero references outside their defining file. 0 were removed.** Every
runtime candidate turned out to be one of three things: used inside its own file (composed into a
larger exported schema, or the source of an exported `z.infer` alias); in the finance zone, which
this cleanup does not touch; or a constant behind an exported type. The rules for removal are below.

Split of the 285: **116** sit in the vacancy-sourcing contract surface, **37** in the finance zone, and
the **132** left are the non-epic residual triaged below. `schemas/job-sourcing.ts` alone is still 83
after the epic shipped. Shipping did not use up those aliases: they are the contract's documented
shape, not placeholders waiting for code.

## Method

The scan script is embedded at the end of this document. It indexes every source file under `apps/**`
and `packages/**`, skipping `node_modules`, build output, Lingui `locales`, `*.gen.ts` and `*.d.ts`.
For each module in `packages/shared/src/**` that is neither a spec nor a barrel, it reads the
line-start `export const|let|var|function|class|type|interface|enum NAME` declarations. A name counts
as referenced when it appears as a whole word in another indexed file.

Re-export statements (`export * from`, `export { a, b } from`, single- or multi-line) are removed
before indexing. Pure barrel files are not indexed at all. A barrel only forwards a name, so it never
counts as a consumer. A name referenced only from specs (`*.spec.*`, `*.test.*`, `apps/e2e/**`) is
tagged **spec-only** and reported separately. For runtime exports, a second count checked use inside
the defining file with block and line comments stripped, so a JSDoc mention does not count as a use.

Re-derive the list with:

```bash
# copy the script below to a scratch file outside the repo, then:
node /path/to/scan.mjs "$(git rev-parse --show-toplevel)" --json /path/to/out.json
```

### Proof the input was read

- 3705 source files indexed and 101 shared modules scanned. Both counts are non-zero.
- A symbol known to be used is absent from the list. `rejectionReasonSchema` (approvals) is consumed
  by `projects.ts` and does not appear.
- A known re-export is not counted as a consumer. Before re-export stripping was added, the multi-line
  `export { … } from` blocks in the `schemas/finance.ts` and `schemas/notification-registry.ts`
  barrels hid every finance and notification symbol. The total went from 246 to 285 once they were
  stripped.

## Totals

| Measure                                                 | Count |
| ------------------------------------------------------- | ----: |
| Exports with no reference outside specs                 |   458 |
| — of those referenced only from specs (spec-only, kept) |   173 |
| — **zero references at all**                            |   285 |
| — of the 285, runtime (non-type) exports                |    96 |
| — of the 285, type / interface exports                  |   189 |
| Runtime exports removed                                 | **0** |

The 2026-10-20 figure was 225. The method behind it was not recorded, so the two numbers are not
directly comparable. This scan strips re-exports, as described above.

### Classification of the 96 runtime exports

- **Composed: 83.** Used inside the defining file as part of a larger exported schema, for example a
  field schema nested in a request or response object. Removing the `export` would save nothing and
  would hide a named piece of a contract.
- **Infer-only: 12.** A top-level schema whose only consumer is an exported `z.infer` alias in the same
  file. The API or web side imports the alias. Kept: these are request/response contracts.
- **Dead: 1.** `transactionAuditLogListSchema` (finance transaction module). It is not used inside its
  file, even with comments stripped, and is only re-exported by the finance barrel. Transactions are a
  critical zone, so it is listed here and not removed (recorded assumption: a finance-owned PR
  decides).

## Per-module verdicts

Counts are zero-reference exports as runtime / type. The spec-only column is separate and not part of
the zero count.

### Vacancy-sourcing contract surface — contract kept

| Module                           | Zero refs (runtime/type) | Spec-only | Verdict                                                                                                                                        |
| -------------------------------- | -----------------------: | --------: | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemas/job-sourcing.ts`        |             83 (16 / 67) |        50 | Contract kept. Every runtime entry is composed into an exported schema. The types are `z.infer` aliases of the source/run/candidate contracts. |
| `schemas/job-source-admin.ts`    |                5 (4 / 1) |         3 | Contract kept. `JOB_SOURCE_NOTE_MAX` is cited by the vacancy-sourcing runbook as the note limit.                                               |
| `schemas/vacancies.ts`           |                7 (6 / 1) |         2 | Contract kept. `vacancyApplicationResumeUrlSchema` is infer-only (a response contract).                                                        |
| `schemas/resume.ts`              |               12 (6 / 6) |         0 | Contract kept. Composed resume sections and their aliases.                                                                                     |
| `schemas/resume-facts.ts`        |                5 (3 / 2) |         0 | Contract kept. `RESUME_REPORT_REASONS` is the tuple behind `resumeReportReasonSchema`.                                                         |
| `schemas/resume-completeness.ts` |                1 (1 / 0) |         1 | Contract kept. `COMPLETENESS_CODES` is the tuple behind the exported `CompletenessCode` type.                                                  |
| `schemas/technical-roles.ts`     |                3 (2 / 1) |         1 | Contract kept. `TECHNICAL_ROLE_GROUP_IDS` is the tuple behind the exported `TechnicalRoleGroup` type.                                          |

### Mature modules — contract kept

| Module                                                                                                                                                                                                                                                                                                           | Zero refs (runtime/type) | Verdict                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemas/teams.ts`                                                                                                                                                                                                                                                                                               |               13 (5 / 8) | Contract kept. `teamAuditLogListSchema` is infer-only. **`addSeniorToDropTeamSchema` is not wired**: neither the schema nor its alias has a consumer.             |
| `schemas/projects.ts`                                                                                                                                                                                                                                                                                            |               11 (7 / 4) | Contract kept. `projectDetailSchema`, `projectAuditLogListSchema` and `cascadeRequiredErrorSchema` are infer-only response contracts.                             |
| `schemas/telemetry.ts`                                                                                                                                                                                                                                                                                           |              11 (10 / 1) | Contract kept. Composed digest sections. `telemetryDigestResponseSchema` is infer-only.                                                                           |
| `schemas/contracts.ts`                                                                                                                                                                                                                                                                                           |                9 (2 / 7) | Contract kept. `contractStatusMeDtoSchema` and `contractRenderedPreviewSchema` are infer-only.                                                                    |
| `schemas/pending.ts`                                                                                                                                                                                                                                                                                             |                8 (4 / 4) | Contract kept. Composed.                                                                                                                                          |
| `schemas/users.ts`                                                                                                                                                                                                                                                                                               |                6 (2 / 4) | Contract kept. **`listArchivedQuerySchema` is not wired.**                                                                                                        |
| `schemas/tos.ts`                                                                                                                                                                                                                                                                                                 |                3 (1 / 2) | Contract kept. **`tosAcceptanceSchema` is not wired.**                                                                                                            |
| `schemas/employee-contracts.ts`                                                                                                                                                                                                                                                                                  |                6 (3 / 3) | Contract kept. Composed.                                                                                                                                          |
| `schemas/interviews.ts`                                                                                                                                                                                                                                                                                          |                5 (4 / 1) | Contract kept. Composed.                                                                                                                                          |
| `schemas/meeting-recorder.ts`                                                                                                                                                                                                                                                                                    |                4 (1 / 3) | Contract kept. `MEETING_RECORDER_EVENT_NAMESPACE` builds the exported event-type constants and names the partner-facing namespace. 18 more exports are spec-only. |
| `schemas/csp-report.ts`                                                                                                                                                                                                                                                                                          |                5 (2 / 3) | Contract kept. Composed parts of the browser CSP report body (an external wire format).                                                                           |
| `schemas/audit-log.ts`, `schemas/documents.ts`                                                                                                                                                                                                                                                                   |        4 + 4 (2+2 / 2+2) | Contract kept. Composed.                                                                                                                                          |
| `schemas/notification-preferences.ts`                                                                                                                                                                                                                                                                            |                3 (1 / 2) | Contract kept. Composed.                                                                                                                                          |
| `schemas/notification-registry/data.ts`                                                                                                                                                                                                                                                                          |                2 (2 / 0) | Contract kept. `NOTIFICATION_TEXT_PREVIEW_MAX` is the truncation budget used by the preview helper in the same file. It is cited by the i18n audit.               |
| `schemas/admin.ts`, `schemas/invoices.ts`                                                                                                                                                                                                                                                                        |        1 + 4 (1+1 / 0+3) | Contract kept. Composed.                                                                                                                                          |
| `schemas/admin-actions.ts`, `notification-registry/render.ts`, `payment-requisites.ts`, `auth.ts`, `utils/stack-keywords.ts`, `utils/external-feeds.ts`                                                                                                                                                          |               types only | Contract kept. `z.infer` / option types.                                                                                                                          |
| `schemas/api-errors/*` (6 modules), `approvals.ts`, `contact.ts`, `credentials.ts`, `edit-cascade/*`, `job-availability-evidence.ts`, `legends.ts`, `notification-registry/source-health-params.ts`, `pending-share.ts`, `resume-header.ts`, `salary-required.ts`, `utils/kyiv-day.ts`, `utils/source-budget.ts` |              1 type each | Contract kept. A single exported alias or helper type.                                                                                                            |

### Finance zone — not triaged for removal (out of scope)

`schemas/finance/payout.ts` (11), `finance/income.ts` (10), `finance/reports.ts` (6),
`finance/partner-accounts.ts` (2), `finance/transaction.ts` (2), `finance/enums.ts` (2),
`finance/manager-share.ts` (2), `finance/validation.ts` (1), `finance/company-account.ts` (1).

This cleanup does not edit finance and money code. Item 254 itself excludes only the open PR #1640
zone. Of these modules, `finance/income.ts` is in that PR. The wider finance exclusion follows from
the critical-zone rule (finance, transactions and company-account need a security review), and it is
a recorded assumption. Items for a finance-owned follow-up:

- `transactionAuditLogListSchema` is the only runtime export in the scan that is used nowhere, not even
  in its own file.
- `pendingSettlementListResponseSchema` is infer-only.
- `salaryMonthField` and `ON_CHAIN_TX_HASH_RE` are exported constants without an outside consumer.

## Contracts not wired — owner decision, kept

`addSeniorToDropTeamSchema` (teams), `tosAcceptanceSchema` (tos) and `listArchivedQuerySchema` (users)
have no consumer: neither the schema nor its `z.infer` alias is used. The first two flows exist
(the teams service adds a SENIOR to a DROP team, the ToS service records an acceptance), but nothing
parses a request through these schemas. Nothing reads the archived-users list query schema or its
alias either. Delete or wire them only by product decision, not by sweep.

## Removal rule applied

An export may be removed only when all of these hold:

- it is a runtime export, not a `z.infer` alias or another type;
- it has zero references, including inside its own file;
- it is not part of a request/response schema contract;
- it is outside the finance zone and outside any open PR.

No export in this scan meets all four. Exported constants that back an exported type
(`COMPLETENESS_CODES`, `RESUME_REPORT_REASONS`, `TECHNICAL_ROLE_GROUP_IDS`,
`MEETING_RECORDER_EVENT_NAMESPACE`) were kept exported. Making them module-private would delete no
code. For the three tuples, it would also take away the runtime list a consumer needs to iterate the
type's values.

## Limits of the scan

- Matching is by whole-word name. A name shared with an unrelated identifier elsewhere counts as
  referenced, so the scan can **undercount** unreferenced exports.
- Only line-start declarations are read. `export { x }` lists that do not end in `from` are not parsed.
  Today they occur only as the multi-line re-export blocks in the finance and notification-registry
  barrels.
- Dynamic access (`schemas[name]`) and references from non-JS files (docs, SQL, YAML) are not seen. Docs
  citations were checked by hand only for the runtime constants named above.

## Scan script

```js
// Unreferenced-export scan over packages/shared/src/** (backlog 254).
// An export counts as unreferenced when its name (whole word) appears in no
// other source file under apps/** or packages/**. Barrel files (only
// `export * from` / `export { } from` lines) are not references. Spec files ARE
// references, but a symbol referenced only from specs is tagged spec-only.
// Usage: node scan.mjs <repo-root> [--json out.json]
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.argv[2])
const SKIP_DIR = new Set([
  'node_modules',
  'dist',
  '.turbo',
  'build',
  'coverage',
  '.vite',
  'test-results',
  'playwright-report',
  'locales',
])
const EXT = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/
const files = []
const walk = (d) => {
  for (const n of readdirSync(d)) {
    if (SKIP_DIR.has(n)) continue
    const p = path.join(d, n)
    if (statSync(p).isDirectory()) walk(p)
    else if (EXT.test(n) && !n.endsWith('.gen.ts') && !n.endsWith('.d.ts')) files.push(p)
  }
}
walk(path.join(root, 'apps'))
walk(path.join(root, 'packages'))

const isSpec = (f) =>
  /\.(spec|test)\.[cm]?[jt]sx?$/.test(f) || f.includes(`${path.sep}apps${path.sep}e2e${path.sep}`)
const isBarrel = (t) =>
  t.split('\n').every((l) => {
    const s = l.trim()
    return !s || /^(\/\/|\/?\*)/.test(s) || /^export (\*|\{[^}]*\}|type \{[^}]*\}) from /.test(s)
  })

// Re-export statements (`export { a, b } from './x'`, `export * from './x'`,
// single- or multi-line) only forward a name; they are stripped before
// indexing so a barrel never counts as a consumer.
const REEXPORT =
  /export\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+['"][^'"]+['"];?/g
const idx = new Map() // identifier -> Set(file)
const text = new Map()
for (const f of files) {
  const t = readFileSync(f, 'utf8')
  text.set(f, t)
  if (isBarrel(t)) continue
  for (const id of new Set(t.replace(REEXPORT, '').match(/[A-Za-z_$][\w$]*/g) ?? [])) {
    if (!idx.has(id)) idx.set(id, new Set())
    idx.get(id).add(f)
  }
}

const sharedSrc = path.join(root, 'packages', 'shared', 'src') + path.sep
const DECL =
  /^export\s+(?:declare\s+)?(?:async\s+)?(const|let|var|function\*?|class|abstract\s+class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/
const out = []
let scanned = 0
for (const f of files) {
  if (!f.startsWith(sharedSrc) || isSpec(f)) continue
  const t = text.get(f)
  if (isBarrel(t)) continue
  scanned++
  for (const line of t.split('\n')) {
    const m = DECL.exec(line)
    if (!m) continue
    const name = m[2]
    const kind = /^(type|interface)$/.test(m[1]) ? 'type' : 'runtime'
    const refs = [...(idx.get(name) ?? [])].filter((x) => x !== f)
    if (refs.some((x) => !isSpec(x))) continue
    const inFile = (
      t.match(new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')) ?? []
    ).length
    out.push({
      file: path.relative(root, f),
      name,
      kind,
      specOnly: refs.length > 0,
      usedInFile: inFile > 1,
    })
  }
}

const byMod = {}
for (const o of out) {
  const k = o.file.replace(/^packages\/shared\/src\//, '')
  byMod[k] ??= { zeroRefs: 0, runtime: 0, type: 0, specOnly: 0 }
  if (o.specOnly) byMod[k].specOnly++
  else {
    byMod[k].zeroRefs++
    byMod[k][o.kind]++
  }
}
const rt = out.filter((o) => o.kind === 'runtime').length
const so = out.filter((o) => o.specOnly).length
console.log(`source files indexed: ${files.length}; shared modules scanned: ${scanned}`)
console.log(
  `zero non-spec refs: ${out.length} (runtime ${rt}, type ${out.length - rt}); spec-only among them: ${so}; zero refs at all: ${out.length - so}`,
)
console.log('zeroRefs (runtime/type) | specOnly | module')
for (const [k, v] of Object.entries(byMod).sort(
  (a, b) => b[1].zeroRefs - a[1].zeroRefs || a[0].localeCompare(b[0]),
))
  console.log(`${v.zeroRefs} (${v.runtime}/${v.type}) | ${v.specOnly} | ${k}`)
const j = process.argv.indexOf('--json')
if (j > 0) writeFileSync(process.argv[j + 1], JSON.stringify(out, null, 1))
```
