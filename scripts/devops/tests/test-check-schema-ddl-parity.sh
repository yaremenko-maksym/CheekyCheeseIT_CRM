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

# Removals (CR-L-1 / SO-5). Each base-push-* fixture is the head schema plus one item the
# PR removes from the schema; with no manual DROP, database 1 is that base push itself.
# A removal fails for a constraint or a unique index on a table the head still declares,
# and for a FOREIGN KEY of a removed table into a declared table; a NOT NULL column with
# no default fails through the manual-only rule; everything else warns.
users_line() { sed "s/^    role public.role NOT NULL,\$/    role public.role NOT NULL,\n    $1,/" "$WS/head.sql"; }
head_plus() { grep -v '^\\unrestrict' "$WS/head.sql"; printf '%s\n' "$@"; }
users_line 'legacy text NOT NULL' >"$WS/base-push-legacy.sql"
users_line 'legacy_note text' >"$WS/base-push-nullable.sql"
users_line 'legacy_n integer DEFAULT 0 NOT NULL' >"$WS/base-push-col-default.sql"
sed "s/^    CONSTRAINT users_score_check/    CONSTRAINT users_email_check CHECK ((email <> ''::text)),\n&/" "$WS/head.sql" >"$WS/base-push-check.sql"
head_plus 'CREATE UNIQUE INDEX users_role_uq ON public.users USING btree (role);' >"$WS/base-push-unique.sql"
head_plus 'ALTER TABLE ONLY public.events' '    ADD CONSTRAINT events_pkey PRIMARY KEY (id, at);' >"$WS/base-push-pkey.sql"
head_plus 'CREATE INDEX users_score_idx ON public.users USING btree (score);' >"$WS/base-push-index.sql"
head_plus 'CREATE TABLE public.legacy (' '    id uuid NOT NULL,' "    CONSTRAINT legacy_id_check CHECK ((id IS NOT NULL))" ');' \
  'ALTER TABLE ONLY public.legacy' '    ADD CONSTRAINT legacy_pkey PRIMARY KEY (id);' \
  'CREATE UNIQUE INDEX legacy_uq ON public.legacy USING btree (id);' >"$WS/base-push-table.sql"
sed "s/^    'DROP'\$/    'DROP',\n    'LEGACY'/" "$WS/head.sql" >"$WS/base-push-label.sql"

# CR-M-1 of PR #1765: a removed table keeps its FOREIGN KEY into a table the head still declares.
head_plus 'CREATE TABLE public.legacy_ref (' '    id uuid NOT NULL,' '    user_id uuid NOT NULL' ');' \
  'ALTER TABLE ONLY public.legacy_ref' '    ADD CONSTRAINT legacy_ref_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);' \
  >"$WS/base-push-fk.sql"
# The same with ON DELETE CASCADE / SET NULL: the leftover table still constrains users.
for action in CASCADE 'SET NULL'; do
  tag="$(printf '%s' "$action" | tr 'A-Z ' 'a-z-')"
  head_plus "CREATE TABLE public.legacy_$tag (" '    id uuid NOT NULL,' '    user_id uuid' ');' \
    "ALTER TABLE ONLY public.legacy_$tag" "    ADD CONSTRAINT legacy_${tag}_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE $action;" \
    >"$WS/base-push-fk-$tag.sql"
done
head_plus 'CREATE TABLE public.legacy_parent (' '    id uuid NOT NULL' ');' \
  'CREATE TABLE public.legacy_child (' '    parent_id uuid NOT NULL' ');' \
  'ALTER TABLE ONLY public.legacy_child' '    ADD CONSTRAINT legacy_child_parent_fk FOREIGN KEY (parent_id) REFERENCES public.legacy_parent(id);' \
  >"$WS/base-push-fk-removed-target.sql"

removed() { run compare "$WS/base-push-$1.sql" "$WS/head.sql" --base-push "$WS/base-push-$1.sql"; }

assert_red "removed NOT NULL column without a default, no manual DROP -> blocked by the manual-only rule" \
  --contains "! COLUMN public.users: legacy text NOT NULL" \
  --contains "NOT NULL column(s) with no default exist only in the manual DDL" \
  --not-contains "x COLUMN public.users: legacy" \
  -- removed legacy

assert_red "removed inline CHECK constraint on a declared table, no manual DROP -> blocked, names it" \
  --contains "x COLUMN public.users: CONSTRAINT users_email_check CHECK" \
  --contains "rejects rows the app now treats as valid" \
  -- removed check

