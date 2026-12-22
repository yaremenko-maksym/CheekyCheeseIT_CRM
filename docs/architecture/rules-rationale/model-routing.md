# Rationale: model-routing

Rationale layer for `.claude/rules/common/model-routing.md`. Not auto-loaded — read on demand when
you need to know **why** a routing rule says what it says, or before changing one.

**Source:** USER request 2026-06-11 (token optimization) + owner feedback 2026-10-03 / 2026-10-04 +
the orchestrator-session measurement 2026-09-21.

---

## Price table the rule was written against

Prices per 1M tokens (input/output), as of 2026-06-11:

| Model      | Input | Output |
| ---------- | ----- | ------ |
| Fable 5    | $10   | $50    |
| Opus 4.8   | $5    | $25    |
| Sonnet 4.6 | $3    | $15    |
| Haiku 4.5  | $1    | $5     |

The "1.7×" in the original static-assignment table referred to the Opus/Sonnet input ratio.

## Why the minimally sufficient model became the DEFAULT (owner feedback 2026-10-03)

The earlier wording framed the cheap tier as a permissible option and the strong tier as the safe
choice. In practice that read as "take the strong one unless you have a reason not to", and on a
project this size overpaying a tier on every mechanical task became the main expense line. Verbatim
direction from the owner: the cheapest tier that is **guaranteed** to suffice is tried first; strong
and new model versions are for the complex or for after the weaker one failed — not by default.

## Why reviewers were moved OFF opus (owner feedback 2026-10-04)

The edition before 2026-10-04 kept `copy-reviewer` and `security-reviewer` on **opus**, reasoning
that "security and text quality in five languages — judgment, not mechanics; the defect is caught by
no check". This bred overspend: expensive models went to text review that does not justify them.
Verbatim from the owner: "a copywriting task is not the level of such models."

The reconsidered reasoning, per axis:

- **copy-reviewer.** Detecting Russianisms (the Russian-only Cyrillic letters absent from Ukrainian,
  per the guard — the canonical literal glyphs live in `russian-language.md`) plus checking against
  the `_Avoid_` list in `CONTEXT.md` is essentially mechanical list-work. Bulky or nuanced text (a
  5-language landing, "reads like a translation") still earns sonnet.
- **code-reviewer / spec-reviewer.** A diff where statuses did not shift, uk strings changed and
  tests were updated is a mechanical reconciliation; a diff with real logic is not.
- **security-reviewer.** A text-only or low-logic migration is a checklist check (logic/statuses
  unchanged, no leak into params). A really risky surface — new auth logic, money movement, crypto
  contracts — is not, and keeps sonnet/opus.
- **The compensating mechanism** is that the orchestrator verifies the aggregate itself. A cheap
  reviewer plus orchestrator reconciliation is cheaper than an expensive reviewer, and the
  reconciliation was already mandatory (`review-findings-transfer.md`).

