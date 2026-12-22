#!/usr/bin/env bash
# test-check-schema-ddl-parity.sh — proves scripts/devops/check-schema-ddl-parity.py
# goes RED when the head push declares something the base push + manual DDL lacks
# (task-audit-hardening §C3/§C4, backlog 434), and stays green on the differences
# that are not drift: column order (ADD COLUMN appends), objects Drizzle does not
# model (triggers, functions with `;` in a dollar-quoted body), enum label order.
#
# The fixtures are pg_dump --schema-only shaped text. The end-to-end proof against a
# real Postgres is the `ddl_parity` job in ci.yml; this file pins the comparator.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-schema-ddl-parity.py"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

cat >"$WS/head.sql" <<'SQL'
--
-- PostgreSQL database dump
--
\restrict abc123
SET statement_timeout = 0;
SELECT pg_catalog.set_config('search_path', '', false);
CREATE TYPE public.role AS ENUM (
    'ADMIN',
    'HR',
    'DROP'
);
CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    score integer DEFAULT 0 NOT NULL,
    role public.role NOT NULL,
    CONSTRAINT users_score_check CHECK ((score >= 0))
);
CREATE TABLE public.events (
    id bigint NOT NULL,
    at timestamp with time zone NOT NULL
)
PARTITION BY RANGE (at);
ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);
CREATE UNIQUE INDEX users_email_idx ON public.users USING btree (email);
\unrestrict abc123
SQL

# Same schema, different column order, plus objects only manual DDL creates.
cat >"$WS/base-ok.sql" <<'SQL'
\restrict zzz999
SET client_encoding = 'UTF8';
CREATE FUNCTION public.touch() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.score := NEW.score + 1;
  RETURN NEW;
END;
$$;
CREATE TYPE public.role AS ENUM (
    'ADMIN',
    'DROP',
    'HR'
);
CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    role public.role NOT NULL,
    score integer DEFAULT 0 NOT NULL,
    CONSTRAINT users_score_check CHECK ((score >= 0))
);
CREATE TABLE public.events (
    id bigint NOT NULL,
    at timestamp with time zone NOT NULL
)
PARTITION BY RANGE (at);
ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);
CREATE UNIQUE INDEX users_email_idx ON public.users USING btree (email);
CREATE INDEX users_hr_partial_idx ON public.users USING btree (email) WHERE (role = 'HR'::public.role);
CREATE TRIGGER users_touch BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.touch();
\unrestrict zzz999
SQL

# C4 negative control: the schema gained `score`, no manual file adds it.
grep -v 'score integer' "$WS/base-ok.sql" >"$WS/base-no-column.sql"
sed 's/score integer DEFAULT 0 NOT NULL/score integer DEFAULT 1 NOT NULL/' "$WS/base-ok.sql" >"$WS/base-default.sql"
grep -v 'users_email_idx' "$WS/base-ok.sql" >"$WS/base-no-index.sql"
grep -v "'HR'" "$WS/base-ok.sql" | grep -v users_hr_partial_idx >"$WS/base-no-label.sql"
sed 's/PARTITION BY RANGE (at)/PARTITION BY LIST (at)/' "$WS/base-ok.sql" >"$WS/base-partition.sql"
printf -- '-- empty\n' >"$WS/empty.sql"

run() { python3 "$GUARD" "$@"; }

assert_red "schema column without a manual file -> blocked, names the column" \
  --contains "COLUMN public.users: score integer DEFAULT 0 NOT NULL" \
  --contains "missing after base push" \
  -- run compare "$WS/base-no-column.sql" "$WS/head.sql"

assert_red "manual file creates the column with another default -> blocked" \
  --contains "COLUMN public.users: score integer DEFAULT 0 NOT NULL" \
  -- run compare "$WS/base-default.sql" "$WS/head.sql"

assert_red "schema index without a manual file -> blocked" \
  --contains "CREATE UNIQUE INDEX users_email_idx ON public.users USING btree (email)" \
  -- run compare "$WS/base-no-index.sql" "$WS/head.sql"

assert_red "schema enum label without a manual ALTER TYPE -> blocked" \
  --contains "ENUM public.role LABEL 'HR'" \
  -- run compare "$WS/base-no-label.sql" "$WS/head.sql"

assert_red "partition clause differs -> blocked (table tail is compared)" \
  --contains "TABLE public.events PARTITION BY RANGE (at)" \
  -- run compare "$WS/base-partition.sql" "$WS/head.sql"

assert_red "a dump without CREATE TABLE is refused, not read as parity" \
  --contains "the dump did not run" \
  -- run compare "$WS/empty.sql" "$WS/head.sql"

assert_green "column order, trigger, function body with ';', partial index -> parity" \
  --contains "Schema parity: OK" \
  --contains "+ CREATE TRIGGER users_touch" \
  --contains "notice: enum public.role label order differs" \
  --not-contains "::error::" \
  -- run compare "$WS/base-ok.sql" "$WS/head.sql"

assert_green "identical dumps -> parity" \
  --contains "Schema parity: OK" \
  -- run compare "$WS/head.sql" "$WS/head.sql"

# The base schema still declared `legacy`; the PR removes it from the schema.
sed 's/^    role public.role NOT NULL,$/    role public.role NOT NULL,\n    legacy text NOT NULL,/' "$WS/head.sql" >"$WS/base-push-legacy.sql"