assert_red "removed unique index on a declared table, no manual DROP -> blocked, names it" \
  --contains "x CREATE UNIQUE INDEX users_role_uq ON public.users" \
  -- removed unique

assert_red "removed out-of-line constraint on a declared table, no manual DROP -> blocked, names it" \
  --contains "x ALTER TABLE ONLY public.events ADD CONSTRAINT events_pkey PRIMARY KEY (id, at)" \
  -- removed pkey

assert_green "removed nullable column, no manual DROP -> warning, not a failure" \
  --contains "::warning::1 item(s) the PR removes from the schema stay in production" \
  --contains "~ COLUMN public.users: legacy_note text" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- removed nullable

assert_green "removed NOT NULL column with a default, no manual DROP -> warning, not a failure" \
  --contains "~ COLUMN public.users: legacy_n integer DEFAULT 0 NOT NULL" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- removed col-default

assert_green "removed plain index, no manual DROP -> warning, not a failure" \
  --contains "~ CREATE INDEX users_score_idx ON public.users" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- removed index

assert_green "removed whole table with its constraints and unique index -> warning, not a failure" \
  --contains "::warning::5 item(s) the PR removes from the schema stay in production" \
  --contains "~ ALTER TABLE ONLY public.legacy ADD CONSTRAINT legacy_pkey PRIMARY KEY (id)" \
  --contains "~ CREATE UNIQUE INDEX legacy_uq ON public.legacy" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- removed table

assert_red "removed table with a FOREIGN KEY into a declared table, no manual DROP -> blocked, names it (CR-M-1)" \
  --contains "x ALTER TABLE ONLY public.legacy_ref ADD CONSTRAINT legacy_ref_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id)" \
  --contains "FOREIGN KEY" \
  --not-contains "~ ALTER TABLE ONLY public.legacy_ref ADD CONSTRAINT" \
  -- removed fk

assert_red "removed table with a FOREIGN KEY ... ON DELETE CASCADE into a declared table -> blocked" \
  --contains "x ALTER TABLE ONLY public.legacy_cascade ADD CONSTRAINT legacy_cascade_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE" \
  -- removed fk-cascade

assert_red "removed table with a FOREIGN KEY ... ON DELETE SET NULL into a declared table -> blocked" \
  --contains "x ALTER TABLE ONLY public.legacy_set-null ADD CONSTRAINT legacy_set-null_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL" \
  -- removed fk-set-null

assert_green "removed table with a FOREIGN KEY into another removed table -> warning, not a failure" \
  --contains "~ ALTER TABLE ONLY public.legacy_child ADD CONSTRAINT legacy_child_parent_fk FOREIGN KEY" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- removed fk-removed-target

assert_green "removed enum label, no manual change -> warning, not a failure" \
  --contains "~ ENUM public.role LABEL 'LEGACY'" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- removed label

assert_green "removed constraint with a manual DROP -> parity, no warning" \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  --not-contains "::warning::" \
  -- run compare "$WS/head.sql" "$WS/head.sql" --base-push "$WS/base-push-check.sql"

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

# A column leaves the schema in two deploys, so production's view may still select it.
# Only additional plain columns that the head's tables no longer declare are tolerated;
# everything else in the view must match.
view_dump() { head_plus "CREATE VIEW public.$1 AS" " SELECT $2" "   FROM ${4:-public.users}" "  WHERE ($3);"; }
view_dump live_users 'id, email, lower(email) AS email_key' 'deleted_at IS NULL' >"$WS/head-view.sql"
view_dump live_users 'id, legacy, email, lower(email) AS email_key, "old note"' 'deleted_at IS NULL' >"$WS/view-extra.sql"
view_dump live_users 'id, legacy, lower(email) AS email_key' 'deleted_at IS NULL' >"$WS/view-missing-column.sql"
view_dump live_users 'email, id, legacy, lower(email) AS email_key' 'deleted_at IS NULL' >"$WS/view-changed-order.sql"
view_dump live_users 'id, legacy, email, lower(email) AS email_key' 'deleted_at IS NOT NULL' >"$WS/view-changed-where.sql"
view_dump live_users 'id, legacy, email, upper(email) AS email_key' 'deleted_at IS NULL' >"$WS/view-changed-expression.sql"
view_dump live_users 'id, email, lower(email) AS email_key, upper(email) AS shout' 'deleted_at IS NULL' >"$WS/view-extra-expression.sql"
view_dump live_users 'id, email AS legacy, email, lower(email) AS email_key' 'deleted_at IS NULL' >"$WS/view-extra-alias.sql"
view_dump other_users 'id, legacy, email, lower(email) AS email_key' 'deleted_at IS NULL' >"$WS/view-renamed.sql"
view_dump "live_users WITH (security_invoker='true')" 'id, legacy, email, lower(email) AS email_key' 'deleted_at IS NULL' >"$WS/view-other-options.sql"
view_dump live_users 'DISTINCT id, email' 'deleted_at IS NULL' >"$WS/head-view-distinct.sql"
view_dump live_users 'DISTINCT id, email, legacy' 'deleted_at IS NULL' >"$WS/view-extra-distinct.sql"

