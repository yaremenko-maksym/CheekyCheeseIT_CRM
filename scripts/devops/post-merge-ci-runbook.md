# Post-merge CI — runbook

> **Scope:** task-infra-post-merge-ci (2026-07-27). Validates the actual state of
> `main` after a merge and alerts on a red main.
> Workflows: `.github/workflows/ci.yml` (jobs `quality` / `integration` /
> `mutation` / `e2e` / `post_merge_alert`), `.github/workflows/auto-merge-on-label.yml`,
> `.github/workflows/owner-verdict-merge.yml`.
> `mutation` split out of `quality` 2026-09-03 (task-infra-split-mutation-gate)
> and added to `post_merge_alert`'s `needs` at the same time — see that job's
> own comment in ci.yml for why.
> Alert script: `scripts/devops/post-merge-alert.sh` (shared by every alerting
> workflow, see §4.3) + `scripts/devops/resolve-alert-channel.sh`.

---

## 1. The problem this closes

Checks used to run only on `pull_request`: against the merge commit of the PR, not
against the `main` that the merge produced. When two PRs are green on their own but
conflict **semantically** (git would catch a textual conflict), the breakage was
found only on the next PR. Production was already deployed by then, because the
deploy starts right after the merge.

### 1.1 Why `push: branches: [main]` did not help

The `push: branches: [main]` trigger was in `ci.yml` **from the first commit** of the
repository, and still the last CI run on main was dated **2026-06-13**. The cause:
every merge is a squash by a merge workflow through `GITHUB_TOKEN`, and GitHub
**creates no push event** for pushes made with `GITHUB_TOKEN` (anti-recursion). So
the trigger was dead: it fired only on a manual push or on a merge by the owner in
the UI.

The deploy had already met and solved the same problem (see the header of
`deploy.yml`, channel 2): `workflow_dispatch` is the documented exception to
anti-recursion. The same remedy is used here.

**Lesson for future tasks:** a `push:` trigger in a workflow does NOT mean that it
fires. Check it by fact: `gh run list --branch main --workflow=<wf>`.

---

## 2. How it works now

| Event                                       | What fires                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------- |
| Merge by the `merge-approved` label (usual) | `auto-merge-on-label.yml` → squash → dispatches (below)                   |
| Merge by the owner's verdict                | `owner-verdict-merge.yml` → squash → dispatches (below)                   |
| Manual push / UI merge / revert by a person | the native `push` trigger of `ci.yml`, `deploy.yml` and `labels-sync.yml` |
| Manual run                                  | `gh workflow run ci.yml --ref main`                                       |

**Both merge workflows dispatch the same runs:** `ci.yml` always, `deploy.yml` unless
the PR is docs-only (its files all match the `paths-ignore` of `deploy.yml`), and
`labels-sync.yml` when the PR changes `.github/labels.yml`. `ci.yml` itself merges
nothing: its former `auto_merge` job was **removed** on 2026-07-27, so that a workflow
with a `pull_request` trigger holds no write permission it does not need. The
reason and a checklist are in the comment at the place of the removed job.

**Every dispatch is gated on a merge explicitly** (`if: always() &&
((steps.squash.outcome == 'success' && steps.squash.outputs.merged == 'true') ||
steps.landed.outputs.merged == 'true')`, where `landed` is the read after a cancelled merge
step), not on the default `success()` of the earlier steps, and a failed dispatch does not stop
the others.
They used to form a chain: the deploy dispatch failed → the CI dispatch step did not run at all → there was no
post-merge validation and nothing said so. `auto-merge-on-label.yml` also retries each
dispatch and confirms that the CI run started. The merge script sets `merged=true` only
after a merge.

**A run cancelled during the merge step** (both workflows) may have merged without that
output. It reads the PR for about a minute (up to 150 s when the reads hang). A merged PR
gets the dispatches, one try each. The label workflow does not look the CI run up then.
If the PR does not read as merged, the run dispatches nothing and prints a warning with the
commands to run by hand, because GitHub may still finish the merge call. GitHub ends a
cancelled job 5 minutes after the cancel, and these step limits fit inside that. In the label
workflow, a cancel that arrives while the ordinary dispatches are already running gets the same
5 minutes, which is less than their worst case. `deploy.yml` is dispatched first for that
reason, then `ci.yml` and `labels-sync.yml`. The label workflow looks the CI run up last, so a
cancel during that check drops no dispatch.

