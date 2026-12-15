# Rationale: doc-durability

Rationale layer for `.claude/rules/common/doc-durability.md`. Not auto-loaded — read on demand.

---

## Provenance

Study of `mattpocock/skills` (`triage/AGENT-BRIEF.md`, "durability over precision"). ADR:
`docs/architecture/2026-08-22-afk-pipeline-migration.md` item 9.

## The cost that triggered it

Part of the 2026-08-17 session went to **live re-reading of `origin/main`** just to answer "which
backlog coordinates are still correct". The findings themselves were fine; their addresses had rotted,
and nothing in the records announced that. Verification cost more than the original finding had.

## Why task files are excluded rather than exempted "for convenience"

The orchestrator's coordinator discipline positively **requires** concrete paths and line numbers in a
task file: they are the evidence that Master synthesized the finding himself rather than handing the
executor a vague direction and the job of understanding it. Forbidding coordinates there would mean
fixing one rule by breaking another.

Hence the boundary runs along **lifespan**, not along document type — a task file is read the same day
it is written, so coordinate rot has no time to occur.

## Absolute claims and complete lists (added 2026-12-15, backlog 270 and 285)

Both are claims a careful reader **confirms** instead of checking. An absolute reads as more
authoritative than the qualified version, so an author who has already measured the narrower truth
can still ship the absolute at the summarising step: a dependency review named two entity-bearing
parser options in its body and opened with "no option can resolve an entity". A reviewer reading the
two together harmonises them; only an attempt to falsify the headline surfaced it. A rejection by
adjective ("slowest, lax") has the same shape: the measured record was sharper and nobody could
re-derive the adjective.

A list that is true as far as it goes survives the reader who would catch a false one: a PR body
listed five cache-key fields, all true, and omitted `query`, so two sources on one board shared a
cache entry. The repair is construction: derive the list from the thing it describes, or attach the
command that re-derives it, so no reader has to keep it in step by care.

## Sources

- `mattpocock/skills` — `triage/AGENT-BRIEF.md` ("durability over precision").
- ADR `docs/architecture/2026-08-22-afk-pipeline-migration.md` item 9.
- Session 2026-08-17 — the backlog coordinate re-verification cost.

## Moved from the rule 2026-10-31

Narrative blocks removed verbatim from the always-on rule to cut per-request bytes. Nothing normative was removed.

The error is not in precision but in the **choice of carrier for precision**: a path and a line number
are a property of the working copy at the moment of writing, not a property of the finding.