assert_green "production's view selects more plain columns -> visible warning that names them" \
  --contains '::warning::view public.live_users selects column(s) in production that the schema no longer declares: legacy, "old note".' \
  --contains "Schema parity: OK" \
  --not-contains "::error::" \
  -- run compare "$WS/view-extra.sql" "$WS/head-view.sql"

for difference in missing-column changed-order changed-where changed-expression extra-expression extra-alias renamed other-options; do
  assert_red "production's view: $difference -> blocked" \
    --contains "  - CREATE VIEW public.live_users AS SELECT id, email" \
    --not-contains "::warning::view" \
    -- run compare "$WS/view-$difference.sql" "$WS/head-view.sql"
done

view_dump live_users 'id, score, email, lower(email) AS email_key' 'deleted_at IS NULL' >"$WS/view-narrowed.sql"
assert_red "the PR takes a column out of the view that the table keeps -> blocked" \
  --contains "  - CREATE VIEW public.live_users AS SELECT id, email" \
  --not-contains "::warning::view" \
  -- run compare "$WS/view-narrowed.sql" "$WS/head-view.sql"

JOINED='(public.users u JOIN public.events e ON ((e.id = u.score)))'
view_dump live_users 'u.id, u.email' 'u.score > 0' "$JOINED" >"$WS/head-view-join.sql"
view_dump live_users 'u.id, u.legacy, u.email' 'u.score > 0' "$JOINED" >"$WS/view-join-gone.sql"
view_dump live_users 'u.id, u.email, e.at' 'u.score > 0' "$JOINED" >"$WS/view-join-narrowed.sql"
assert_green "a joined view selects a column neither table declares -> visible warning" \
  --contains "no longer declares: u.legacy." \
  --contains "Schema parity: OK" \
  -- run compare "$WS/view-join-gone.sql" "$WS/head-view-join.sql"
assert_red "a joined view loses a column the second table keeps -> blocked" \
  --contains "  - CREATE VIEW public.live_users AS SELECT u.id, u.email" \
  --not-contains "::warning::view" \
  -- run compare "$WS/view-join-narrowed.sql" "$WS/head-view-join.sql"

view_dump live_users 'id, email' 'deleted_at IS NULL' public.all_users >"$WS/head-view-unknown.sql"
view_dump live_users 'id, legacy, email' 'deleted_at IS NULL' public.all_users >"$WS/view-unknown.sql"
assert_red "a view that reads something other than a declared table -> blocked" \
  --contains "  - CREATE VIEW public.live_users AS SELECT id, email FROM public.all_users" \
  --not-contains "::warning::view" \
  -- run compare "$WS/view-unknown.sql" "$WS/head-view-unknown.sql"

SUBQUERY='( SELECT users.id, users.score AS points FROM public.users) s'
view_dump live_users 's.id' 's.id IS NOT NULL' "$SUBQUERY" >"$WS/head-view-subquery.sql"
view_dump live_users 's.id, s.points' 's.id IS NOT NULL' "$SUBQUERY" >"$WS/view-subquery.sql"
assert_red "a view that reads a subquery -> blocked" \
  --contains "  - CREATE VIEW public.live_users AS SELECT s.id FROM" \
  --not-contains "::warning::view" \
  -- run compare "$WS/view-subquery.sql" "$WS/head-view-subquery.sql"

assert_red "an extra column under DISTINCT changes the rows -> blocked" \
  --contains "  - CREATE VIEW public.live_users AS SELECT DISTINCT id" \
  -- run compare "$WS/view-extra-distinct.sql" "$WS/head-view-distinct.sql"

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
