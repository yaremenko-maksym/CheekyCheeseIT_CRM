#!/usr/bin/env bash
# test-provision-worktree.sh — proves scripts/devops/provision-worktree.sh refuses a live-looking
# database name BEFORE any side effect, creates apps/api/.env only when it is absent (never
# overwrites, never writes through a symlink), points DATABASE_URL at the scratch name, adds the CI
# throttle values, and runs pnpm with DATABASE_URL empty.
#
# Every case runs a COPY of the script inside a fake git repo under mktemp (never this worktree),
# with a `pnpm` stub on PATH that logs its arguments and the DATABASE_URL it saw, and fakes the
# routeTree.gen.ts artifact of the web build. No real install, build or database is touched.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

SCRIPT="$GUARD_DIR/provision-worktree.sh"

echo "== test-provision-worktree.sh =="
echo

if ! bash -n "$SCRIPT"; then
  echo "FATAL: syntax error in $SCRIPT"
  exit 1
fi

TMP="$(guard_test_workspace)"
trap 'rm -rf "$TMP"' EXIT

guard_test_shim "$TMP" pnpm '#!/bin/bash
# fake pnpm: log the call and the DATABASE_URL it inherited; fake the web build artifact.
printf "%s DATABASE_URL=[%s]\n" "$*" "${DATABASE_URL-unset}" >>"$PNPM_LOG"
if [ "$*" = "--filter @crm/web build" ] && [ -z "${STUB_NO_ROUTETREE:-}" ]; then
  mkdir -p apps/web/app && echo "// generated" >apps/web/app/routeTree.gen.ts
fi
exit "${STUB_PNPM_RC:-0}"'

N=0
# mkrepo: a fresh fake monorepo (git repo + pnpm-workspace.yaml + the REAL apps/api/.env.example).
mkrepo() {
  N=$((N + 1))
  R="$TMP/repo$N"
  mkdir -p "$R/scripts/devops" "$R/apps/api"
  cp "$SCRIPT" "$R/scripts/devops/provision-worktree.sh"
  cp "$REPO_ROOT/apps/api/.env.example" "$R/apps/api/.env.example"
  : >"$R/pnpm-workspace.yaml"
  git -C "$R" init -q
  PNPM_LOG="$R/pnpm.log"
  export PNPM_LOG
}
# in_repo <env assignments...> -- <args...>: run the copy from inside the fake repo.
in_repo() { (cd "$R" && env PATH="$TMP/bin:$PATH" "$@"); }
P=scripts/devops/provision-worktree.sh

# ── refusals: nothing may happen before the name is accepted ─────────────────
mkrepo
assert_red "refuses the live crm_db" --contains "refused" --contains "crm_db" \
  -- in_repo bash "$P" --db crm_db
assert_green "refusal ran no pnpm" -- test ! -e "$PNPM_LOG"
assert_green "refusal wrote no apps/api/.env" -- test ! -e "$R/apps/api/.env"
assert_red "refuses a name without the crm_ prefix" --contains "does not look disposable" \
  -- in_repo bash "$P" --db postgres
assert_red "refuses an uppercase name" --contains "does not look disposable" \
  -- in_repo bash "$P" --db crm_QA
assert_red "refuses a %-encoded live name" --contains "does not look disposable" \
  -- in_repo bash "$P" --db '%63rm_db'
assert_red "refuses shell/sed metacharacters" --contains "does not look disposable" \
  -- in_repo bash "$P" --db 'crm_x#y'
assert_red "refuses a URL instead of a name" --contains "does not look disposable" \
  -- in_repo bash "$P" --db 'postgresql://u:p@h:5432/crm_qa'
assert_red "fresh worktree without --db is refused" --contains "--db" \
  -- in_repo bash "$P"
assert_red "unknown argument is refused" --contains "unknown argument" \
  -- in_repo bash "$P" --bogus
assert_green "still no pnpm call and no .env after all refusals" \
  -- sh -c "test ! -e '$PNPM_LOG' && test ! -e '$R/apps/api/.env'"

NOGIT="$TMP/not-a-repo"
mkdir -p "$NOGIT"
cp "$SCRIPT" "$NOGIT/provision-worktree.sh"
assert_red "refuses outside a git worktree" --contains "not inside a git worktree" \
  -- sh -c "cd '$NOGIT' && GIT_CEILING_DIRECTORIES='$TMP' PATH='$TMP/bin:$PATH' bash provision-worktree.sh --db crm_x"

# The template rewrite must land; if the template's DATABASE_URL changes shape, refuse rather than
# leave a .env that still points at crm_db.
mkrepo
sed -i.bak 's#^DATABASE_URL=.*#DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_db?sslmode=disable#' \
  "$R/apps/api/.env.example"
assert_red "refuses when the template DATABASE_URL cannot be rewritten" --contains "could not point DATABASE_URL" \
  -- in_repo bash "$P" --db crm_s2_test
