#!/usr/bin/env python3
"""
check-schema-ddl-parity.py — a Drizzle schema change must ship with the manual DDL that
production runs (task-audit-hardening §C3, backlog 434).

Why. CI and E2E build their databases with `drizzle-kit push`; production gets only the
files of apps/api/drizzle/manual/ that deploy.yml applies. A column declared in
schema.ts with no manual file passes every test and fails in production with 42703
(backlog 434: six such objects, found by hand). check-prod-ddl-wiring.py proves each
manual file is copied and applied; nothing proved the files create what the schema
declares.

The comparison (driven by scripts/devops/ci-schema-ddl-parity.sh):
  database 1 = `db:push` of the PR base commit, then the roles file, then EVERY manual
               file deploy.yml applies, in deploy order (production re-applies them all
               on every deploy, so a PR that edits an old file is judged too);
  database 2 = `db:push` of the PR head.
Production's own baseline is not reproducible from the manual files alone (they assume
the push-era schema), so the base push stands in for it.

Subcommands:
  plan <changed-file>... | --all
                           print `<single_tx 0|1><TAB><file>` for each apply, in deploy
                           order, of the named manual files (--all: every applied file).
                           Files in PRIVILEGE_ONLY are skipped with their reason on
                           stderr; a named file deploy.yml does not apply is reported on
                           stderr (the wiring guard check-prod-ddl-wiring.py fails on it).
  compare <db1.sql> <db2.sql> [--base-push <base.sql>]
                           normalise both `pg_dump --schema-only` outputs and fail when
                           database 2 (what Drizzle models) holds an item database 1
                           lacks. One exception: a view that in database 1 only selects
                           more plain columns, which no table it reads declares any more,
                           is a warning (a column leaves in two deploys).
                           Items only database 1 holds are judged by kind:
                             - a column on a table Drizzle declares, absent from the
                               Drizzle table, NOT NULL and with no default (identity and
                               generated columns have one): FAIL. Every insert the app
                               makes omits it, so production rejects the row (23502).
                               Checked over the whole schema, not only this PR's delta;
                             - a UNIQUE / PRIMARY KEY index or constraint on a declared
                               table: a visible warning (it can reject rows the app
                               believes valid);
                             - anything else (triggers, functions, partial indexes,
                               tables Drizzle does not declare): a listed notice.
                           With --base-push (a dump of the base push taken BEFORE the
                           manual DDL), also judge removals without DDL: items the base
                           schema declared, the head schema no longer declares, and
                           database 1 still holds after the manual DDL.
                             - a constraint (CHECK, UNIQUE, PRIMARY KEY, FOREIGN KEY) or a
                               unique index on a table the head still declares: FAIL.
                               Production keeps rejecting rows the app now allows;
                             - a FOREIGN KEY of a removed table into a table the head
                               still declares: FAIL. Production keeps the leftover rows
                               and rejects deletes of the rows they reference;
                             - a NOT NULL column with no default: failed by the manual-only
                               column rule above, not listed twice;
                             - anything else (a nullable column, a column with a default,
                               a plain index, a whole table, an enum label): a warning.

The missing-item check is "compare only what Drizzle models" (task §C3). Each column is
its own item, because `ALTER TABLE ADD COLUMN` appends while a fresh push writes schema
order; enum labels are items too, and a label-order difference is a notice (production
appends; Drizzle does not depend on order).

Exit codes: 0 parity, 1 a missing item, a removed constraint / unique index / foreign key
without DDL,
a NOT NULL manual-only column (or a plan error), 2 usage / unreadable input.
"""

import importlib.util
import os
import re
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
WIRING_GUARD = os.path.join(SCRIPT_DIR, "check-prod-ddl-wiring.py")

# Manual files that change only roles, grants and privileges. Drizzle models none of
# that, the dumps are taken with --no-privileges, and these files cannot run on a
# push-only database (the grants file raises when the roles file has not run first).
PRIVILEGE_ONLY = {
    "2026-10-18_db_roles.sql": "creates the application roles; roles are not modelled by Drizzle",
    "2026-10-18_db_grants.sql": "per-class GRANTs only; dumps are compared with --no-privileges",
    "2026-10-18_db_privileges_check.sql": "a read-only catalog check of grants, creates nothing",
}

