# Rationale: review-findings-transfer

Rationale layer for `.claude/rules/common/review-findings-transfer.md`. Not auto-loaded — read on demand.

**Source:** PR #504, 2026-08-11.

---

## The incident

While compiling the "what to finish" list, the orchestrator lost a security finding — a glyph-check
bypass. It did **not** reject it as insignificant; it simply did not transfer it. The coder naturally
did not do it. It was caught only by reconciling the executor's report against the original review —
**on the ninth round.**

That is the shape of the defect this rule addresses: not a judgment error, not a disagreement, but a
silent disappearance in a hand-off channel that had no gate on it, in a task that had already been
through eight rounds of scrutiny.

## Why the prefix list was extended (2026-08-22)

The rule was created after the lost security finding, so it initially carried only the prefixes of the
axes involved in that incident. But a UI PR collects up to **six** verdicts, and two of the four axes
in the UI aggregate (`ui-ux-designer` Mode B, `manual-qa`) had no prefix — plus `spec-reviewer` was a
newly added axis.

Until an axis has a prefix, the arithmetic reconciliation does not work for it, which means a finding
on that axis is lost by exactly the channel the rule was created to protect. The extension (`SPEC-`,
`UX-`, `QA-`) is therefore a completion of the existing rule, not a new rule.

## Mechanical check: decision and rationale (AC9)

**Decision: we do NOT introduce a fully mechanical CI gate. We introduce the arithmetic reconciliation
in the Master aggregate + the `Findings:` control line, which makes this reconciliation a one-liner.**

Rationale — why not CI:

1. **There is nothing to compare against.** The executor's report lives in the agent chat and in the
   PR body, the review — in GitHub. CI sees only the PR. The gate would have to be fed the review body
   via the API and parse the free markdown of two different agents — i.e. a gate on text formatting,
   not on substance.
2. **It would catch formatting, not the loss.** A reviewer who forgot to put `Findings:` reddens the
   PR; an orchestrator who lost a finding but rewrote the line — does not. This is a negative sample:
   noisy on the harmless, silent on the dangerous. Exactly the class of checks we spent a month
   cleaning out.
3. **The cheap part already gives ~the whole effect.** The control line `Findings: … (N)` turns the
   reconciliation into a comparison of two numbers. The cost — one line per review; the cost of a CI
   gate — a parser plus its own false positives.

### What would make a mechanical check justified

Reconsider if this happens: **a repeated loss of a finding _with_ the control line present** — i.e.
proof that the arithmetic is not being done either.

Then the check would be placed not on text but on **structure**: the reviewer posts findings as a
machine-readable block (JSON in `<!-- findings: [...] -->`), and CI compares the identifier sets review
↔ PR body. That becomes cheaper only after the format is already observed in practice — which is why
it is a contingency and not a plan.

## The device, named

This rule and `autonomy-levels.md` use the same device: **arithmetic instead of attentiveness.** A
count that must match is checkable by someone who was not in the session and has no opinion about the
content. `Findings: … (N)` and the `## Assumptions` line are the same invention applied to two
different channels. `agent-isolation.md` rules 7–8 use the third instance of it (the mandatory
`Worktree:` report line).

## Sources

- PR #504 (2026-08-11) — the lost glyph-check bypass finding.
- `docs/architecture/2026-08-17-agent-collision-mechanics.md` §AC7–AC9.

## Moved from the rule 2026-10-31

Narrative blocks removed verbatim from the always-on rule to cut per-request bytes. Nothing normative was removed.

The existing rule "all H/M/L findings are resolved before merge" (`feedback_reviewer_findings`,
aggregate verdict in `contracts.md`) is **not duplicated** here: it is about the _result_ (nothing
left unclosed), while this file is about the _channel_ (nothing lost along the way). A lost finding
passes the first rule unnoticed, because it is simply not in the list that gets reconciled.

---

**Decision: the arithmetic reconciliation above + the `Findings:` control line, which makes that
reconciliation a one-liner. No CI parser.** The three reasons (nothing to compare against; it would
catch formatting rather than loss; the cheap part already gives ~the whole effect) and the condition
under which to reconsider are in the rationale file.

## Moved from the rule 2026-10-31