**Authoring vs review** is the distinction that makes the downgrade safe: generating a quality
bilingual catalog needs sonnet (haiku stumbled — incident #761), but _verifying_ a catalog against a
list is mechanics.

### A stale table was removed from the core file (2026-10-16)

Until this restructure the core rule carried **two** reviewer tier tables that contradicted each
other: the 2026-10-04 section above (copy/security → haiku for the simple case) and, further down
under "Dynamic overrides", the pre-2026-10-04 table asserting `security-reviewer, copy-reviewer →
**opus**` with the rationale "Security and text quality in five languages — judgment, not mechanics".

The second table was the thing the 2026-10-04 feedback superseded; it was simply never deleted. Both
were always-on, so an agent reading the file could legitimately justify either tier. The restructure
keeps **one** reviewer table — the operative 2026-10-04 one — and records the removed table here.
This was flagged in the PR body rather than resolved silently, because it is a behaviour change, not
a formatting change.

## The measurement behind the token diet (2026-09-21)

An analysis of one internationalization loop session, from its start through all compacts:

| Actor                     | Figure                                                       |
| ------------------------- | ------------------------------------------------------------ |
| Orchestrator (Fable)      | **10,937 turns**, 14M output tokens, **5.86 bn cache reads** |
| Coders (Sonnet, 156 runs) | **33.8 bn cache reads**                                      |

In the equivalent of API prices the orchestrator's _output_ was ~8% of the sum; the rest was
re-reading 300–500k tokens of context on every turn. Hundreds of turns were an "I'm waiting" answer
to a monitor event ("CI: success", "Deploy: success"). The coders' figure came from fix rounds on 26
findings and ~1000 tool calls on a single agent.

The owner's conclusion and the analysis's coincided: **the expensive thing is not the intellect, but
the number of turns × the context size.** The cascade "cheap model by default, expensive by
necessity" already existed in the rule; the leak was in the orchestrator's mechanics and in the
length of tasks. Hence the diet table in the core rule — every row of it is a turn-count or
context-size lever, not an intelligence lever.

Two numbers drive specific rows:

- **26 findings = ~1000 tool calls and 20+ bn cache tokens on one coder** → the `≤ ~10 findings`
  per fix round rule, and the split into 2–3 coders by disjoint file groups.
- **55k tokens of memory index × every turn** → the rule to archive closed projects older than a
  quarter out of the loaded index.

## Why there is no gate on the token diet

Every row of the diet table is observable only across a transcript, after the fact: a "waiting" turn,
a monitor echoing every check, a fix-task control line with N > 12, a loop session on Fable. A hook
sees one tool call, not a turn pattern, so a mechanical check would have to score prose. The cost of
a violation is counted in tokens afterwards and is visible in the usage report, which makes the
after-the-fact check sufficient — this is the same reasoning as in
`review-findings-transfer.md` §"Mechanical check".

## Sources

- USER request 2026-06-11 (token optimization) — the original rule.
- Owner feedback 2026-10-03 — minimally sufficient model as the default.
- Owner feedback 2026-10-04 — reviewers off opus; lower model versions by default.
- Orchestrator session measurement 2026-09-21 — the token diet.
- Incident #761 — haiku stumbled on _authoring_ a bilingual catalog.

## Moved from the rule 2026-10-31

Narrative blocks removed verbatim from the always-on rule to cut per-request bytes. Nothing normative was removed.

## USER main session (recommendation; chosen via `/model`)

- **Fable 5** — system audits, architectural decisions, complex cross-module debugging, meta-optimizations of processes.
- **Opus 4.8** — ordinary orchestration days (may use `/fast`). **Loop mode (merge on readiness, fix
  rounds, CI monitors) is an orchestration day by definition**, not an audit: the session switches to
  Opus before the cycle starts.
- **Sonnet 4.6** — the light track: docs, small edits, routine operations.

---

The catch: the tier aliases (`sonnet`/`opus` in `Agent()` and in frontmatter) resolve to the
**newest** version (5.x). Two separate levers:

- **The tier** (haiku < sonnet < opus < fable) — from `Agent(model=)`. The MAIN saving: minimal
  sufficient tier, never fable.
- **The minor version** (4.x vs 5.x behind the alias) — set by the Claude Code config (default model /
  subagents), NOT by a dispatch parameter (the enum accepts only tier aliases). Keep the default on
  4.x; 5+/fable deliberately and rarely.

**Superseded 2026-12-22** (owner-approved cleanup for Opus 5.6): `jev route` names the exact version, so the
"4.x by default" advice contradicted it. The tier lever is unchanged.

---

A turn of the orchestrator whose body is one sentence "waiting for …" after a monitor event; a
monitor with an `echo` on every check; a fix-task with a control line `(N)` at N > 12 without
splitting; a loop-mode session on Fable (visible in the model menu). Checked by eye over the
transcript — there is no gate, and none is needed: the cost of a violation is counted in tokens
after the fact, not caught before.

## Moved from the rule 2026-10-31

Narrative blocks removed verbatim from the always-on rule to cut per-request bytes. Nothing normative was removed.

The expensive thing is not the intellect, but **the number of turns × the context size**.

- The orchestrator's model: a loop/orchestration day — **Opus**; Fable — audit/architecture/complex debug
- CI/deploy monitors — **Only terminal events**: one output on completion (result + head + `mergeStateStatus`), not on every check
- A non-terminal event — **Do not answer with text.** An "I'm waiting" turn is an error, not politeness
- A fix round for a coder — **≤ ~10 findings**; more — 2–3 coders by file groups (disjoint)
- Agent mechanics — **haiku** + an auto-gate: merge `origin/main`, cleanup, edits by an exact list
- Delta review rounds — copy-reviewer on the **delta** (checking its own findings are closed) — `model="sonnet"`; the first copy round and any security round — Opus
- Permanent context — The orchestrator's memory index — compact: closed projects older than a quarter into an archive file not loaded into the session

## Moved from the rule 2026-10-31

Narrative blocks removed verbatim from the always-on rule to cut per-request bytes. Nothing normative was removed.

- The orchestrator verifies the aggregate itself: a cheap reviewer + orchestrator reconciliation is
  cheaper than an expensive reviewer.
