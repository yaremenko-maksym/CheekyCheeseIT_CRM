/**
 * Generates the two SQL files that carry the privilege model to production, from the one
 * declaration in `privilege-classes.ts`:
 *
 *   drizzle/manual/2026-10-18_db_grants.sql           — applies the model (file 2 of ADR §4)
 *   drizzle/manual/2026-10-18_db_privileges_check.sql  — asserts it (the catalog check of ADR §2),
 *                                                       built in `generate-privilege-check-sql.ts`
 *
 * Regenerate with `pnpm --filter @crm/api db:privileges:generate`;
 * `generate-privilege-sql.spec.ts` fails if the committed files differ from the output,
 * so neither file can be hand-edited into disagreeing with the manifest.
 *
 * WHY GENERATED, AND WHAT IT BUYS
 * -------------------------------
 * A grant and the assertion that the grant is in place are the same fact written twice.
 * Written by hand they drift — and they drift silently, because the check would then
 * assert the stale expectation and pass. Generated from one source they cannot: the only
 * thing left that can diverge is the DATABASE, which is exactly what the check is for.
 *
 * WHY PURE SQL, WITH NO psql META-COMMANDS
 * ----------------------------------------
 * `deploy.yml` applies manual files as `psql -v ON_ERROR_STOP=1 < file`, and
 * `database/manual-sql-statements.ts` (the splitter every forward-DDL spec uses) REFUSES a
 * file containing a backslash command, because such a file cannot be verified by sending
 * its statements to the server. Keeping both files free of meta-commands is what lets the
 * integration spec apply exactly the bytes production applies.
 */
import {
  CLASS_PRIVILEGES,
  RETENTION_OWNER_COLUMN_WRITE_GRANTS,
  ROLES,
  STAGED_RELATIONS,
  collectorColumns,
  retentionOwnerPrivilegesFor,
} from './privilege-classes'
import { CLASSES, header, ident, literal, privilegesFor, relationsOf } from './privilege-sql-text'

/** File names, so the spec, the generator and the handoff cannot disagree. */
export const GRANTS_FILE = '2026-10-18_db_grants.sql'
export const ROLES_FILE = '2026-10-18_db_roles.sql'

/**
 * The collector's sequence grant: `USAGE` on the sequences OF the given tables, found
 * through `pg_depend` rather than by name.
 *
 * Exported and parameterised for one reason — so it can be RUN. No class C table is
 * assigned yet (ADR §4 step 8), so `buildGrantsSql` does not emit this block at all today,
 * which left its body — the `pg_depend` join that decides which sequences the collector
 * reaches — provable only by matching its text. `db-privileges.integration.spec.ts`
 * executes it against a probe table and asserts the OUTCOME: the class C table's sequence
 * granted, every other sequence in `public` untouched.
 *
 * `deptype IN ('a', 'i')`: 'a' is a `serial` column's owned sequence, 'i' an `IDENTITY`
 * one. A sequence created by hand and used by a DEFAULT has neither and is deliberately
 * not reached — the collector gets the sequences its own tables own, nothing else.
 */
export function collectorSequenceGrantSql(tables: readonly string[]): string {
  const names = tables.map((t) => literal(ident(t))).join(', ')
  return `DO $seqs$
DECLARE
  s text;
BEGIN
  FOR s IN
    SELECT seq.relname
      FROM pg_class seq
      JOIN pg_namespace n ON n.oid = seq.relnamespace AND n.nspname = 'public'
      JOIN pg_depend d ON d.objid = seq.oid AND d.classid = 'pg_class'::regclass
                      AND d.deptype IN ('a', 'i')
      JOIN pg_class t ON t.oid = d.refobjid
     WHERE seq.relkind = 'S'
       AND t.relname IN (${names})
  LOOP
    EXECUTE format('GRANT USAGE ON SEQUENCE public.%I TO %I', s, ${literal(ROLES.collector)});
  END LOOP;
END
$seqs$;
`
}

/**
 * The grant for STAGED relations (see STAGED_RELATIONS): the class's privileges, one table at a
 * time, only where the table exists. A plain `GRANT … ON TABLE` would fail with 42P01 on a
 * database the staged file has not reached, and abort the whole grants transaction.
 */
export function stagedGrantSql(
  tables: readonly string[],
  privileges: readonly string[],
  role: string,
): string {
  const lines = tables.map(
    (t) =>
      `  IF to_regclass(${literal(`public.${ident(t)}`)}) IS NOT NULL THEN\n` +
      `    GRANT ${privileges.join(', ')} ON TABLE public.${t} TO ${ident(role)};\n` +
      `  END IF;`,
  )
  return `-- staged relations (drizzle/manual-staged/): granted only where they exist.
DO $staged$
BEGIN
${lines.join('\n')}
END
$staged$;`
}

