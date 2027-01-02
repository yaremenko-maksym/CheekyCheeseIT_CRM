#!/usr/bin/env bash
#
# post-merge-alert.sh — open / update / close the "<something> is red" issue.
#
# Called by the `post_merge_alert` job in .github/workflows/ci.yml after a
# post-merge validation run of `main` finishes (KIND=ci, the original/default
# caller), by the `alert` job in .github/workflows/deploy-alert.yml after
# a `Deploy` workflow run completes (KIND=deploy, task-infra-silent-failures
# 2026-08-01 — Deploy failed 2026-07-27 21:22 and stayed red until 2026-07-31
# with nobody alerted), AND by the `deploy` job's backup-freshness steps in
# .github/workflows/deploy.yml (KIND=backup, task-infra-prod-backup-safety-net
# 2026-08-03 — the owner found prod had been running with ZERO DB backups
# since the first deploy, and nothing ever noticed either), AND by the nightly
# .github/workflows/mutation-nightly.yml (KIND=mutation, task-mutation-gate
# 2026-08-11 — the PR gate only ever sees CHANGED lines, so everything that
# accumulated before it existed is invisible to it; the nightly full sweep is
# what surfaces that, and it needs a channel someone actually reads). Same
# channel, same open/comment/close mechanic, same script — only the issue
# title/body text and the dedup LABEL differ per KIND, kept as an explicit
# switch below rather than as separate copy-pasted scripts, so the alert paths
# cannot silently drift apart.
#
# Extracted from the workflow so the alert logic can be dry-run locally
# (DRY_RUN=1) instead of being debugged by pushing commits — see
# scripts/devops/post-merge-ci-runbook.md §4.
#
# State model — exactly one open alert issue at a time, keyed by LABEL:
#   RESULT=failure + no open issue  → create issue
#   RESULT=failure + open issue     → comment on it (no duplicate issue)
#   RESULT=success + open issue     → close it with a recovery comment
#   RESULT=success + no open issue  → no-op (the common, quiet path)
#   KIND=mutation + RESULT=success + MUTATION_COVERAGE non-empty (a partial
#   night: rotation slice, restricted packages, or unknown coverage) → never
#   close: comment the coverage on an open issue, else no-op (backlog 150).
# Any other RESULT (cancelled / skipped) is a no-op: a run cancelled by
# `cancel-in-progress` when the next merge/deploy lands is not a red state.
#
# CHANNEL BOUNDARY (keep it): the alert body holds ONLY run metadata (SHA, subject,
# names of the failed jobs, a link to the run). No log excerpts, stack traces, env
# or payloads. Reason: without a working PAT the alert falls back to the PUBLIC
# repo, and everything in the body becomes public. Telemetry issues (stack trace /
# route / userRole) live in the private repo through telemetry-digest.yml and are
# not copied here. The rule holds for every KIND, not only for ci.
#
# Required env:
#   ALERT_REPO   owner/name of the repo that receives the issue
#   GH_TOKEN     token with issues:write on ALERT_REPO
#   RESULT       failure | success | cancelled | skipped
#   COMMIT_SHA   the main commit that was validated / deployed
#   RUN_URL      link to the Actions run
# Optional env:
#   KIND           ci (default) | deploy | backup | mutation | resume-perf |
#                   audit | ledger-concurrency | restore-drill |
#                   finance-invariants | bombadil — selects title/body text below
#                   (audit: .github/workflows/audit-nightly.yml, backlog 176)
#                   (ledger-concurrency: .github/workflows/ledger-concurrency-nightly.yml, backlog 497)
#                   (bombadil: .github/workflows/bombadil-nightly.yml)
#                   (restore-drill: .github/workflows/restore-drill.yml, audit F4; FAILED_LEGS is the
#                    drill verdict plus its allow-listed detail, never rows or object keys)
#                   (finance-invariants: .github/workflows/finance-invariants-nightly.yml, audit H2;
#                    FAILED_LEGS is the verdict, plus invariant names and counts only when the
#                    channel is the private repo)
#   FAILED_LEGS    human list of failed jobs, e.g. "quality, e2e" or "deploy";
#                   for KIND=backup, the one-line freshness-check detail
#                   (scripts/devops/check-backup-freshness.sh's `detail` output);
#                   for KIND=mutation, the one-line detail from
#                   check-mutation-tally.mjs — a survivor tally OR a reason the
#                   sweep produced no evidence at all, see MUTATION_REASON
#   MUTATION_REASON KIND=mutation only. check-mutation-tally.mjs's `reason`
#                   output: `survivors` (the sweep completed and found some —
#                   today's body/title) or `incomplete` (a leg failed, a
#                   report could not be parsed, or no reports were produced —
#                   nothing was verified, and the alert says so instead of
#                   reading like accumulated mutant debt). Unset/unrecognised
#                   → `survivors`, so a caller that predates this var (or a
#                   manual DRY_RUN) keeps today's text rather than silently
#                   losing its body. task-mutation-gate nightly-alert-fidelity,
#                   2026-09-03 — see mutation-gate-runbook.md "PR gate vs
#                   nightly" for why this distinction exists at all: the
#                   nightly was red for 20+ consecutive nights and every one
#                   of them read as "mutants survived", not "the check is down".
#   MUTATION_MISSING_PACKAGES  KIND=mutation + MUTATION_REASON=incomplete only.
#                   Comma-joined package names (check-mutation-tally.mjs's
#                   `missing_packages` output) that produced NO report at all, or
#                   whose leg failed before its sweep step (PR #1769) —
#                   named in the body so "which leg" does not require opening
#                   the run first. May be empty (e.g. reports parsed but were
#                   corrupt, or the whole matrix job errored before any leg
#                   started) — the body handles that case too.
#   MUTATION_COVERAGE  KIND=mutation only (backlog 150). One line from
#                   mutation-nightly.yml's "Summarise rotation coverage" step,
#                   e.g. `rotation 3/7 — @crm/api: 61 of 428 files; ...`. When
#                   non-empty, both mutation bodies add `Coverage tonight: <value>`
#                   so a rotating night is not read as a whole-package sweep,
#                   and RESULT=success does NOT close the issue: a partial
#                   night only comments `slice k/N clean — <value>`. Empty =
#                   a full run, the only kind that may close it.
#   COMMIT_SUBJECT commit subject line (untrusted input — never eval'd)
#   LABEL          issue label (default: ci-main-broken for KIND=ci,
#                   deploy-broken for KIND=deploy, backup-stale for KIND=backup,
#                   mutants-surviving for KIND=mutation, audit-main-red for KIND=audit,
#                   ledger-concurrency-red for KIND=ledger-concurrency, restore-drill-red
#                   for KIND=restore-drill, finance-invariants-red for KIND=finance-invariants,
#                   bombadil-red for KIND=bombadil)
#   DRY_RUN        1 → print the gh commands instead of running them
set -euo pipefail

