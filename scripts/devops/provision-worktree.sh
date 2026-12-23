#!/usr/bin/env bash
# provision-worktree.sh — one command that makes a fresh git worktree of this repo runnable
# (backlog #100 + 435(c); owner decision 2026-12-15).
#
# Why: a fresh worktree has no node_modules, no apps/web/app/routeTree.gen.ts (gitignored, made by
# the web build) and no apps/api/.env. Without the .env the API dies on env validation and looks
# like "the server did not come up"; without the CI throttle values 68 E2E specs fail with HTTP 429
# at dev-login — environment redness unrelated to the change. Agents kept rediscovering both.
#
# What it does, in the current worktree only:
#   1. refuses a --db name that does not look disposable (before ANY side effect);
#   2. creates apps/api/.env from apps/api/.env.example ONLY if apps/api/.env is absent (a file, a
#      symlink, even a dangling one, is kept untouched), with DATABASE_URL pointing at the --db
#      scratch database and the throttle values CI's E2E job sets (the e2e job in .github/workflows/ci.yml);
#   3. DATABASE_URL= pnpm install --frozen-lockfile
#   4. DATABASE_URL= pnpm --filter @crm/web build   (asserts routeTree.gen.ts exists afterwards)
#   5. prints the next commands (create the db, db:push, db:seed, start-scratch-stack.sh).
#
# What it never does: connect to any database, run db:push / db:seed / migrations, touch crm_db,
# overwrite an existing apps/api/.env. The database steps stay manual on purpose
# (.claude/rules/common/live-db-access.md): the printed commands name the scratch db inline.
#
# Template: apps/api/.env.example, not the root .env.example — the root one leaves JWT_SECRET,
# SESSION_SECRET and GOOGLE_CLIENT_ID empty, which apps/api/src/config/env.ts rejects (min 32 /
# min 1), i.e. exactly the silent API death this script exists to prevent.
#
# Idempotent: a second run keeps the .env and re-runs install + build (both are no-ops when current).
#
# Usage:
#   scripts/devops/provision-worktree.sh --db crm_<task>     # fresh worktree
#   scripts/devops/provision-worktree.sh                     # apps/api/.env already exists
#   scripts/devops/provision-worktree.sh --help
#
# Runbook: docs/runbooks/worktree-bootstrap.md. Test: scripts/devops/tests/test-provision-worktree.sh
set -euo pipefail

usage() {
  sed -n '2,/^set -euo/p' "$0" | sed -e '$d' -e 's/^# \{0,1\}//'
}
die() {
  echo "provision-worktree: $*" >&2
  exit 1
}

DB=""
DB_GIVEN=0
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help)
      usage
      exit 0
      ;;
    --db)
      [ $# -ge 2 ] || die "refused: --db needs a value"
      DB="$2"
      DB_GIVEN=1
      shift 2
      ;;
    --db=*)
      DB="${1#--db=}"
      DB_GIVEN=1
      shift
      ;;
    *) die "refused: unknown argument '$1' (see --help)" ;;
  esac
done

# Disposable-name rule. Source of truth: apps/api/src/database/disposable-db-name.ts (LIVE_DB_NAME =
# 'crm_db', DISPOSABLE_NAME_PREFIX = 'crm_'). It cannot be called here — it is TypeScript and
# node_modules may not exist yet — so it is mirrored, in the stricter form start-scratch-stack.sh
# uses (crm_ + lowercase [a-z0-9_]): also keeps the name safe inside the sed replacement below.
# The test greps disposable-db-name.ts for both constants, so a change there goes red here.
check_db_name() {
  [ "$1" != "crm_db" ] || die "refused: crm_db is the live database (live-db-access.md). Pass a scratch name such as crm_<task>."
  printf '%s' "$1" | grep -Eq '^crm_[a-z0-9_]+$' ||
    die "refused: database name '$1' does not look disposable (expected crm_<name>, lowercase letters, digits, _)."
}
if [ "$DB_GIVEN" = 1 ]; then check_db_name "$DB"; fi

TOP="$(git rev-parse --show-toplevel 2>/dev/null)" || die "refused: not inside a git worktree"
cd "$TOP"
[ -f pnpm-workspace.yaml ] && [ -f apps/api/.env.example ] ||
  die "refused: $TOP does not look like the CRM monorepo (no pnpm-workspace.yaml or apps/api/.env.example)"

ENV_FILE=apps/api/.env
if [ -e "$ENV_FILE" ] || [ -L "$ENV_FILE" ]; then
  echo "kept existing $ENV_FILE (never overwritten)"