SINGLE_TX_RE = re.compile(r"(?<!\S)(?:--single-transaction|-1)(?!\S)")


# ── plan ──────────────────────────────────────────────────────────────────────


def load_wiring_guard():
    sys.dont_write_bytecode = True  # no scripts/devops/__pycache__ left in the tree
    spec = importlib.util.spec_from_file_location("prod_ddl_wiring", WIRING_GUARD)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def deploy_applies():
    """[(file name, single_tx)] for every psql apply in deploy.yml, in execution order."""
    guard = load_wiring_guard()
    steps = guard.parse_steps(guard.read_deploy_yml())
    return [(name, bool(SINGLE_TX_RE.search(cmd))) for _job, name, cmd in guard.applied_commands(steps)]


def plan(changed, applies):
    """Return (apply list, notes). Pure: `applies` is deploy_applies() output."""
    changed = {os.path.basename(c) for c in changed if c.endswith(".sql")}
    applied_names = {name for name, _tx in applies}
    notes = []
    for name in sorted(changed):
        if name in PRIVILEGE_ONLY:
            notes.append("skip {}: {}".format(name, PRIVILEGE_ONLY[name]))
        elif name not in applied_names:
            notes.append("skip {}: deploy.yml does not apply it (check-prod-ddl-wiring.py owns that)".format(name))
    out = [(name, tx) for name, tx in applies if name in changed and name not in PRIVILEGE_ONLY]
    return out, notes


# ── dump normalisation ────────────────────────────────────────────────────────

DOLLAR_TAG_RE = re.compile(r"\$[A-Za-z_0-9]*\$")
SKIP_LINE_RE = re.compile(r"^(--|\\restrict\b|\\unrestrict\b|SET |SELECT pg_catalog\.set_config\()")
CREATE_TABLE_RE = re.compile(r"^CREATE (?:UNLOGGED )?TABLE (\S+) \(")
CREATE_ENUM_RE = re.compile(r"^CREATE TYPE (\S+) AS ENUM \((.*)\)$", re.DOTALL)


def split_statements(dump):
    """Split pg_dump text into statements; dollar-quoted bodies may hold `;`."""
    statements, current, open_tag = [], [], None
    for line in dump.splitlines():
        if open_tag is None and not current and (not line.strip() or SKIP_LINE_RE.match(line)):
            continue
        current.append(line)
        for tag in DOLLAR_TAG_RE.findall(line):
            if open_tag is None:
                open_tag = tag
            elif tag == open_tag:
                open_tag = None
        if open_tag is None and line.rstrip().endswith(";"):
            statements.append("\n".join(current))
            current = []
    if current:
        statements.append("\n".join(current))
    return statements


def squash(text):
    return re.sub(r"\s+", " ", text).strip()


def split_top_level(body):
    """Split on commas outside parentheses and single quotes."""
    parts, depth, quoted, start = [], 0, False, 0
    for i, ch in enumerate(body):
        if ch == "'":
            quoted = not quoted
        elif not quoted and ch == "(":
            depth += 1
        elif not quoted and ch == ")":
            depth -= 1
        elif not quoted and depth == 0 and ch == ",":
            parts.append(body[start:i])
            start = i + 1
    parts.append(body[start:])
    return [squash(p) for p in parts if squash(p)]


def split_create_table(stmt):
    """(name, column body, tail) of a CREATE TABLE; the tail keeps PARTITION BY / INHERITS."""
    head = CREATE_TABLE_RE.match(stmt)
    if not head:
        return None
    start = stmt.index("(", head.end(1))
    depth, quoted = 0, False
    for i in range(start, len(stmt)):
        ch = stmt[i]
        if ch == "'":
            quoted = not quoted
        elif not quoted and ch == "(":
            depth += 1
        elif not quoted and ch == ")":
            depth -= 1
            if depth == 0:
                return head.group(1), stmt[start + 1 : i], stmt[i + 1 :]
    return None