/**
 * File 2 of ADR §4 — the grants, applied LAST on every deploy, as ONE transaction.
 *
 * Shape: revoke everything from the three roles, then grant back exactly what each class
 * prescribes. Re-applying it therefore also REPAIRS drift (a hand-made grant on the live
 * database is undone by the next deploy), and the single transaction means no session
 * ever observes the intermediate state in which the append-only log or a
 * migration-internal table is briefly writable.
 */
export function buildGrantsSql(): string {
  const out: string[] = []
  out.push(header(GRANTS_FILE, 'privileges per table class (ADR §2, file 2 of §4)'))
  out.push(`--
-- The reset-then-grant shape is deliberate. Without the reset, a privilege granted by
-- hand on production would survive every deploy; with it, the deploy is the only thing
-- that decides privileges. The ADR's requirement that this be one transaction is what
-- makes the reset safe: privileges are catalog rows under MVCC, so no concurrent session
-- sees the window in which the roles hold nothing.
--
-- Measured on PostgreSQL 16.15 (2026-10-18): GRANT/REVOKE on a table takes NO lock on the
-- relation, so this transaction does not block API queries. \`lock_timeout\` is therefore
-- insurance against an unforeseen wait rather than an expected one: a deploy that cannot
-- get what it needs within 10 s fails loudly and leaves the previous, consistent state.

BEGIN;

SET LOCAL lock_timeout = '10s';
`)

  out.push(`-- Fail closed if the roles file has not run: granting to a missing role would abort
-- mid-transaction anyway, but the raise names the cause and the fix.
DO $guard$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(r, ', ' ORDER BY r)
    INTO missing
    FROM (VALUES (${literal(ROLES.app)}), (${literal(ROLES.collector)}), (${literal(
      ROLES.retentionOwner,
    )})) AS v(r)
   WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v.r);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'db-grants: role(s) % do not exist — apply ${ROLES_FILE} first (it is the FIRST manual DDL file in the deploy order)', missing
      USING ERRCODE = '42704';
  END IF;
END
$guard$;
`)

  const allRoles = [ROLES.app, ROLES.collector, ROLES.retentionOwner].map(ident).join(', ')
  out.push(`-- 1. Reset. Table-level first, so the column-level sweep below sees only true column
--    grants: revoking a privilege at table level does NOT revoke it at column level
--    (PostgreSQL REVOKE, "Notes"), which is why one statement cannot do both.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${allRoles};

REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${allRoles};

DO $columns$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT table_name, column_name, privilege_type, grantee
      FROM information_schema.column_privileges
     WHERE table_schema = 'public'
       AND grantee IN (${[ROLES.app, ROLES.collector, ROLES.retentionOwner]
         .map((x) => literal(x))
         .join(', ')})
  LOOP
    EXECUTE format('REVOKE %s (%I) ON TABLE public.%I FROM %I',
                   r.privilege_type, r.column_name, r.table_name, r.grantee);
  END LOOP;
END
$columns$;
`)

  out.push('-- 2. Grant back, one statement per class and role.')
  for (const cls of CLASSES) {
    const relations = relationsOf(cls)
    const why = CLASS_PRIVILEGES[cls].why
    if (relations.length === 0) {
      out.push(`-- class ${cls}: no relations assigned. ${why}\n`)
      continue
    }
    out.push(`-- class ${cls} — ${why}`)
    for (const [roleKey, roleName] of [
      ['app', ROLES.app],
      ['collector', ROLES.collector],
      // The retention owner is granted here too, and must be: step 1 above revokes ALL
      // privileges from all three roles on every deploy, so a grant made anywhere else —
      // by the 1.3b DDL file, or by hand on production — survives exactly until the next
      // deploy and then disappears with nothing reported. The manifest is the only place
      // a privilege of this role can live and still be there tomorrow.
      ['retentionOwner', ROLES.retentionOwner],
    ] as const) {
      const privileges =
        roleKey === 'retentionOwner'
          ? retentionOwnerPrivilegesFor(cls)
          : privilegesFor(cls, roleKey)
      if (privileges.length === 0) {
        out.push(`--   ${roleName}: nothing.`)
        continue
      }
      const present = relations.filter((r) => !(r in STAGED_RELATIONS))
      const staged = relations.filter((r) => r in STAGED_RELATIONS)
      if (present.length > 0) {
        const list = present.map((r) => `  public.${r}`).join(',\n')
        out.push(`GRANT ${privileges.join(', ')} ON TABLE\n${list}\n  TO ${ident(roleName)};`)
      }
      if (staged.length > 0) out.push(stagedGrantSql(staged, privileges, roleName))
    }
    out.push('')
  }

  const columnEntries = Object.entries(collectorColumns)
  out.push(`-- 3. Class D column-level SELECT for ${ROLES.collector}. A table-level grant would
--    silently cover every column, including credentials and finance columns, so class D
--    carries no table-level SELECT and the columns are named one by one.`)
  if (columnEntries.length === 0) {
    out.push('--    No class D table is assigned yet (ADR §4 step 8).\n')
  } else {
    for (const [table, columns] of columnEntries.sort(([a], [b]) => a.localeCompare(b))) {
      const cols = columns.map(ident).join(', ')
      out.push(
        `GRANT SELECT (${cols}) ON TABLE public.${ident(table)} TO ${ident(ROLES.collector)};`,
      )
    }
    out.push('')
  }

  out.push(`-- 3b. The ONLY non-SELECT column-level grants the model admits (owner decisions 2 and 3,
--    2026-10-22). The redaction rewrites ONE column of the subject row and writes SIX
--    columns of its evidence row, and gets exactly those — never table-level UPDATE or
--    INSERT. Part 3 of the check admits exactly these tuples and still reports every other
--    column-level write.
--    The failing runs that justify them (r5 Task 1.4b-iii; PostgreSQL 16.15, scratch
--    database, 2026-10-22 and 2026-10-23), calling
--    SELECT crm_retention_redact_action_reason(<action id>, 'dsr-failrun', <actor id>):
--      with SELECT, DELETE only             -> SQLSTATE 42501 "permission denied for table
--                                              job_queue_actions" at the function's UPDATE
--      plus UPDATE (reason)                 -> SQLSTATE 42501, same message, now at the
--                                              function's INSERT of the evidence row; the
--                                              redaction rolled back with it
--      plus INSERT on the six columns below -> true: reason redacted, one REASON_REDACTED row
--      ...and each of the six removed singly -> SQLSTATE 42501 again, so all six are needed
--    Full record, including the two columns proven NOT needed: privilege-classes.ts,
--    RETENTION_OWNER_COLUMN_WRITE_GRANTS.
${RETENTION_OWNER_COLUMN_WRITE_GRANTS.map(
  (grant) =>
    `GRANT ${grant.privilege} (${grant.columns.map(ident).join(', ')}) ON TABLE public.${ident(
      grant.relation,
    )} TO ${ident(grant.role)};`,
).join('\n')}
`)

  out.push(`-- 4. Sequences. ${ROLES.app} calls nextval and reads currval; never UPDATE, which is
--    setval — the ability to rewind a sequence and collide ids (ADR §2, "Sequences").
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ident(ROLES.app)};
`)
  const classCTables = relationsOf('C')
  if (classCTables.length === 0) {
    out.push(`-- ${ROLES.collector}: USAGE only on the sequences of its class C tables. No class C
--    table is assigned yet, so no sequence grant is issued — fail closed.
`)
  } else {
    out.push(collectorSequenceGrantSql(classCTables))
  }

  out.push(`COMMIT;
`)
  // Read off the OUTPUT, not off a counter kept alongside it: a counter can disagree with
  // what was emitted (and its arithmetic is unobservable in the generated file, so nothing
  // would notice). A grants file with no GRANT in it would silently leave the API with
  // nothing but the default privileges.
  // `ON TABLE` specifically, not any GRANT: the sequence grant is emitted unconditionally,
  // so a manifest that classified nothing would still produce a file with a GRANT in it —
  // and an API with access to every sequence and not one table.
  // Only a CLASS TABLE grant starts a chunk with `GRANT `: the sequence grant is emitted
  // unconditionally but its chunk opens with the `-- 4. Sequences.` comment, so a manifest
  // that classified nothing would otherwise produce a file granting every sequence and not
  // one table.
  //
  // THAT MAKES THE CHUNK SHAPE OF EVERY UNCONDITIONAL BLOCK LOAD-BEARING, which is not
  // obvious and was broken once: fix round 1 of PR #1095 first emitted the two section-3b
  // column grants as chunks of their own, and since those are also unconditional, this
  // guard stopped firing on an empty manifest — caught by "refuses a manifest with no
  // grants at all" rather than by review. Section 3b is therefore ONE chunk opening with
  // its `-- 3b.` comment, like section 4. A new unconditional block must do the same, or
  // this guard must stop inferring "a class grant exists" from a chunk's first word.
  if (!out.some((chunk) => chunk.startsWith('GRANT '))) {
    throw new Error('privilege manifest: no grants emitted — the manifest is empty')
  }
  return `${out.join('\n').trimEnd()}\n`
}