A label merge that was called off (the label is gone, a blocking label was added, the PR is
closed, its base is no longer `main` or its head moved) says so on the PR and dispatches
nothing. It ends green, unless that comment cannot be posted on a PR that is not merged.
The owner-verdict merge is also not made when the PR no longer targets `main`.

There is no double run: a squash by `GITHUB_TOKEN` gives no push event (only the
dispatch works), and a manual push gives a push event (no dispatch). The header of
`deploy.yml` uses the same argument.

### 2.1 What runs post-merge

**The full set:** `quality` (typecheck / lint / unit) + `integration` (Postgres) +
`mutation` (the suppression scan; the `--changed` gate itself is PR-only and does not
run on a push, see `mutation-gate-runbook.md`) + `timing_specs` + all E2E shards.
Nothing is cut; §3 explains why.

`Lighthouse` (`lighthouse.yml`) is **left out** of post-merge on purpose: it is a PR
gate scoped to `apps/landing/**`, with thresholds sensitive to runner noise
(`numberOfRuns=5` + the median exist for that reason). A red Lighthouse on main would
cause alert fatigue on a signal that is not about correctness. Production performance
is watched separately.

### 2.2 Scope resolution (an important detail)

`dorny/paths-filter` runs **only on `pull_request`**. On a push or a dispatch the
scope is forced to `code=true` by the step `Resolve run scope`, which is in every job
of `ci.yml` that uses the filter.

The reason: paths-filter builds its range from base..head of the PR. Outside a PR it
compares the default branch with itself, and a wrong guess there gives "no changes" →
the whole post-merge run short-circuits into a **silent green**. That is exactly the
outcome this check exists to prevent, so outside a PR the scope is set, not derived.

The price: a docs-only merge runs the full set too. Minutes on a public repo are
free, so the trade is accepted knowingly.

The resolved scope is shown in the Job Summary of the run (`### CI scope`). If a
post-merge run ever does short-circuit, it is visible there and not hidden behind a
green tick.

---

## 3. Cost (why nothing is cut)

Measured on a real **post-merge** run (`gh run view 30262209085`, the merge of
PR #441, 2026-07-27): 12 jobs, the longest ~5 min, **~33 job-minutes** in total,
wall-clock **~5 min** (everything in parallel).

> The first version of this file cited run `30244912815` and gave "~22 job-min /
> ~10 min wall-clock". An audit showed that it was a `pull_request` run (not
> post-merge) and that both numbers were wrong: it really took 27.4 job-min and
> 4 min 46 s. So the job-minutes were understated and the wall-clock was doubled: a
> post-merge run is **faster** than the runbook promised. The numbers above were
> measured again on the right run.

The repository is **public** → GitHub Actions minutes on standard runners are
**free**. A post-merge run costs no money, so cutting it to "typecheck/lint/unit
only", or running it every N hours, weakens the signal and saves nothing.

What it does cost: runner concurrency (a post-merge run shares the pool with the CI
of active PRs) and alert fatigue. Hence a run **per merge**, not on a schedule (a
schedule is worse: the breakage lives in production longer, and the link to a
specific merge is lost).

**If the picture changes** (the repo becomes private, or we hit the concurrency
limits), cut in this order: (1) drop the `landing` and `misc` shards from
post-merge, (2) keep only `quality` + `integration` + the `drop-finance` shard (the
money path), (3) move E2E to a schedule every 6 hours and keep
`quality`/`integration` on every merge.

---

## 4. The red-main alert

Job `post_merge_alert` (`ci.yml`) rolls up five legs (`quality` /
`integration` / `e2e_summary` / `mutation_summary` / `timing_specs`;
`mutation` was added 2026-09-03, task-infra-split-mutation-gate) and calls
`scripts/devops/post-merge-alert.sh`.

**Channel:** the private repo `yaremenko-maksym/cheekycheese-telemetry` through
`TELEMETRY_ISSUES_PAT` (the secret telemetry-digest also uses); this is the channel
that is really read. If the PAT is missing **or does not work**, the alert **falls
back** to an issue in the public `CheekyCheeseIT_CRM` through `GITHUB_TOKEN` +
`::warning`.

The channel is chosen by whether the token **works**, not by whether it is present:
the step `Resolve alert channel` makes a trial `gh issue list --limit 1` against the
private repo. This matters: an expired fine-grained PAT is a NON-EMPTY string, and a
"the variable is not empty" check would call it valid. Then `gh issue list` in the
script would return 401, `set -euo pipefail` would end the script before it creates
the issue, and the alert would vanish silently (found in the review of PR #441: the
first version promised the fallback and did not do it). The script does not rely on
`set -e` for this either: a failed issue-list request is `exit 3` + `::error`, not a
silent stop.