else
  [ "$DB_GIVEN" = 1 ] || die "refused: $ENV_FILE is absent; pass --db crm_<task> to name the scratch database it will point at"
  tmp="$(mktemp "apps/api/.env.provision.XXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  chmod 600 "$tmp"
  # Rewrite only the db name at the end of the template's DATABASE_URL; DB is [a-z0-9_] (checked).
  sed -E "s#^(DATABASE_URL=postgresql://[^/]+/)[^/?]+\$#\1${DB}#" apps/api/.env.example >"$tmp"
  # Verify the artifact, not the sed exit status: exactly one DATABASE_URL, and its db is $DB.
  urls="$(grep -c '^DATABASE_URL=' "$tmp" || true)"
  got="$(sed -n 's#^DATABASE_URL=postgresql://[^/]*/\([^?]*\)$#\1#p' "$tmp")"
  [ "$urls" = 1 ] && [ "$got" = "$DB" ] ||
    die "refused: could not point DATABASE_URL at '$DB' (template apps/api/.env.example changed shape?); no .env written"
  if ! grep -q '^THROTTLE_RELAXED=' "$tmp" && ! grep -q '^THROTTLER_LIMIT=' "$tmp"; then
    {
      echo
      echo "# Added by scripts/devops/provision-worktree.sh: the values CI's E2E job sets"
      echo "# (the e2e job in .github/workflows/ci.yml). Without them dev-login answers HTTP 429 in local E2E."
      echo "# THROTTLE_RELAXED is honoured only outside production (apps/api/src/config/env.ts)."
      echo "THROTTLE_RELAXED=true"
      echo "THROTTLER_LIMIT=2000"
    } >>"$tmp"
  else
    echo "note: apps/api/.env.example already sets a throttle value; left as the template has it" >&2
  fi
  # ln is atomic and fails if the target appeared meanwhile: never an overwrite.
  ln "$tmp" "$ENV_FILE" || die "refused: $ENV_FILE appeared while provisioning; left it untouched"
  echo "created $ENV_FILE (DATABASE_URL -> scratch db $DB, throttle relaxed)"
fi

echo "== pnpm install --frozen-lockfile (DATABASE_URL empty)"
DATABASE_URL='' pnpm install --frozen-lockfile
echo "== pnpm --filter @crm/web build (DATABASE_URL empty; generates routeTree.gen.ts)"
DATABASE_URL='' pnpm --filter @crm/web build
[ -s apps/web/app/routeTree.gen.ts ] ||
  die "web build finished but apps/web/app/routeTree.gen.ts is missing or empty"

# Always read the db the .env actually names (a kept .env may predate --db, or point at crm_db).
NAME=""
if [ -f "$ENV_FILE" ]; then
  NAME="$(sed -n 's#^DATABASE_URL=postgresql://[^/]*/\([^?]*\)$#\1#p' "$ENV_FILE" | sed -n 1p)"
fi
if [ -z "$NAME" ] || [ "$NAME" = "crm_db" ] || ! printf '%s' "$NAME" | grep -Eq '^crm_[a-z0-9_]+$'; then
  echo
  echo "WARNING: $ENV_FILE does not name a disposable scratch db (got '${NAME:-?}')."
  echo "Do not run db:push / db:seed / a dev server with it; pass DATABASE_URL inline instead."
  exit 0
fi
if [ "$DB_GIVEN" = 1 ] && [ "$NAME" != "$DB" ]; then
  echo
  echo "NOTE: the kept $ENV_FILE names '$NAME', not --db '$DB'. The commands below use '$NAME';"
  echo "edit $ENV_FILE by hand if you meant '$DB'."
fi
cat <<EOF

Provisioned. Database steps are manual (this script never connects to a database):
  # 1. create the scratch db (docker-compose Postgres shown; check which Postgres answers first:
  #    SELECT current_database(), version();)
  docker compose exec postgres createdb -U crm_user $NAME
  # 2. schema + seed, DATABASE_URL inline (never export it)
  DATABASE_URL=postgresql://crm_user:<password>@localhost:5432/$NAME pnpm --filter @crm/api db:push
  DATABASE_URL=postgresql://crm_user:<password>@localhost:5432/$NAME pnpm --filter @crm/api db:seed
  # 3. a scratch api+web stack on free ports
  DATABASE_URL=postgresql://crm_user:<password>@localhost:5432/$NAME scripts/devops/start-scratch-stack.sh
See docs/runbooks/worktree-bootstrap.md.
EOF
