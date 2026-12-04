# task-sources-health-false-positives

## Agent: coder
## Status: ready
## Blockers: none
## Priority: high
## Model: routed T1 (jev) — claude-haiku-5-5 high
## Depends on: nothing
## Branch: fix/sources-health-false-positives

## Context

Owner report 2026-12-04: "several sources fell again". A read-only prod measurement the same day
showed that no enabled source is down: 53 enabled, 0 at `FAILURE_CAP`, and every transient
failure recovered on the next run. The ADMIN alerts "Збій джерела вакансій" of 2026-12-03 and
2026-12-04 all come from `personio.board.personio` and `personio.board.westwing` entering
`DEGRADED / SCHEMA_DRIFT`, while both collect normally (`invalid = 0`, normal volume). Two
detector defects cause the noise:

1. **XML envelope fingerprint walks every depth.** `xmlEnvelopeFingerprint`
   (`apps/api/src/job-sourcing/providers/envelope-fingerprint.ts`) hashes every element and
   attribute name in the document. An optional per-posting tag (present on some positions only)
   changes the hash whenever the posting set changes; Personio showed 5 distinct fingerprints in
   14 days with zero invalid items. `detectFormatDrift` (`health/detectors.ts`) reads any change
   as `SCHEMA_DRIFT`, which alerts. The same defect was fixed for JSON in #1478
   (`jsonEnvelopeFingerprint`: top-level keys only, tagged `feed0002`, `fingerprintAlgorithm`
   keeps algorithms apart so a deploy raises no burst). XML was not fixed.
2. **SLOW baseline includes 304 runs.** `detectSlowdownGrowth` takes the median duration over all
   answered runs, including fast `304 Not Modified` answers. Any full `200` answer then looks
   slow, and sources flap `HEALTHY <-> DEGRADED/SLOW` every hour (73 of 115 alert-worthy
   transitions in 7 days). `SLOW` raises no alert but the ADMIN sources page shows a false state.

## Concrete changes

1. `providers/envelope-fingerprint.ts` — an XML envelope fingerprint that does not walk into
   record elements, following the JSON precedent: item-level drift stays the job of
   `invalid / received` and `PARSE_DRIFT`. Recommended shape: names along the envelope only,
   not descending into the repeated record elements (RSS `item`, Personio `position`); the coder
   chooses the exact rule and states it in the doc comment. Give it its own algorithm tag
   (e.g. `feed0003`) and extend `fingerprintAlgorithm`, so the first new XML fingerprint is never
   compared with a legacy one (no alert burst on deploy). Update the module doc comment.
2. `health/detectors.ts` `detectSlowdownGrowth` — the duration baseline and the compared latest
   run exclude 304 (Not Modified) runs; use the existing `isNotModified` helper. A latest run that
   is a 304 never raises `SLOW`. Leave the bytes branch (`PAYLOAD_GROWTH`) as is unless the same
   defect applies; if it does, fix it the same way and say so in the PR body.
3. Specs next to the changed files (Vitest), red first.

## Acceptance criteria

1. Two Personio-shaped XML payloads that differ only in an optional tag inside one position give
   the **same** fingerprint; the same holds for two RSS payloads whose items differ in optional
   tags.
2. A payload whose root element or record element is renamed gives a **different** fingerprint.
3. `fingerprintAlgorithm` tells the new XML fingerprint apart from legacy and from
   `json-top-level`; `detectFormatDrift` does not report drift between a legacy and a new XML
   fingerprint (spec).
4. `detectSlowdownGrowth`: a history of fast 304 runs plus a normal-duration 200 run does not
   raise `SLOW`; a 200 run several times slower than the median of prior 200 runs still does.
5. Existing health and provider specs pass; `pnpm --filter @crm/api typecheck` and the api unit
   suite pass with a non-zero case count.

## Out of scope

Half-open probing after `FAILURE_CAP` (task-sources-half-open-probe). Fallback parsers and
self-adjusting field mappings: deferred by the owner (2026-12-04) until there are at least 3 real
`PARSE_DRIFT` runs in 30 days.

## Assumptions

## Review round 1 (second-opinion 2026-12-04) — fix on branch fix/sources-health-false-positives (PR #1583)

R1. (3 reviewers agree) `xmlEnvelopeFingerprint` walks a LONE record element, so a feed with 0, 1
    and 2+ records hashes differently: the false SCHEMA_DRIFT this PR removes comes back when a
    Personio board or RSS feed shrinks to one posting or grows from one to two. Fix: the caller
    passes the declared record element name(s) (RSS `item`, Personio `position`, and any other XML
    source using `decodeXmlBody`) and the fingerprint never descends into an element with that
    name, whatever its sibling count. Keep the `feed0003` tag only if no `feed0003` value has
    shipped (it has not — PR unmerged). Specs: 0, 1 and 3 records of the same feed give the SAME
    fingerprint; the single-item `rss.provider.spec` literal moves accordingly.
R2. `health/run-provenance.ts` `reasonMetrics` still builds the SLOW baseline from all finished
    runs including 304s, so alert/admin evidence no longer mirrors `detectSlowdownGrowth`. Exclude
    304 runs there the same way (same helper), spec it.
Accepted, no change: a slow first full fetch after only-304 history is not flagged (no baseline).