def normalise(dump):
    """Return (items, enum_orders): a set of comparable strings and {type: [labels]}."""
    items, enum_orders = set(), {}
    for stmt in split_statements(dump):
        stmt = squash(stmt).rstrip(";").strip()
        if not stmt:
            continue
        table = split_create_table(stmt)
        enum = CREATE_ENUM_RE.match(stmt)
        if table:
            name, body, tail = table
            items.add(squash("TABLE {} {}".format(name, tail)))
            for part in split_top_level(body):
                items.add("COLUMN {}: {}".format(name, part))
        elif enum:
            name, body = enum.groups()
            labels = split_top_level(body)
            enum_orders[name] = labels
            for label in labels:
                items.add("ENUM {} LABEL {}".format(name, label))
        else:
            items.add(stmt)
    return items, enum_orders


def removed_without_ddl(base_dump, db1_dump, db2_dump):
    """Items the base push declared, the head push dropped, and database 1 still holds."""
    base, _ = normalise(base_dump)
    db1, _ = normalise(db1_dump)
    db2, _ = normalise(db2_dump)
    return sorted((base - db2) & db1)


CONSTRAINT_RE = re.compile(r"^ALTER TABLE (?:ONLY )?(\S+) ADD CONSTRAINT ")
INLINE_CONSTRAINT_RE = re.compile(r"^COLUMN (\S+): CONSTRAINT ")
# group(1) = the referenced table, whichever table holds the constraint.
FOREIGN_KEY_RE = re.compile(r"^(?:ALTER TABLE (?:ONLY )?\S+ ADD|COLUMN \S+:) CONSTRAINT \S+ FOREIGN KEY .*? REFERENCES (?:ONLY )?([^\s(]+)")


def classify_removed(removed, db2_dump, already_failed):
    """Split removals into (errors, warnings).

    A removal fails when it is a constraint or a unique index on a table the head still
    declares: production keeps rejecting rows the app now allows. It also fails when it is
    a FOREIGN KEY, held by any table (a removed one included), into a table the head still
    declares: production keeps the leftover rows and rejects a DELETE (or key UPDATE) of a
    referenced row that the app now treats as valid (CR-M-1 of PR #1765). A removed NOT
    NULL column with no default is left to the manual-only rule (`already_failed`).
    Everything else (a nullable column, a column with a default, a plain index, a whole
    table, an enum label) rejects none of the app's rows, so it only warns.
    """
    db2, _ = normalise(db2_dump)
    declared = declared_columns(db2)
    errors, warnings = [], []
    for item in removed:
        if item in already_failed:
            continue
        rule = CONSTRAINT_RE.match(item) or INLINE_CONSTRAINT_RE.match(item) or UNIQUE_INDEX_RE.match(item)
        fk = FOREIGN_KEY_RE.match(item)
        blocks = (rule and rule.group(1) in declared) or (fk and fk.group(1) in declared)
        (errors if blocks else warnings).append(item)
    return errors, warnings


def compare(db1_dump, db2_dump):
    """Return (missing, extra, notes): items of db2 absent from db1, the reverse, notices."""
    db1, db1_enums = normalise(db1_dump)
    db2, db2_enums = normalise(db2_dump)
    notes = []
    for name in sorted(set(db1_enums) & set(db2_enums)):
        if db1_enums[name] != db2_enums[name] and set(db1_enums[name]) == set(db2_enums[name]):
            notes.append("enum {} label order differs (production appends): {} vs schema {}".format(
                name, ", ".join(db1_enums[name]), ", ".join(db2_enums[name])))
    return sorted(db2 - db1), sorted(db1 - db2), notes


# One plain SELECT: a view with options, a CTE or DISTINCT (where an extra column changes
# the rows) does not match and stays an exact comparison.
VIEW_RE = re.compile(r"^CREATE VIEW (\S+) AS SELECT (?!DISTINCT\b)(.*)$")
PLAIN_COLUMN_RE = re.compile(r'(?:(?:\w+|"(?:[^"]|"")+")\.)*(?:\w+|"(?:[^"]|"")+")')


def split_view(item):
    """(name, select list, rest from FROM on) of a plain CREATE VIEW, else None."""
    view = VIEW_RE.match(item)
    if not view:
        return None
    name, body = view.groups()
    depth, quoted = 0, False
    for i, ch in enumerate(body):
        if ch == "'":
            quoted = not quoted
        elif not quoted and ch in "()":
            depth += 1 if ch == "(" else -1
        elif not quoted and depth == 0 and body.startswith(" FROM ", i):
            return name, split_top_level(body[:i]), body[i:]
    return None


