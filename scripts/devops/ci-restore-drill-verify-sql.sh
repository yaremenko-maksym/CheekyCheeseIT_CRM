#!/usr/bin/env bash
# ci-restore-drill-verify-sql.sh — run the restore drill's verification query
# on a real Postgres (audit F4). The guard tests only see that query through a
# docker shim; this proves its two predicates on the engine itself.
#
# CI only (ci.yml, job ddl_parity): needs PG_CONTAINER, the id of the job's
# throwaway Postgres service. Works in a scratch database it creates and drops;
# it never touches the service's own database or any other.
#
# Fixture: `users` (one row), `projects` (empty), `ghost` declared but absent.
# Expected row "2|ghost|ghost,projects": two tables restored, `ghost` missing,
# and both the absent and the empty core table reported empty.
set -euo pipefail
: "${PG_CONTAINER:?PG_CONTAINER (the CI Postgres service container id) is required}"
DB=restore_drill_verify

psql_in() { docker exec -i "$PG_CONTAINER" psql -X -q -At -F '|' -U crm_user -v ON_ERROR_STOP=1 "$@"; }

psql_in -d postgres -c "DROP DATABASE IF EXISTS ${DB}" -c "CREATE DATABASE ${DB}"
trap 'psql_in -d postgres -c "DROP DATABASE IF EXISTS ${DB}" || true' EXIT
psql_in -d "$DB" <<'SQL'
CREATE TABLE public.users (id int);
INSERT INTO public.users VALUES (1);
CREATE TABLE public.projects (id int);
SQL

row="$(DECLARED_TABLES=users,projects,ghost CORE_TABLES=users,projects,ghost \
  bash "$(dirname "$0")/check-backup-restore.sh" --verify-sql | psql_in -d "$DB")"
echo "verify row: ${row}"
if [ "$row" != "2|ghost|ghost,projects" ]; then
  echo "::error::restore-drill verify query returned '${row}', expected '2|ghost|ghost,projects'"
  exit 1
fi
echo "restore-drill verify query: OK on $(psql_in -d "$DB" -c 'SHOW server_version')"
