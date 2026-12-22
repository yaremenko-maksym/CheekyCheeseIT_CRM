#!/usr/bin/env bash
# ci-schema-ddl-parity.sh — task-audit-hardening §C3: does the PR's manual DDL create
# what its Drizzle schema change declares? Logic and rationale live in
# check-schema-ddl-parity.py; this script only drives git, pnpm and Postgres.
#
#   database 1 (crm_parity_base) = db:push of PARITY_BASE_SHA + the roles file + EVERY
#                                  manual file deploy.yml applies, in deploy order
#                                  (production re-applies them all on every deploy)
#   database 2 (crm_parity_head) = db:push of HEAD
#   then pg_dump --schema-only of both, compared by the python script.
#
# Env: PARITY_BASE_SHA (required), PG_CONTAINER (required: the Postgres 16 service
# container; psql and pg_dump run inside it so the client matches the server),
# PGUSER / PGPASSWORD / PGPORT (CI's throwaway service: crm_user / password / 5432),
# PARITY_WORK_DIR (default: mktemp -d). Both database names start with `crm_`, the
# prefix seed-db-guard.ts accepts as disposable. Never point this at a real database.
set -euo pipefail

: "${PARITY_BASE_SHA:?PARITY_BASE_SHA is required}"
: "${PG_CONTAINER:?PG_CONTAINER is required}"
PGUSER="${PGUSER:-crm_user}"
PGPASSWORD="${PGPASSWORD:-password}"
PGPORT="${PGPORT:-5432}"
ROOT="$(git rev-parse --show-toplevel)"
WORK="${PARITY_WORK_DIR:-$(mktemp -d)}"
GUARD="$ROOT/scripts/devops/check-schema-ddl-parity.py"
DB1=crm_parity_base
DB2=crm_parity_head
ROLES_FILE=2026-10-18_db_roles.sql

db_url() { printf 'postgresql://%s:%s@localhost:%s/%s' "$PGUSER" "$PGPASSWORD" "$PGPORT" "$1"; }
pg() { docker exec -i "$PG_CONTAINER" psql -q -v ON_ERROR_STOP=1 -U "$PGUSER" "$@"; }

# Install, compile catalogs, build @crm/shared (schema.ts imports it), then push.
push_tree() {
  local dir="$1" db="$2"
  echo "::group::db:push of $(git -C "$dir" rev-parse --short HEAD) into $db"
  (
    cd "$dir"
    pnpm install --frozen-lockfile --prefer-offline
    pnpm i18n:compile
    pnpm --filter @crm/shared build
    DATABASE_URL="$(db_url "$db")" pnpm --filter @crm/api db:push
  )
  echo "::endgroup::"
}

dump() { docker exec "$PG_CONTAINER" pg_dump --schema-only --no-owner --no-privileges -U "$PGUSER" -d "$1" >"$WORK/$1.sql"; }

git cat-file -e "${PARITY_BASE_SHA}^{commit}"
mkdir -p "$WORK"

# A failing git diff must fail the job, not read as "no manual file changed": write to a
# file under set -e (a process substitution's status is lost), then read the file.
git -C "$ROOT" diff --name-only --diff-filter=AMR "$PARITY_BASE_SHA" HEAD -- 'apps/api/drizzle/manual/*.sql' >"$WORK/changed.txt"
CHANGED=()
while IFS= read -r f; do CHANGED+=("$f"); done <"$WORK/changed.txt"
echo "Base ${PARITY_BASE_SHA}; manual files added or changed by this diff: ${#CHANGED[@]}"
printf '  %s\n' ${CHANGED[@]+"${CHANGED[@]}"}
# Log only: names a changed file deploy.yml does not apply (the wiring guard fails on it).
python3 "$GUARD" plan ${CHANGED[@]+"${CHANGED[@]}"} >/dev/null
python3 "$GUARD" plan --all >"$WORK/plan.tsv"
echo "Applies planned on database 1 (every wired file, deploy order): $(wc -l <"$WORK/plan.tsv")"

for db in "$DB1" "$DB2"; do
  pg -d postgres -c "DROP DATABASE IF EXISTS $db" -c "CREATE DATABASE $db"
done

push_tree "$ROOT" "$DB2"

BASE_TREE="$WORK/base-tree"
git -C "$ROOT" worktree add --detach "$BASE_TREE" "$PARITY_BASE_SHA" >/dev/null
push_tree "$BASE_TREE" "$DB1"
# Snapshot of the base schema before any manual DDL: a removal from the schema with no
# DROP is an item here, absent from the head push, and still present in database 1 after.
dump "$DB1"
mv "$WORK/$DB1.sql" "$WORK/base-push.sql"

# Deploy applies the roles file before every other manual file, and role-gated files
# (job_queue append-only triggers, redaction callable) refuse to run without the roles.
# No crm_roles.*_verifier GUC is set, so the roles get no password (the file's own contract).
echo "apply $ROLES_FILE (prerequisite, as deploy) -> $DB1"
pg -d "$DB1" <"$ROOT/apps/api/drizzle/manual/$ROLES_FILE"

while IFS=$'\t' read -r tx name; do
  [ -n "$name" ] || continue
  flags=()
  [ "$tx" = 1 ] && flags=(--single-transaction)
  echo "apply ${name}${flags[*]:+ (${flags[*]})} -> $DB1"
  if ! pg -d "$DB1" ${flags[@]+"${flags[@]}"} <"$ROOT/apps/api/drizzle/manual/$name"; then
    echo "::error::$name failed on the base-push database: production applies it to a schema of the same shape."
    exit 1
  fi
done <"$WORK/plan.tsv"

dump "$DB1"
dump "$DB2"
python3 "$GUARD" compare "$WORK/$DB1.sql" "$WORK/$DB2.sql" --base-push "$WORK/base-push.sql"