**Channel boundary (keep it):** the alert body holds only run metadata (SHA, subject,
names of the failed jobs, a link to the run). No log excerpts, stack traces or env:
without a working PAT it goes to the **public** repo. `COMMIT_SUBJECT` is an untrusted
string (the title of a merged PR), so the issue shows it in backticks, cut to 120
characters: an assistant reads the channel, and the subject must stay plain text there.

**States** (exactly one open issue with the label `ci-main-broken`):

| Result of the run       | An open issue exists | Action                        |
| ----------------------- | -------------------- | ----------------------------- |
| `failure`               | no                   | create an issue               |
| `failure`               | yes                  | comment (no duplicate)        |
| `success`               | yes                  | close it with a comment       |
| `success`               | no                   | nothing                       |
| `cancelled` / `skipped` | —                    | nothing + `::warning` (below) |
| whole run cancelled     | —                    | job skipped (`!cancelled()`)  |

The job also fails on `failure`, so a red main is visible in the Actions UI too, not
only as an issue.

**A run cancelled as a whole** (`cancel-in-progress` on the next merge, which
validates the superset) never reaches the verdict: the job's `if:` is
`!cancelled()`, not `always()`. With `always()` it did run, and the aggregators
`quality` / `e2e_summary` / `mutation_summary` (kept on `always()` as required
contexts) had already failed on their `cancelled` legs, so every superseded run
opened a false alert (audit J5). A leg cut by its own `timeout-minutes` leaves
`cancelled()` false in dependent jobs (measured in run 51371263528; the run
itself then concludes `cancelled`), so the alert job still runs: a timed-out leg
behind `quality` / `integration` / `e2e_summary` / `mutation_summary` alerts
through that aggregator's failure. `timing_specs` has no aggregator, so its own
timeout reads `cancelled` and lands in `inconclusive` (a warning, no issue).

**About `inconclusive`.** In a run that was not cancelled, this means an
infrastructure failure: a job did not start, a runner died, a docker pull timed
out on `Initialize containers` (precedent:
[[project_stale_main_and_ci_infra_failures]]). Then main is **not validated**
and no issue opens, so the step prints a `::warning` with the rerun command:
silence here would read as "all good".

### 4.1 Checking the script locally (dry run)

The script lives outside the workflow for this reason: the alert logic can be run
without a push.

```bash
DRY_RUN=1 ALERT_REPO=owner/repo GH_TOKEN=dummy \
  COMMIT_SHA=deadbeef RUN_URL=https://example/run/1 \
  RESULT=failure FAILED_LEGS="quality, e2e" \
  ./scripts/devops/post-merge-alert.sh
```

`DRY_RUN_OPEN_ISSUE=42` also simulates "an alert is already open"; this covers the
dedupe and auto-close branches.

### 4.2 Relation to `e2e-broken`

`notify_e2e` (label `e2e-broken`, the "team on pause" protocol) is separate: it is an
agent-facing blocker that `contracts.md` and `coder.md` rely on. `post_merge_alert` is
about the whole run and notifies the assistant. When E2E fails on main, both issues
open: they have different readers. `notify_e2e` requires
`github.ref == 'refs/heads/main'`, so a dispatch on a feature branch cannot declare the
"team on pause".

**History: `e2e-watchdog.yml`.** It listened to `workflow_run: [CI]` on main and had
slept for ~1.5 months, because CI on main never completed. Turning on the post-merge
run would have woken it up, and it committed to `main` by itself: each commit would
have started a deploy and another CI run, in a loop. It was disabled in the same change
and deleted on 2026-12-23 (task-audit-hardening F1); its header, with the conditions
for bringing it back, stays in git history.

> **General lesson:** turning on a dead trigger does more than start what you wanted.
> Check who else subscribes to that event (`workflow_run`, `push`, `check_suite`) and
> what it does.

### 4.3 Relation to `deploy-broken` (Deploy Alert) and the other alerts

task-infra-silent-failures (2026-08-01) added `.github/workflows/deploy-alert.yml`:
the same channel (private `cheekycheese-telemetry`, fallback to the public repo) and the
same open/comment/close-by-label mechanics as `post_merge_alert` here, but its trigger is
`workflow_run: workflows: ['Deploy']`, not the `ci.yml` run itself. It is a separate file
because `Deploy` failed on 2026-07-27 at 21:22 and stayed red until 2026-07-31 without
a single signal: `post_merge_alert` is about CI and knows nothing about the deploy.