# What a view reads. A comma of an argument list, a subquery or another view gives a name that
# is no declared table: the source is then unknown and the view stays a failure.
VIEW_SOURCE_RE = re.compile(r"(?:\b(?:FROM|JOIN)|,)\s[\s(]*([^\s(),]+)")
LAST_NAME_RE = re.compile(r'(?:\w+|"(?:[^"]|"")+")$')


def columns_are_gone(columns, rest, declared):
    """True if the view reads only declared tables and none of them declares these columns."""
    sources = VIEW_SOURCE_RE.findall(rest)
    names = {LAST_NAME_RE.search(column).group() for column in columns}
    return all(source in declared and not names & declared[source] for source in sources)


def split_wider_views(missing, extra, declared):
    """Return (still missing, [(view, extra columns)]).

    The first deploy of a column removal cannot recreate the view: the old API still reads
    the column by name. So a view of database 1 that differs only by additional plain
    columns the head no longer declares, the shared ones in the same order, is no gap.
    """
    production = {view[0]: view for view in map(split_view, extra) if view}
    still_missing, wider = [], []
    for item in missing:
        name, columns, rest = split_view(item) or (None, [], "")
        _, production_columns, production_rest = production.get(name, (None, [], None))
        shared, more = iter(columns), []
        expected = next(shared, None)
        for column in production_columns:
            if column == expected:
                expected = next(shared, None)
            else:
                more.append(column)
        same = rest == production_rest and expected is None and all(map(PLAIN_COLUMN_RE.fullmatch, more))
        if same and columns_are_gone(more, rest, declared):
            wider.append((name, more))
        else:
            still_missing.append(item)
    return still_missing, wider


COLUMN_ITEM_RE = re.compile(r'^COLUMN (\S+): ("(?:[^"]|"")+"|\S+) (.*)$')
UNIQUE_INDEX_RE = re.compile(r"^CREATE UNIQUE INDEX \S+ ON (?:ONLY )?(\S+) ")
UNIQUE_CONSTRAINT_RE = re.compile(r"^ALTER TABLE (?:ONLY )?(\S+) ADD CONSTRAINT \S+ (?:UNIQUE|PRIMARY KEY)\b")
INLINE_UNIQUE_RE = re.compile(r"^COLUMN (\S+): CONSTRAINT \S+ (?:UNIQUE|PRIMARY KEY)\b")


def declared_columns(items):
    """{table: {column names}} of every CREATE TABLE in a normalised dump."""
    tables = {}
    for item in items:
        if item.startswith("TABLE "):
            tables.setdefault(item.split(" ", 2)[1], set())
        m = COLUMN_ITEM_RE.match(item)
        if m and m.group(2) != "CONSTRAINT":
            tables.setdefault(m.group(1), set()).add(m.group(2))
    return tables


def has_default(table, column, definition, db1_items):
    """Inline DEFAULT / GENERATED, or pg_dump's out-of-line serial default / identity."""
    if re.search(r"\b(?:DEFAULT|GENERATED)\b", definition):
        return True
    alter = re.compile(r"^ALTER TABLE (?:ONLY )?{} ALTER COLUMN {} (?:SET DEFAULT|ADD GENERATED)\b".format(
        re.escape(table), re.escape(column)))
    return any(alter.match(item) for item in db1_items)


def classify_extras(db1_dump, db2_dump):
    """Return (errors, warnings) among items only database 1 holds, on tables Drizzle declares."""
    db1, _ = normalise(db1_dump)
    db2, _ = normalise(db2_dump)
    declared = declared_columns(db2)
    errors, warnings = [], []
    for item in sorted(db1 - db2):
        col = COLUMN_ITEM_RE.match(item)
        if col and col.group(2) != "CONSTRAINT":
            table, column, definition = col.groups()
            if (table in declared and column not in declared[table]
                    and re.search(r"\bNOT NULL\b", definition)
                    and not has_default(table, column, definition, db1)):
                errors.append(item)
            continue
        unique = UNIQUE_INDEX_RE.match(item) or UNIQUE_CONSTRAINT_RE.match(item) or INLINE_UNIQUE_RE.match(item)
        if unique and unique.group(1) in declared:
            warnings.append(item)
    return errors, warnings


# ── CLI ───────────────────────────────────────────────────────────────────────