assert_green "no .env left behind by the failed rewrite" \
  -- sh -c "test ! -e '$R/apps/api/.env' && ! ls '$R/apps/api/' | grep -q '^.env.provision'"

# ── fresh run: creates .env, then pnpm with DATABASE_URL empty ───────────────
mkrepo
assert_green "fresh run succeeds and says it created .env" \
  --contains "created apps/api/.env" --contains "crm_s2_test" --not-contains "password@" \
  -- in_repo bash "$P" --db crm_s2_test
assert_green ".env DATABASE_URL points at the scratch db" \
  -- grep -qx 'DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_s2_test' "$R/apps/api/.env"
assert_green ".env has exactly one DATABASE_URL line" \
  -- sh -c "test \"\$(grep -c '^DATABASE_URL=' '$R/apps/api/.env')\" = 1"
assert_green ".env never names crm_db" -- sh -c "! grep -q 'crm_db' '$R/apps/api/.env'"
assert_green ".env carries THROTTLE_RELAXED=true" -- grep -qx 'THROTTLE_RELAXED=true' "$R/apps/api/.env"
assert_green ".env carries THROTTLER_LIMIT=2000" -- grep -qx 'THROTTLER_LIMIT=2000' "$R/apps/api/.env"
assert_green "pnpm install ran frozen with DATABASE_URL empty" \
  -- grep -qx 'install --frozen-lockfile DATABASE_URL=\[\]' "$PNPM_LOG"
assert_green "web build ran with DATABASE_URL empty" \
  -- grep -qx -- '--filter @crm/web build DATABASE_URL=\[\]' "$PNPM_LOG"
assert_green "no pnpm db:* command was run" -- sh -c "! grep -q 'db:' '$PNPM_LOG'"

# ── second run: idempotent, .env byte-identical ──────────────────────────────
cp "$R/apps/api/.env" "$TMP/env.before"
assert_green "second run keeps the existing .env" --contains "kept existing apps/api/.env" \
  -- in_repo bash "$P" --db crm_other
assert_green ".env unchanged by the second run" -- cmp -s "$TMP/env.before" "$R/apps/api/.env"
assert_green "second run without --db is fine once .env exists" --contains "kept existing" \
  -- in_repo bash "$P"
assert_red "second run still refuses a live --db" --contains "refused" \
  -- in_repo bash "$P" --db crm_db

assert_green "kept .env vs a different --db: notes the mismatch, commands use the .env's db" \
  --contains "names 'crm_s2_test', not --db 'crm_other'" --contains "createdb -U crm_user crm_s2_test" \
  -- in_repo bash "$P" --db crm_other

# ── a kept .env that names the live db: warned, no next commands, even with --db ─
mkrepo
sed "s|5432/crm_dev$|5432/crm_db|" "$R/apps/api/.env.example" >"$R/apps/api/.env"
cp "$R/apps/api/.env" "$TMP/live.before"
assert_green "kept live .env is warned about even when --db is given" \
  --contains "WARNING" --contains "got 'crm_db'" --not-contains "Provisioned" --not-contains "createdb" \
  -- in_repo bash "$P" --db crm_s2_test
assert_green "kept live .env is left byte-identical" -- cmp -s "$TMP/live.before" "$R/apps/api/.env"

# ── a dangling symlink at apps/api/.env is not written through ───────────────
mkrepo
ln -s "$TMP/elsewhere.env" "$R/apps/api/.env"
assert_green "dangling symlink is kept, not followed" --contains "kept existing" \
  -- in_repo bash "$P" --db crm_s2_test
assert_green "symlink target was not created" -- test ! -e "$TMP/elsewhere.env"

# ── a build that did not produce routeTree.gen.ts is a failure, not a success ─
mkrepo
assert_red "missing routeTree.gen.ts after the build fails loud" --contains "routeTree.gen.ts" \
  -- in_repo STUB_NO_ROUTETREE=1 bash "$P" --db crm_s2_test
mkrepo
assert_red "a failing pnpm install fails the script" \
  -- in_repo STUB_PNPM_RC=1 bash "$P" --db crm_s2_test

# ── help, and drift against the source of the disposable-name rule ───────────
assert_green "--help prints usage" --contains "Usage" -- bash "$SCRIPT" --help
assert_green "disposable-db-name.ts still defines the live name the script mirrors" \
  -- grep -q "LIVE_DB_NAME = 'crm_db'" "$REPO_ROOT/apps/api/src/database/disposable-db-name.ts"
assert_green "disposable-db-name.ts still defines the prefix the script mirrors" \
  -- grep -q "DISPOSABLE_NAME_PREFIX = 'crm_'" "$REPO_ROOT/apps/api/src/database/disposable-db-name.ts"

guard_test_summary "test-provision-worktree.sh"