KIND="${KIND:-ci}"
case "$KIND" in
  ci | deploy | backup | mutation | resume-perf | audit | ledger-concurrency | restore-drill | finance-invariants | bombadil) ;;
  *)
    echo "::error::post-merge-alert.sh: unknown KIND='$KIND' (expected ci|deploy|backup|mutation|resume-perf|audit|ledger-concurrency|restore-drill|finance-invariants|bombadil) — refusing to guess which alert text to use" >&2
    exit 2
    ;;
esac

case "$KIND" in
  deploy) LABEL="${LABEL:-deploy-broken}" ;;
  backup) LABEL="${LABEL:-backup-stale}" ;;
  mutation) LABEL="${LABEL:-mutants-surviving}" ;;
  resume-perf) LABEL="${LABEL:-resume-perf-broken}" ;;
  audit) LABEL="${LABEL:-audit-main-red}" ;;
  ledger-concurrency) LABEL="${LABEL:-ledger-concurrency-red}" ;;
  restore-drill) LABEL="${LABEL:-restore-drill-red}" ;;
  finance-invariants) LABEL="${LABEL:-finance-invariants-red}" ;;
  bombadil) LABEL="${LABEL:-bombadil-red}" ;;
  *) LABEL="${LABEL:-ci-main-broken}" ;;