def read(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return f.read()
    except OSError as e:
        print("check-schema-ddl-parity: cannot read {}: {}".format(path, e), file=sys.stderr)
        sys.exit(2)


def main(argv):
    if len(argv) >= 1 and argv[0] == "plan":
        applies = deploy_applies()
        if not applies:
            print("check-schema-ddl-parity: deploy.yml yielded 0 psql applies; refusing to plan blind", file=sys.stderr)
            return 1
        # --all: every applied file (the probe that measures a push-only database).
        changed = [name for name, _tx in applies] if argv[1:] == ["--all"] else argv[1:]
        out, notes = plan(changed, applies)
        for note in notes:
            print(note, file=sys.stderr)
        for name, tx in out:
            print("{}\t{}".format(1 if tx else 0, name))
        return 0
    if argv[:1] == ["compare"] and (len(argv) == 3 or (len(argv) == 5 and argv[3] == "--base-push")):
        db1_dump, db2_dump = read(argv[1]), read(argv[2])
        base_dump = read(argv[4]) if len(argv) == 5 else None
        dumps = [("database 1", db1_dump), ("database 2", db2_dump)]
        if base_dump is not None:
            dumps.append(("base push", base_dump))
        for label, text in dumps:
            if "CREATE TABLE" not in text:
                print("check-schema-ddl-parity: {} dump has no CREATE TABLE; the dump did not run".format(label))
                return 2
        missing, extra, notes = compare(db1_dump, db2_dump)
        for note in notes:
            print("notice: " + note)
        print("{} item(s) only in base push + manual DDL (not in the head push; judged below):".format(len(extra)))
        for item in extra:
            print("  + " + item)
        missing, wider_views = split_wider_views(missing, extra, declared_columns(normalise(db2_dump)[0]))
        for name, columns in wider_views:
            print("::warning::view {} selects column(s) in production that the schema no longer declares: {}."
                  " Recreate the view in a manual file once no running API reads them.".format(name, ", ".join(columns)))
        not_null, unique = classify_extras(db1_dump, db2_dump)
        for item in unique:
            print("::warning::unique index or constraint on a Drizzle table that the schema does not declare"
                  " (it can reject rows the app treats as valid): " + item)
        if not_null:
            print("::error::{} NOT NULL column(s) with no default exist only in the manual DDL, on tables Drizzle declares.".format(len(not_null)))
            print("Every insert the app makes omits them, so production rejects the row (23502). Declare the column in the schema, or give it a default or make it nullable in a manual file:")
            for item in not_null:
                print("  ! " + item)
        removed_all = removed_without_ddl(base_dump, db1_dump, db2_dump) if base_dump is not None else []
        removed, left_over = classify_removed(removed_all, db2_dump, set(not_null))
        if left_over:
            print("::warning::{} item(s) the PR removes from the schema stay in production after the manual DDL."
                  " None of them rejects a row the app writes; drop them in a manual file to keep the schemas aligned.".format(len(left_over)))
            for item in left_over:
                print("  ~ " + item)
        if removed:
            print("::error::{} constraint(s) or unique index(es) the PR removes from the schema stay in production after the manual DDL,"
                  " on tables the head schema still declares or as a FOREIGN KEY into one.".format(len(removed)))
            print("Production keeps enforcing them and rejects rows the app now treats as valid, or deletes of the rows a leftover FOREIGN KEY references. Add a manual DROP file and wire it in deploy.yml:")
            for item in removed:
                print("  x " + item)
        if missing:
            print("::error::{} item(s) the head schema declares are missing after base push + the PR's manual DDL.".format(len(missing)))
            print("Production would lack them. Add or fix a file under apps/api/drizzle/manual/ and wire it in deploy.yml:")
            for item in missing:
                print("  - " + item)
        if missing or removed or not_null:
            return 1
        print("Schema parity: OK (every item of the head push exists after base push + manual DDL;"
              " no manual-only NOT NULL column without a default on a Drizzle table;"
              " no removed constraint or unique index left on a declared table, or foreign key into one).")
        return 0
    print(__doc__.strip().split("\n\n")[0], file=sys.stderr)
    print("usage: check-schema-ddl-parity.py plan <changed-file>... | compare <db1.sql> <db2.sql> [--base-push <base.sql>]", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
