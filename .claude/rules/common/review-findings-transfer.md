# Rule: Transferring review findings into the task — by identifier, with a report on each

**Status:** On-demand (not auto-loaded: listed in `claudeMdExcludes`, `.claude/settings.json`). Read it when writing, transferring or fixing review findings. Procedural gate; observability — identifier reconciliation, see below.
**Applies to:** code-reviewer, security-reviewer, spec-reviewer, copy-reviewer, ui-ux-designer (Mode B), manual-qa — all number; Master / orchestrator transfer; Coder / any executor of a fix task reports

> Rationale: `docs/architecture/rules-rationale/review-findings-transfer.md`

---

## Why

The review → fix-task channel had no gate and rested on attentiveness; it failed (PR #504).

The rule "all H/M/L findings are resolved before merge" (`contracts.md` §4; "resolved" = fixed, refuted with evidence, or decided by the owner) covers the _result_; this file covers the _channel_ — a lost finding is not in the list that gets reconciled.

---

## The rule

### 1. The reviewer numbers the findings

Each finding in the review body gets a **stable identifier** of the form `<ROLE>-<SEV>-<N>`:

```
CR-H-1   code-reviewer, HIGH, first
CR-M-2   code-reviewer, MED
SR-H-1   security-reviewer, HIGH
SPEC-H-1 spec-reviewer, HIGH
UX-M-2   ui-ux-designer (Mode B), MED
QA-H-1   manual-qa, HIGH
COPY-L-3 copy-reviewer, LOW
CR-LC-1  code-reviewer, low confidence: only on the `Low:` line of the summary to Master
```

**The full list of prefixes — one per aggregate axis.** A UI PR collects up to six verdicts, and until
an axis has a prefix, the arithmetic reconciliation below does not work for it: a finding is lost by
exactly the channel for which the rule was created.

| Axis                 | Prefix  | Verdict line                           |
| -------------------- | ------- | -------------------------------------- |
| `code-reviewer`      | `CR-`   | `Verdict: APPROVE \| BLOCK`            |
| `security-reviewer`  | `SR-`   | `Security Review: APPROVE \| BLOCK`    |
| `spec-reviewer`      | `SPEC-` | `Spec Review: PASS \| ISSUES \| BLOCK` |
| `ui-ux-designer` (B) | `UX-`   | `Design Review:` + `Fidelity:`         |
| `manual-qa`          | `QA-`   | the report's severity table            |
| `copy-reviewer`      | `COPY-` | `Copy Review: PASS \| ISSUES \| BLOCK` |

A concurrency (race) finding carries a tag after its identifier, on the finding line:

```
CR-L-2 [CONC writer=ADMIN impact=none conf=MED]
SR-H-1 [CONC writer=SENIOR impact=rbac conf=HIGH]
```

`writer` = the role of the concurrent writer the race needs (`ADMIN` means the ADMIN role only);
`impact` = `none | data | rbac | money`; `conf` = the reviewer's confidence, `HIGH | MED | LOW`. For a
`[CONC]` finding `<SEV>` follows impact, and every one is posted whatever its confidence. A
LOW-race one (severity L, `writer=ADMIN`, `impact=none`) never counts toward
`Verdict: BLOCK`, whatever its `conf=`; any other counts only at `conf=HIGH` (`contracts.md` §4.2). An `impact=none` finding whose effect still rates above L
(e.g. a user-visible 500) carries that higher severity and is not LOW-race eligible. The
`Findings:` control line carries bare identifiers, never the tag, so its count stays arithmetic.
Master applies the LOW-race rule only on the originating reviewer's tag, copied verbatim into the ledger
finding row (on any mismatch the review body wins); only a `review`-skill finding gets its tag from
Master after verification (`contracts.md` §4.2).

The identifier is set **at the moment of writing the review** — not retroactively during transfer.
Otherwise the same person who loses a finding is the one numbering it.

At the end of the review body — a control line:

```
Findings: CR-H-1, CR-H-2, CR-M-1, CR-M-2 (4)
```

Give every finding its id where you write it, in every section including prose ones. Ids stay per severity (`CR-H-1`, `CR-M-1`, …); the `(N)` of the count line counts across all sections.

A finding states the channel and the invariant to restore, not the mechanics: the executor chooses the mechanics, and the round-2 check verifies the invariant, not the mechanics.

### 2. The orchestrator transfers as a list, not a retelling

The fix task contains **all** identifiers from the control line, plus the confirmed ones from the
`Low:` line of each reviewer's summary to Master (every id on that line gets a ledger outcome). Only a refuted
finding or an owner decision leaves one undone, and its line says so; a silent disappearance is not
legitimate.

### 3. The executor reports on each one

In the report and in the PR body — a line for **each** identifier, including refusals:

```
CR-H-1  done   — <what was done>
CR-H-2  done   — <what was done>
CR-M-1  not done — refuted: <evidence it is not a defect>
CR-L-2  not done — owner decision <ref>
```

These are the only two reasons not to do one. "Out of scope", "separate task", "pre-existing" and "minor"
are not reasons (owner decision 2026-12-27). A missing line is not an answer either.

Only the owner defers a requirement. One the owner deferred names the decision and the backlog item or task file that explicitly owns it — never a plan section; the reviewer checks that the target exists **and** that the target's own description contains the deferred item. A target without the item is a drop, not a deferral.

## How we know it is violated

A miss is visible by **arithmetic**, not attentiveness:

| What is reconciled                                                                    | Who                           |
| ------------------------------------------------------------------------------------- | ----------------------------- |
| the number of identifiers in the review's `Findings:` == the number in the fix task   | Master when creating the task |
| the number of lines in the executor's report == the number of identifiers in the task | Master at acceptance          |
| every identifier from the review appears in the report                                | Master at acceptance          |

A mismatch is not "probably a trifle" but an unclosed finding until proof to the contrary.

## Mechanical check — deliberately NOT a CI gate

**Decision:** arithmetic reconciliation + the `Findings:` control line; no CI parser (reasons and the reconsider condition: rationale file).

## Related rules

- `.claude/rules/common/agent-isolation.md` — an adjacent channel without a gate (the same family of defects).
- `.claude/skills/code-review-discipline/SKILL.md` §7 — how to number when writing a review.
- `.claude/agents/contracts.md` §4 — aggregate verdict; "all H/M/L closed before merge" (the result, not the channel); §4.2 — fix-round convergence and the LOW-race rule.
- `.claude/rules/common/verification-integrity.md` — the `Findings: … (N)` line as a checkable assertion.