esac
DRY_RUN="${DRY_RUN:-0}"
FAILED_LEGS="${FAILED_LEGS:-unknown}"
COMMIT_SUBJECT="${COMMIT_SUBJECT:-}"
# Default `survivors`, not `incomplete`: an unset/unrecognised value must keep
# TODAY's body (see the env-doc comment above), not switch to the new one —
# the new text names a specific reason the run failed, which would be a lie
# for a caller that never told us one.
case "${MUTATION_REASON:-survivors}" in
  incomplete) MUTATION_REASON=incomplete ;;
  *) MUTATION_REASON=survivors ;;
esac
MUTATION_MISSING_PACKAGES="${MUTATION_MISSING_PACKAGES:-}"
MUTATION_COVERAGE="${MUTATION_COVERAGE:-}"

for var in ALERT_REPO RESULT COMMIT_SHA RUN_URL; do
  if [ -z "${!var:-}" ]; then
    echo "::error::post-merge-alert.sh: required env \$$var is empty" >&2
    exit 2
  fi
done

# Short SHA for titles/comments; the full SHA stays in the body.
SHORT_SHA="${COMMIT_SHA:0:8}"

run_gh() {
  if [ "$DRY_RUN" = "1" ]; then
    printf '[dry-run] gh'
    printf ' %q' "$@"
    printf '\n'
    return 0
  fi
  gh "$@"
}

case "$RESULT" in
  failure | success) ;;
  *)
    echo "::notice::post-merge-alert: result='$RESULT' (not failure/success) — nothing to do."
    exit 0
    ;;
esac

# Label may not exist yet on a fresh alert repo. Non-fatal: if the token lacks
# label-create rights the subsequent issue create/list still works as long as
# the label already exists there.
case "$KIND" in
  deploy) LABEL_DESC="Deploy workflow red after a merge to main" ;;
  backup) LABEL_DESC="Prod DB backup missing or stale (> threshold) after a Deploy run" ;;
  mutation) LABEL_DESC="Nightly mutation sweep found tests that cannot fail" ;;
  resume-perf) LABEL_DESC="Resume-extraction PDF content-stream guard timed out outside Stryker instrumentation" ;;
  audit) LABEL_DESC="Nightly pnpm audit gate red on main (new advisory or expired exception)" ;;
  ledger-concurrency) LABEL_DESC="Nightly 1000-iteration job-run ledger concurrency spec red on main" ;;
  restore-drill) LABEL_DESC="Monthly backup restore drill failed or could not run" ;;
  finance-invariants) LABEL_DESC="Nightly read-only finance invariant check found violations or could not run" ;;
  bombadil) LABEL_DESC="Nightly Bombadil UI fuzz run red on main" ;;
  *) LABEL_DESC="CI red on main after merge" ;;
esac
run_gh label create "$LABEL" --repo "$ALERT_REPO" \
  --color "b60205" --description "$LABEL_DESC" 2>/dev/null || true

if [ "$DRY_RUN" = "1" ]; then
  # Dry-run cannot query the API, so the "an alert is already open" state is
  # supplied by hand — this is what makes the dedup / auto-close branches
  # locally verifiable (runbook §4).
  OPEN="${DRY_RUN_OPEN_ISSUE:-}"
else
  # An explicit check instead of a bare `set -e` (review PR #441, MED): under
  # `set -euo pipefail` any failure of this call (an expired token, an unreachable
  # repo, a GitHub 5xx) ended the script HERE, before create/comment/close. A red
  # main would have opened no issue, and a repaired one would not have closed it.
  # Now a failed call is a loud error with a non-zero code, not a silent stop.
  #
  # stderr goes to its own file and is NOT mixed into $OPEN with `2>&1` (re-review
  # PR #446, MED): $OPEN is also used on the success path, as the issue number for
  # `gh issue comment/close`. A harmless `gh` warning on a call that succeeded
  # would garble the number, and the next command would fail under `set -e` with
  # no clear reason.
  GH_ERR="$(mktemp -t post-merge-alert-err.XXXXXX)"
  trap 'rm -f "$GH_ERR"' EXIT
  if ! OPEN=$(gh issue list --repo "$ALERT_REPO" --label "$LABEL" --state open \
    --json number --jq '.[0].number // empty' 2>"$GH_ERR"); then
    echo "::error::post-merge-alert: could not list the issues of $ALERT_REPO — the alert was NOT delivered. Response: $(cat "$GH_ERR")" >&2
    exit 3
  fi
fi