assert_red "column removed from the schema without a manual DROP -> blocked, names it" \
  --contains "x COLUMN public.users: legacy text NOT NULL" \
  --contains "still exist after the PR's manual DDL" \
  -- run compare "$WS/base-push-legacy.sql" "$WS/head.sql" --base-push "$WS/base-push-legacy.sql"

assert_green "column removed from the schema with a manual DROP -> parity" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- run compare "$WS/head.sql" "$WS/head.sql" --base-push "$WS/base-push-legacy.sql"

# Rule 2 (CR-M-1): a column only the manual DDL creates, on a table Drizzle declares.
add_users_line() { sed "s/^    role public.role NOT NULL,\$/    role public.role NOT NULL,\n    $1,/" "$WS/base-ok.sql"; }
add_users_line 'manual_flag text NOT NULL' >"$WS/base-notnull.sql"
add_users_line 'manual_note text' >"$WS/base-nullable.sql"
add_users_line 'manual_n integer DEFAULT 0 NOT NULL' >"$WS/base-col-default.sql"
{
  add_users_line 'manual_seq integer NOT NULL' | grep -v '^\\unrestrict'
  cat <<'SQL'
ALTER TABLE public.users ALTER COLUMN manual_seq ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.users_manual_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
SQL
} >"$WS/base-identity.sql"
{
  add_users_line 'manual_serial integer NOT NULL' | grep -v '^\\unrestrict'
  printf '%s\n' "ALTER TABLE ONLY public.users ALTER COLUMN manual_serial SET DEFAULT nextval('public.users_manual_serial_seq'::regclass);"
} >"$WS/base-serial.sql"
{
  cat "$WS/base-ok.sql"
  printf '%s\n' 'CREATE TABLE public.manual_backup (' '    obligation_id uuid NOT NULL' ');'
} >"$WS/base-undeclared-table.sql"
{
  cat "$WS/base-ok.sql"
  printf '%s\n' 'CREATE UNIQUE INDEX users_role_uq ON public.users USING btree (role);'
} >"$WS/base-unique.sql"

assert_red "manual-only NOT NULL column without a default on a Drizzle table -> blocked, names it" \
  --contains "! COLUMN public.users: manual_flag text NOT NULL" \
  --contains "NOT NULL column(s) with no default exist only in the manual DDL" \
  -- run compare "$WS/base-notnull.sql" "$WS/head.sql"

assert_green "manual-only nullable column -> parity (listed, not failed)" \
  --contains "Schema parity: OK" \
  --contains "+ COLUMN public.users: manual_note text" \
  --not-contains "::error::" \
  -- run compare "$WS/base-nullable.sql" "$WS/head.sql"

assert_green "manual-only NOT NULL column with an inline default -> parity" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- run compare "$WS/base-col-default.sql" "$WS/head.sql"

assert_green "manual-only NOT NULL identity column (out-of-line ADD GENERATED) -> parity" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- run compare "$WS/base-identity.sql" "$WS/head.sql"

assert_green "manual-only NOT NULL serial column (out-of-line SET DEFAULT) -> parity" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- run compare "$WS/base-serial.sql" "$WS/head.sql"

assert_green "NOT NULL column on a table Drizzle does not declare -> parity" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- run compare "$WS/base-undeclared-table.sql" "$WS/head.sql"

assert_green "manual-only unique index on a Drizzle table -> visible warning, not a failure" \
  --contains "::warning::unique index or constraint on a Drizzle table" \
  --contains "users_role_uq" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- run compare "$WS/base-unique.sql" "$WS/head.sql"

assert_red "unknown subcommand -> usage error" \
  --contains "usage:" \
  -- run frobnicate

# plan reads the real deploy.yml (through check-prod-ddl-wiring.py's parser).
plan_order() {
  local out
  out="$(python3 "$GUARD" plan "$@")" || return 1
  printf '%s\n' "$out"
  # deploy.yml applies the audit-hardening constraints long before the IOU close file.
  python3 - "$out" <<'PY'
import sys
names = [line.split("\t")[1] for line in sys.argv[1].splitlines()]
want = ["2026-07-04_audit_hardening_constraints.sql", "2026-12-06_retained_iou_close.sql"]
sys.exit(0 if names == want else 1)
PY
}

assert_green "plan: deploy order, privilege-only and unwired files skipped with a reason" \
  --contains "skip 2026-10-18_db_grants.sql: per-class GRANTs only" \
  --contains "skip 2026-07-15_settle_phantom_cleanup.sql: deploy.yml does not apply it" \
  -- plan_order apps/api/drizzle/manual/2026-12-06_retained_iou_close.sql \
  apps/api/drizzle/manual/2026-10-18_db_grants.sql \
  apps/api/drizzle/manual/2026-07-15_settle_phantom_cleanup.sql \
  apps/api/drizzle/manual/2026-07-04_audit_hardening_constraints.sql

assert_green "plan --all: every wired file in deploy order, privilege-only skipped" \
  --contains "2026-07-04_audit_hardening_constraints.sql" \
  --contains "2026-12-06_retained_iou_close.sql" \
  --contains "skip 2026-10-18_db_roles.sql" \
  -- python3 "$GUARD" plan --all

assert_green "plan: no changed manual file -> nothing to apply" \
  --not-contains ".sql" \
  -- python3 "$GUARD" plan

guard_test_summary "test-check-schema-ddl-parity.sh"