Narrative blocks removed verbatim from the always-on rule to cut per-request bytes. Nothing normative was removed.

We have gates on code, tests, guards, measurements — and not one on "all review findings reached the
task". The review → fix-task channel rested on attentiveness, and it failed.

## Moved from the rule 2026-10-31

Narrative blocks removed verbatim from the always-on rule to cut per-request bytes. Nothing normative was removed.

the `Findings: … (N)` control line generalised:
an assertion a reader can check in one command, in place of a claim they must believe.

## Fix-round convergence (2026-12-01, PR #1559)

**Incident.** The MANAGER-role PR (teams, projects and users write paths in one PR) went through more
than seven review rounds. From the third round on, almost every finding was the same class: a
check-then-write race (role, "is this my user", `archivedAt`, lock order) under concurrent writes.

**Causes.** No concurrency model existed before the code, so lock order and the line between
lock-guaranteed and best-effort invariants were invented per round. Each round fixed one path; the
reviewer then found the sibling path, and each new lock opened new surface (a missing re-read under
the lock, a lock-order inversion with advisory locks). Reviewers saw only the round's delta. Fix rounds
started before every review for the head was in, so late findings spawned another round. "All H/M/L
resolved" had no floor: a LOW race that needs a concurrent ADMIN write and loses no data can be found
forever.

**Response.** `contracts.md` §2.3 (a `## Concurrency design` section and one helper, before code),
§2.1 (one domain per PR), §4.2 (one fix round per complete review set, whole-PR review against the
design, the `[CONC]` tag, the owner-approved stop rule, same-class escalation). This rule gained the
`[CONC writer=<role> impact=<...>]` tag and the "Accepted (stop rule)" report line, so a stop-rule
finding still keeps its identifier and its line: closed on the record, never silently dropped.