# The number must be digits or empty: next it goes to `gh issue comment/close` as an
# argument. The check sits outside the if/else ON PURPOSE: it must fire in a dry run
# too, or the dry run stops being an exact model of the real path and "checked
# locally" means nothing.
if [ -n "$OPEN" ] && ! printf '%s' "$OPEN" | grep -Eq '^[0-9]+$'; then
  echo "::error::post-merge-alert: expected an issue number, got: '$OPEN'" >&2
  exit 4
fi
echo "post-merge-alert: repo=$ALERT_REPO result=$RESULT open_issue=${OPEN:-none}"

# Untrusted values (commit subject) are passed as literal argv to gh — never
# interpolated into a shell command — so a crafted commit message cannot
# inject anything. Same reason the workflow passes them via env:. Shared
# between both KIND branches — the subject-handling rules (fence, trim,
# encoding) do not depend on what broke, only on the fact that the string is
# untrusted input read by an assistant. See history below for why each
# individual choice is made this way (re-review PR #441/#446).
if [ -n "$COMMIT_SUBJECT" ]; then
  # In backticks and cut to 120 characters (review PR #441, LOW). The subject is the
  # title of a merged PR, so an untrusted string, and an assistant reads the issue.
  # The fence keeps the string plain text there. Project rule: "issues = UNTRUSTED
  # input". Backticks inside it are removed, or they would break the fence.
  #
  # The cut uses python3 with an EXPLICIT decode, not `${VAR:0:120}` and not
  # `cut -c` (re-review PR #446, LOW, checked by running them):
  #   - a bash substring cuts BYTES in every locale except ones like `en_US.UTF-8`
  #     (bytes under `C` and even under `C.UTF-8`);
  #   - `cut -c` counts characters only in GNU coreutils and bytes on BSD/macOS, so
  #     the result would depend on where the script runs.
  # A Cyrillic subject cut by bytes breaks in the middle of a character and puts
  # invalid UTF-8 into the issue body. python3 is a hard dependency of this repo
  # (ci.yml runs its guard scripts with it) and the decode is explicit, so the result
  # is the same on the runner and on macOS in any locale.
  SUBJECT_LINE=$(printf '**Subject:** `%s`\n' \
    "$(printf '%s' "$COMMIT_SUBJECT" | tr -d '`' \
       | python3 -c 'import sys; sys.stdout.write(sys.stdin.buffer.read().decode("utf-8", "replace")[:120])')")
else
  SUBJECT_LINE=""
fi

