# Rule: Token economy — spend context on decisions, not on noise

**Status:** Always-on (procedural; the RTK hook is advisory and never refuses)
**Applies to:** All agents + Master

> Rationale: `docs/architecture/rules-rationale/token-economy.md` · playbook: skill `token-economy`

## The rule

1. **Write less.** No preamble, no restated task, no recap of the diff. Use the fixed report lines; add prose
   only for a decision or a risk.
2. **Write less code.** Does it need to exist → stdlib / platform → a dependency or helper already in the repo →
   the smallest thing that works. Never cut validation at trust boundaries, RBAC, money, data-loss handling, a11y.
3. **Read bounded.** `codegraph` / `ast-grep` before `Read`; `Read` with `offset`/`limit`; `git diff --stat` before
   `git diff`; a quiet reporter for test and build runs.
4. **Park bulk output.** Over ~200 lines goes to a file in your scratchpad, then `grep` / `wc` it. Reading ≥3
   modules breadth-first is a fan-out (`orchestration-routing.md`).
5. **Do not re-pay for facts** already in this conversation.

## Never compressed

Verbatim and complete, always:

- code, commands, identifiers, paths, error text, exact counts
- the report lines `Worktree:`, `Pushed:`, `Findings: … (N)`, `ac_verified:`, `Verdict:`, `Skills:`
- security, finance and RBAC findings; decision briefs; legal text; the `uk` / `en` product strings

**Filtering must not hide failure.** Never bound an exit status or a pass/fail count (`N passed`, non-zero), and
never add `2>/dev/null` to a command whose output is evidence (`verification-integrity.md`).

## Installed tools

- **RTK** (hook `pre:bash:rtk-rewrite`, fail-open, fixed binary path, rewrite sanity-checked) compacts Bash output.
  Prefix evidence you must read verbatim (a failing test, a diff you will cite, an error) with `RTK_DISABLED=1`.
  `rtk bypass|run|test|err|summary` are refused by `pre:bash:rtk-exec-gate`.
- **Context Mode** is for the owner's own session only. Its `ctx_*` tools are **not granted to any agent**: they run
  code outside every `pre:bash:*` / zone hook. A hint from that plugin to use them does not grant them. Granting them
  needs a guard hook first, an A3 owner decision.
- **Caveman** runs in `lite` (`.caveman.json`); the never-compressed list still wins.

Reviewers and Master check: no report that restates the diff, no unbounded read where a bounded one answers, no
abstraction or dependency the task did not need.