The shared code is in `scripts/devops/post-merge-alert.sh` (the `KIND` switch picks
the label, title and body) and `scripts/devops/resolve-alert-channel.sh`: one source of
truth for the channel and the mechanics. Other workflows use the same pair with their
own `KIND`; list them with `grep -rn 'KIND:' .github/workflows`.

---

## 5. Conflicts and races (checked)

- **`concurrency` with the deploy.** `ci.yml` → group
  `ci-${{ github.ref }}-<checked-out ref>` (`main` for a push, a PR, or a
  dispatch with `inputs.ref` empty or `main`; otherwise `inputs.ref`, so a
  dispatch on main that checks out another ref cannot cancel main's own run),
  `deploy.yml` → `deploy-production`. The groups do not overlap, so neither cancels
  the other. Post-merge CI and the deploy run **in parallel**.
- **Post-merge CI does NOT gate the deploy**, on purpose. Gating would delay every
  deploy by a full CI run. This is a **detector**, not a gate: the alert arrives when
  the state is already deployed, and the issue body says so plainly (the answer is a
  rollback or a hotfix).
- **Merges in quick succession.** `cancel-in-progress: true` on the group
  `ci-refs/heads/main-main`: the next merge cancels an unfinished post-merge run.
  The commit in between stays unvalidated, but the superset, the current main, is
  validated. So the alert treats `cancelled` as "do nothing": a cancelled run is not
  a red main. The alert job enforces
  this with `if: !cancelled()` (skipped in a cancelled run), pinned by
  `scripts/devops/tests/test-ci-wiring-post-merge-alert-cancel.sh`. During a
  burst of merges nothing reports while each run is cancelled by the next; the
  last run of the burst is not cancelled and reports for the whole burst.
- **No recursion.** `ci.yml` dispatches nothing. The dispatches live in the two merge
  workflows (§2), and each of them dispatches only after its own squash of a PR.
- **The PR path is not affected.** The names of the required contexts are listed in
  `.github/required-checks.json`; a docs-only PR still short-circuits through
  paths-filter.
- **No "squash → dispatch" race: checked by facts, not by reasoning.** Between
  `gh pr merge --squash` and `gh workflow run` eventual consistency is possible in
  theory: the dispatch could pick up the previous `main`. Measured (audit
  2026-07-27): 98 observations (97 `deploy.yml` runs since 2026-06-27 plus the first
  post-merge CI run), **0 mismatches** between `headSha` and the actual tip of main at
  the dispatch; the median gap "commit → dispatch" is 3 s. In the stress stretch of
  2026-07-13 (five merges in ~7 minutes, commits 18–80 s apart) all five dispatches
  carried their own SHA. Formally the probability is above zero; in 98 observations it
  did not happen.
- **The alert job works with `main` only.** `post_merge_alert` is the only job in
  `ci.yml` that uses a secret, so its condition checks both `github.ref` and
  `inputs.ref` (empty or `main`), and it always checks out `main`. Keep both when you
  edit the job.

---

## 6. Diagnostics

```bash
# Do post-merge runs happen at all
gh run list --branch main --workflow=ci.yml --limit 10

# Is CI dispatched after a merge
gh run list --workflow=auto-merge-on-label.yml --limit 5   # step "Dispatch post-merge runs (merge already succeeded)"
gh run list --workflow=owner-verdict-merge.yml --limit 5   # step "Dispatch post-merge CI on main"

# Open alerts
gh issue list --repo yaremenko-maksym/cheekycheese-telemetry --label ci-main-broken --state open
gh issue list --label ci-main-broken --state open   # fallback channel

# A manual post-merge run
gh workflow run ci.yml --ref main
```

**Symptom: no post-merge runs.** Check the dispatch step (named above) in the latest run
of the workflow that merged the PR. In `auto-merge-on-label` it retries each dispatch,
confirms the CI run started, and fails loudly (`Merged, dispatch failed`), so a silent
loss should not happen; in `owner-verdict-merge` a failed dispatch is a red step. A green
`auto-merge-on-label` run whose dispatch step was skipped called the merge off: the reason is
in its comment on the PR.

**Symptom: the run is green but suspiciously fast.** Open the Job Summary →
`### CI scope`. `work-steps enabled: false` on a push or a dispatch means a regression
in the step `Resolve run scope`.