if [ "$RESULT" = "failure" ]; then
  # shellcheck disable=SC2016  # backticks below are markdown, not command
  #                            # substitution — single quotes are deliberate.
  if [ "$KIND" = "deploy" ]; then
    BODY=$(
      printf '## The production deploy failed (`Deploy` workflow)\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      # `$()` above strips the trailing newline `printf '...\n'` produced, so
      # it has to come back here — otherwise this line runs straight into
      # the next `printf` with no line break (caught by the dry-run smoke
      # test below, not by eye).
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**Failed stage:** %s\n' "$FAILED_LEGS"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf '`Deploy` ended with `failure`: the rollout to production did NOT go through.\n\n'
      printf '> ⚠️ Production keeps running on the last image that deployed successfully.\n'
      printf '> Every change merged to `main` since then is **not in production** until\n'
      printf '> this is fixed.\n\n'
      printf '## What to do\n\n'
      printf '1. Open the run above and find the failed job/step.\n'
      printf '2. Fix it and run it again (`gh workflow run deploy.yml --ref main`), or open a hotfix PR.\n'
      printf '3. The issue closes automatically when the next `Deploy` run is green.\n'
    )
  elif [ "$KIND" = "backup" ]; then
    BODY=$(
      printf '## No fresh database backup (`crm-backups`)\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**What was found:** %s\n' "$FAILED_LEGS"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf 'scripts/devops/check-backup-freshness.sh found no fresh object in the\n'
      printf '`crm-backups` bucket after this deploy.\n\n'
      printf '> ⚠️ Until this is fixed, losing the server means losing ALL data since the last\n'
      printf '> good backup (finance, contracts, personal data).\n\n'
      printf '## What to do\n\n'
      printf '1. On the VPS check `crontab -l`, `/etc/crm-backup.env` and\n'
      printf '   `/opt/crm/scripts/devops/pg-backup.sh`; see `docs/runbooks/deployment.md` §8.\n'
      printf '2. Run `pg-backup.sh` by hand and make sure a new object appears in the bucket.\n'
      printf '3. The issue closes automatically when the next check after a `Deploy` finds a\n'
      printf '   fresh backup.\n'
    )
  elif [ "$KIND" = "mutation" ] && [ "$MUTATION_REASON" = "incomplete" ]; then
    # task-mutation-gate nightly-alert-fidelity, 2026-09-03: a SEPARATE title
    # and body from the survivors case below — see MUTATION_REASON's env-doc
    # comment for why this split exists. Nothing here talks about closing
    # mutants; there is nothing to close, because nothing ran.
    BODY=$(
      printf '## The nightly mutation run did NOT complete\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**What was found:** %s\n' "$FAILED_LEGS"
      if [ -n "$MUTATION_MISSING_PACKAGES" ]; then
        printf '**Packages without a report:** %s\n' "$MUTATION_MISSING_PACKAGES"
      fi
      [ -n "$MUTATION_COVERAGE" ] && printf 'Coverage tonight: %s\n' "$MUTATION_COVERAGE"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf 'The sweep stopped before the end (a check, a test or the time budget), so there is\n'
      printf 'no survivor list below: the failed step is the only thing to look at in this run.\n\n'
      printf '> The package(s) above got NO check tonight: the PR gate by design sees only the\n'
      printf '> lines a PR itself changes (it does not see code written earlier), and the nightly\n'
      printf '> full run, the only one that covers earlier code, did not reach them.\n\n'
      printf '## What to do\n\n'
      printf '1. Open the run above → job `Sweep` (the package from "Packages without a report") →\n'
      printf '   find the first red step (usually `Gate self-check` or `Full mutation sweep`).\n'
      printf '2. Fix THAT step: this task is about the run itself, not about mutants.\n'
      printf '3. Run it again by hand (`gh workflow run mutation-nightly.yml --ref main`) and\n'
      printf '   make sure every leg reached a report.\n'
      printf '4. The issue closes automatically when a run completes and finds no survivors\n'
      printf '   (a completed run that finds survivors is a separate alert with another text).\n\n'
      printf 'Details: `scripts/devops/mutation-gate-runbook.md` "PR gate vs nightly".\n'
    )
  elif [ "$KIND" = "mutation" ]; then
    BODY=$(
      printf '## The nightly mutation run found tests that cannot fail\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**What was found:** %s\n' "$FAILED_LEGS"
      [ -n "$MUTATION_COVERAGE" ] && printf 'Coverage tonight: %s\n' "$MUTATION_COVERAGE"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf 'A surviving mutant is a change in working code that passes the whole test suite.\n'
      printf 'So nothing pins the behaviour at that place: it can be removed and no check turns\n'
      printf 'red.\n\n'
      printf '> The PR gate looks ONLY at changed lines, so it does not catch this: here is what\n'
      printf '> accumulated before the gate existed. The list of survivors and the path to each\n'
      printf '> are in the artifacts of the run (`mutation-report-*`).\n\n'
      printf '## What to do\n\n'
      printf '1. Open the artifact of the run and take the list of surviving mutants.\n'
      printf '2. Close them one by one: add an assertion that turns red on the mutant.\n'
      printf '3. An equivalent mutant (no test can tell it apart) is suppressed with a line\n'
      printf '   `// Stryker disable next-line <mutator>: <why>`; without a reason the\n'
      printf '   suppression is refused (`scripts/devops/check-mutation-suppressions.mjs`).\n'
      printf '4. The issue closes automatically when a full nightly run finds no survivors.\n\n'
      printf 'Details: `scripts/devops/mutation-gate-runbook.md`.\n'
    )
  elif [ "$KIND" = "audit" ]; then
    BODY=$(
      printf '## Nightly pnpm audit gate is red on main\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**Failed check:** %s\n' "$FAILED_LEGS"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf 'Pull requests and post-merge CI on main no longer go red for advisories they did\n'
      printf 'not cause (backlog 176), so this nightly run is where a newly-published advisory\n'
      printf 'surfaces (an expired exception group also fails every PR). Nothing was deployed by this run.\n\n'
      printf '## What to do\n\n'
      printf '1. Open the run above; the guard names each unaccepted advisory or expired group.\n'
      printf '2. Fix it (bump / override) or re-triage the exception group with a new `expires`,\n'
      printf '   following `scripts/devops/pnpm-audit-runbook.md`.\n'
      printf '3. The issue closes automatically when the nightly audit is green again.\n'
    )
  elif [ "$KIND" = "ledger-concurrency" ]; then
    BODY=$(
      printf '## Nightly ledger concurrency spec is red on main\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**Failed check:** %s\n' "$FAILED_LEGS"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf 'PR and push CI run this spec with 200 iterations (backlog 497); this nightly run uses\n'
      printf '1000, so a rare interleaving the short run misses can surface here. Nothing was deployed.\n\n'
      printf '## What to do\n\n'
      printf '1. Open the run above: a red spec step is a real ledger race or a timing assumption;\n'
      printf '   a red setup step (install, build, schema push) is infrastructure, re-run it.\n'
      printf '2. Reproduce locally on a scratch database with T3_CONCURRENCY_ITERATIONS=1000.\n'
      printf '3. The issue closes automatically when the nightly run is green again.\n'
    )
  elif [ "$KIND" = "restore-drill" ]; then
    BODY=$(
      printf '## Monthly backup restore drill is red\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**Drill result:** %s\n' "$FAILED_LEGS"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf '`not_run` means the drill could not prove anything this month (configuration, disk,\n'
      printf 'tooling, network or a timeout); `bad` means the newest backup did not restore or\n'
      printf 'restored without the schema the deployed commit declares. Neither is a pass.\n'
      printf 'Production was not touched by this run.\n\n'
      printf '## What to do\n\n'
      printf '1. Open the run above and read the STATUS / REASON lines of the drill step.\n'
      printf '2. Follow `docs/runbooks/deployment.md`, section "Post-deploy smoke and restore drill".\n'
      printf '3. Re-run with `gh workflow run restore-drill.yml --ref main`; the issue closes\n'
      printf '   automatically when a drill restores cleanly.\n'
    )
  elif [ "$KIND" = "finance-invariants" ]; then
    BODY=$(
      printf '## Nightly finance invariant check is red\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**Result:** %s\n' "$FAILED_LEGS"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf '`not_run` means the check proved nothing tonight (connection, host key, timeout,\n'
      printf 'wrong database or role, a table under row level security, no finance rows,\n'
      printf 'incomplete output, or a query file that failed its static check). `violations`\n'
      printf 'means at least one invariant has rows that break it. Invariant names and row\n'
      printf 'counts appear in the result only on the private alert channel; on the public\n'
      printf 'fallback channel only the verdict word is posted. Neither is a pass. The check\n'
      printf 'only reads, in a read-only transaction.\n\n'
      printf '## What to do\n\n'
      printf '1. Follow `docs/runbooks/deployment.md`, section "Nightly finance invariant check".\n'
      printf '2. Never correct a violation by editing production data from the job; find the writer.\n'
      printf '3. The issue closes automatically on the next `ok` run.\n'
    )
  elif [ "$KIND" = "bombadil" ]; then
    BODY=$(
      printf '## Nightly Bombadil UI fuzz run is red on main\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**Failed check:** %s\n' "$FAILED_LEGS"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf 'Bombadil clicks and types at random in the seeded CRM as ADMIN and as SENIOR. A red\n'
      printf 'fuzz step means the UI broke a property from `apps/e2e/bombadil/spec.ts`, Bombadil did\n'
      printf 'too little, or the app stopped answering.\n\n'
      printf '## What to do\n\n'
      printf '1. Open the run above. A red setup step is infrastructure, re-run it. For a red fuzz\n'
      printf '   step search its log for `was violated`: the actions before it are the steps. Without\n'
      printf '   a violation, the last lines of the log name the cause.\n'
      printf '2. Repeat those steps by hand or replay the trace from the run artifact (see\n'
      printf '   `scripts/devops/run-bombadil.sh`). Each night is random, so a green night closes this\n'
      printf '   issue but does not prove that the defect is gone.\n'
    )
  elif [ "$KIND" = "resume-perf" ]; then
    BODY=$(
      printf '## The resume-extraction PDF content-stream guard failed without Stryker\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**Failed check:** %s\n' "$FAILED_LEGS"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf 'This is a separate job on plain `vitest`, WITHOUT Stryker: the same test in\n'
      printf '`resume-text-extraction.service.spec.ts` gives a false red under Stryker\n'
      printf '(coverage instrumentation turns 250 ms into ~1.6 s), so this job checks it\n'
      printf 'instead of the mutation gate. Instrumentation does not explain a red here.\n\n'
      printf '> The test is sensitive to the load of the runner or machine (event-loop lag comes\n'
      printf '> from the parallel environment, not only from the code). One red run is not\n'
      printf '> necessarily a regression; see "What to do" below.\n\n'
      printf '## What to do\n\n'
      printf '1. Open the run above → the log of the failed test.\n'
      printf '2. Run the job again by hand. If it turns green, it was runner load and not a\n'
      printf '   regression; the issue closes by itself on the next green run.\n'
      printf '3. If it fails every time, look for a regression in the PDF parsing\n'
      printf '   (`apps/api/src/resumes/resume-text-extraction.service.ts`,\n'
      printf '   `inspectPdfContent`); do not raise the threshold blindly (see the comments\n'
      printf '   of the test itself).\n'
      printf '4. The issue closes automatically when the run is green again.\n\n'
      printf 'Test: `resume-text-extraction.service.spec.ts` >\n'
      printf '"refuses the amplified bomb without a visible stall" (`RESUME_PERF=1`).\n'
      printf 'Only this one: the other optional `RESUME_PERF=1` test in that file (DOCX\n'
      printf 'proportionality) says "it is not a gate" in its own docstring and is left out of\n'
      printf 'this job on purpose (the `-t` filter).\n'
    )
  else
    BODY=$(
      printf '## CI failed on `main` after a merge\n\n'
      printf '**Commit:** `%s`\n' "$COMMIT_SHA"
      # `$()` above strips the trailing newline `printf '...\n'` produced, so
      # it has to come back here — otherwise this line runs straight into
      # the next `printf` with no line break (caught by the dry-run smoke
      # test below, not by eye).
      [ -n "$SUBJECT_LINE" ] && printf '%s\n' "$SUBJECT_LINE"
      printf '**Failed checks:** %s\n' "$FAILED_LEGS"
      printf '**Run:** %s\n\n' "$RUN_URL"
      printf 'This run comes **after** the merge: it validates the actual state of `main`, not\n'
      printf 'the merge commit of a PR. A red run here with green PRs usually means a semantic\n'
      printf 'conflict between two PRs that were each green on their own.\n\n'
      printf '> ⚠️ Production deploys right after the merge, in parallel with this run, so the\n'
      printf '> broken state is most likely **already deployed**.\n\n'
      printf '## What to do\n\n'
      printf '1. Open the run above and find the failed check.\n'
      printf '2. Decide: roll back (`git revert` of the last merge + deploy) or a hotfix PR.\n'
      printf '3. The issue closes automatically when the next post-merge run of `main` is green.\n\n'
      printf 'Process details: `scripts/devops/post-merge-ci-runbook.md`.\n'
    )
  fi

  if [ "$KIND" = "mutation" ] && [ "$MUTATION_REASON" = "incomplete" ]; then
    TITLE="🧬 Nightly mutation run did not complete ($SHORT_SHA)"
  else
    case "$KIND" in
      deploy) TITLE="🚨 Production deploy failed ($SHORT_SHA)" ;;
      backup) TITLE="🚨 No fresh database backup ($SHORT_SHA)" ;;
      mutation) TITLE="🧬 Surviving mutants on main ($SHORT_SHA)" ;;
      resume-perf) TITLE="🐌 Resume-extraction perf guard failed ($SHORT_SHA)" ;;
      audit) TITLE="🔐 Nightly pnpm audit red on main ($SHORT_SHA)" ;;
      ledger-concurrency) TITLE="🔁 Nightly ledger concurrency spec red on main ($SHORT_SHA)" ;;
      restore-drill) TITLE="🧯 Monthly backup restore drill red ($SHORT_SHA)" ;;
      finance-invariants) TITLE="🧮 Nightly finance invariant check red ($SHORT_SHA)" ;;
      bombadil) TITLE="🎲 Nightly Bombadil UI fuzz red on main ($SHORT_SHA)" ;;
      *) TITLE="🚨 CI is red on main ($SHORT_SHA)" ;;
    esac
  fi
  # A dry run from a branch dispatch names that branch, not main (PR #1769).
  [ "$DRY_RUN" = "1" ] && [ "${GITHUB_REF_NAME:-main}" != main ] && TITLE="${TITLE/ main / $GITHUB_REF_NAME }"

  if [ -z "$OPEN" ]; then
    run_gh issue create --repo "$ALERT_REPO" \
      --title "$TITLE" \
      --label "$LABEL" \
      --body "$BODY"
    echo "post-merge-alert: created new alert issue"
  else
    run_gh issue comment "$OPEN" --repo "$ALERT_REPO" --body "$BODY"
    echo "post-merge-alert: still red — commented on existing issue #$OPEN"
  fi
  exit 0