**Fix round 1 (PR #1562 review).** The stop rule applies only on the originating reviewer's tag, and
only to writer=ADMIN (the role, not "privileged") with impact=none; anything else is an ordinary
finding. `[CONC]` severity is impact, and every `[CONC]` finding is posted regardless of confidence,
because the reviewers' Pre-Report Gate used LOW for confidence and would have hidden exactly these.
Accepted best-effort entries need an id, a backlog reference and a stop-rule fit. Same-class
escalation and the `review_rounds >= 3` breaker merged into one A3 escalation. "Fewer open findings
per round" became the goal the devices enforce, because it had no countable unit.

**Fix round 2 (PR #1562 review).** Only a security-reviewer finding of severity HIGH/MED starts a round before the
review set is complete; a correctness `Verdict: BLOCK` waits for the set like any other finding, so
one round still carries every finding of the head. The `[CONC]` tag gained `conf=`: every race is
posted, but only `conf=HIGH` counts toward `Verdict: BLOCK` (narrowed in fix round 5: a stop-rule-eligible race never counts), and a security-reviewer race at
`conf=HIGH` / `MED` stays outside the stop rule (superseded in fix round 4). "Accepted by design" was narrowed to races that meet
the stop rule themselves. The Concurrency design became Master-edited only, with the PR-body copy
winning, so the design reviewers check against has one author and one authoritative copy.
Escalation counts the third or any later round, and stop-rule acceptances do not count toward a
class, so an accepted race cannot itself trigger an owner escalation.

**Fix round 3 (PR #1562 review).** Three words had drifted. `review_rounds` was defined per event in
one place and per head in another, and the §6 row still said "3 times in a row"; it became one counter
(distinct heads with a blocking code, security or spec verdict) that every user cites. Spec reviews
posted a fourth verdict word (`FAIL`) because a dispatch brief offered it, so the vocabulary is pinned to
`PASS | ISSUES | BLOCK` and the brief must name it. "Security HIGH/MED" was read as confidence by one
reviewer and severity by another; it now always means severity, and stop-rule eligibility became one
tag check (severity L, `writer=ADMIN`, `impact=none`, plus `conf=LOW` for security; the `conf=LOW` clause superseded in fix round 4) with the eligible
set unchanged. A `[CONC]` finding that fails the check goes into the fix task even under `APPROVE`.
The ledger gained a fixed home, a class id per finding (so escalation is auditable), a design-review
row (so whole-PR review has an artifact) and the owner's answer as an `Owner decision:` line. The
Concurrency design is frozen while a set runs, so all reviews of one head judge the same design.

**Fix round 4 (PR #1562 review, 2026-12-02).** The security `conf=LOW` condition was dropped
(R4-CR-M-2): severity already excludes every security HIGH / MED finding, so a confidence clause on
top of it only narrowed the owner's rule. Eligibility is one tag check: severity L, `writer=ADMIN`,
`impact=none`.

**Fix round 5 (PR #1562 review, 2026-12-02).** A stop-rule-eligible `[CONC]` finding never counts
toward `Verdict: BLOCK` and never moves `review_rounds`, whatever its `conf=`; a review whose only blocking candidates are eligible `[CONC]` findings is `Verdict: APPROVE`, and the `### Accepted (stop rule)` PR-body line is the record. Otherwise an eligible `conf=HIGH` race would block the PR and count a round that
the stop rule exists to prevent. "Counts toward BLOCK at `conf=HIGH`" now applies only to findings
that fail the stop-rule check.

**Fix round 6 (PR #1562 review, 2026-12-02).** The ledger finding row carries the full `[CONC ...]`
tag, and the stop-rule check reads that row. User Testing fixes got their own section in
`task-fix-pr-<N>.md`, outside the ledger, so they never move `review_rounds`.

**Fix round 7 (PR #1562 review, 2026-12-02).** The label and User Testing gate became one general §4
paragraph: a single approving verdict only counts toward the complete review set, and reviewers no
longer set `awaiting-pm-review` themselves. "Open fix-task" is now read off the ledger (a Coder item
without `@ <sha>`, or an unresolved Master row). A QA pass inside the review set produces ledger
findings, and the ledger tag is a verbatim copy of the reviewer's tag.

**Verification condition.** On a critical-zone PR with a Concurrency design, no fix round contains
only findings the stop rule would close (severity-L `[CONC]` findings tagged `writer=ADMIN impact=none`),
and the PR body's `### Accepted (stop rule)` section lists every stop-rule acceptance with a backlog
reference. Every round has a `task-fix-pr-<N>.md` whose `## Review set ledger` carries a class id per
finding, so a repeated class is a string match across round blocks; it is one file per PR, with one
`### Round <R> — head <sha>` block appended per round.

## Backlog closeout 2026-12-15 (items 118, 151, 290)

**118 — number as you write.** On #613 the `Findings:` line was present and still did not match the body: the reviewer numbered the findings inside the "non-critical remarks" section, while one more lay in a prose section the numbering step did not reach. The loss occurred exactly at the section boundary, where "numbered the section" replaced "numbered every finding". Numbering every finding where it is written, in every section, removes the boundary as a place to stop (ids stay per severity, `CR-M-1` after `CR-H-2`; only the count line counts across sections); the arithmetic check still caught the miss and confirms its value rather than calling for a machine gate.

**151 — state the invariant, not the mechanics.** On #650 a first-round security finding prescribed truncating signal-cli output for error channels; the coder applied truncation to all stdout and blinded a version check. The finding named mechanics where it should have named the channel and the invariant. Fix instructions carry the invariant and leave the mechanics to the executor; a second-round reviewer checks that the invariant holds, not that their own hinted mechanics were copied.

**290 — a deferral names an owner.** Task 2.4b deferred byte-faithful feed decoding to a task that had no bytes or charset item, while the plan put charset in a different task. Nothing tracked the requirement and it would have fallen between the two. A destination that is never checked is indistinguishable from a decision not to do the work, so a deferral must name a backlog item or task file that contains a matching item, and the reviewer verifies that target before accepting the deferral.

**Owner decision 2026-12-27 — nothing is deferred.** The stop rule described above and every other route from a review into the backlog are repealed: small findings sent to "later" had grown `BACKLOG-followups.md` past 11,000 lines. A finding is now fixed on the PR, refuted with evidence, or decided by the owner. The LOW-race tag check stays only so that such a race does not block the verdict or move `review_rounds`; same-class escalation is what stops a loop of point fixes. Passages above that mention "Accepted (stop rule)" are history.