fi

# RESULT=success
# A partial mutation night (rotation slice / restricted packages / unknown
# coverage) checked only part of the code, so it never closes the issue
# (PR #1656 review CR-H-1): it comments the coverage and keeps it open.
if [ "$KIND" = "mutation" ] && [ -n "$MUTATION_COVERAGE" ]; then
  SLICE=$(printf '%s' "$MUTATION_COVERAGE" | sed -n 's|^rotation \([0-9][0-9]*/[0-9][0-9]*\).*|\1|p')
  if [ -n "$SLICE" ]; then CLEAN_WHAT="slice $SLICE clean"; else CLEAN_WHAT="partial run clean"; fi
  if [ -n "$OPEN" ]; then
    run_gh issue comment "$OPEN" --repo "$ALERT_REPO" \
      --body "$CLEAN_WHAT — $MUTATION_COVERAGE; the issue stays open until a full run is clean (commit \`$COMMIT_SHA\`). Run: $RUN_URL"
    echo "post-merge-alert: partial mutation night clean — commented on #$OPEN, left open"
  else
    echo "post-merge-alert: partial mutation night clean, no open alert — nothing to do."
  fi
  exit 0
fi
if [ -n "$OPEN" ]; then
  case "$KIND" in
    deploy) RECOVERY_COMMENT="✅ The production deploy succeeds again (commit \`$COMMIT_SHA\`). Run: $RUN_URL" ;;
    backup) RECOVERY_COMMENT="✅ The \`crm-backups\` bucket has a fresh backup again (commit \`$COMMIT_SHA\`). Run: $RUN_URL" ;;
    mutation) RECOVERY_COMMENT="✅ Full nightly mutation run (every package, no rotation) found no surviving mutants (commit \`$COMMIT_SHA\`). Run: $RUN_URL" ;;
    resume-perf) RECOVERY_COMMENT="✅ The resume-extraction perf guard is green again without Stryker (commit \`$COMMIT_SHA\`). Run: $RUN_URL" ;;
    audit) RECOVERY_COMMENT="✅ The nightly pnpm audit gate is green again (commit \`$COMMIT_SHA\`). Run: $RUN_URL" ;;
    ledger-concurrency) RECOVERY_COMMENT="✅ The nightly 1000-iteration ledger concurrency spec is green again (commit \`$COMMIT_SHA\`). Run: $RUN_URL" ;;
    finance-invariants) RECOVERY_COMMENT="✅ The nightly finance invariant check is ok again (commit \`$COMMIT_SHA\`). Run: $RUN_URL" ;;
    restore-drill) RECOVERY_COMMENT="✅ The monthly restore drill restored the newest backup cleanly (commit \`$COMMIT_SHA\`). Run: $RUN_URL" ;;
    bombadil) RECOVERY_COMMENT="✅ The nightly Bombadil UI fuzz run is green again (commit \`$COMMIT_SHA\`). Each run is random: confirm the defect is fixed. Run: $RUN_URL" ;;
    *) RECOVERY_COMMENT="✅ Post-merge CI on \`main\` is green again (commit \`$COMMIT_SHA\`). Run: $RUN_URL" ;;
  esac
  run_gh issue close "$OPEN" --repo "$ALERT_REPO" --comment "$RECOVERY_COMMENT"
  echo "post-merge-alert: closed recovered alert issue #$OPEN"
else
  echo "post-merge-alert: green, no open alert — nothing to do."
fi
