/**
 * The text helpers both privilege SQL generators share: validated identifiers, literals,
 * the class list and the header of a generated file. `generate-privilege-sql.ts` writes the
 * grants with them, `generate-privilege-check-sql.ts` the catalog check.
 */

import {
  CLASS_PRIVILEGES,
  PRIVILEGE_CLASSES,
  type PrivilegeClass,
  type TablePrivilege,
} from './privilege-classes'

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/

/**
 * Every identifier reaching the generated SQL is validated, not escaped. A name that
 * needs quoting, or that could carry SQL, is a bug in the manifest rather than something
 * to render safely — so it throws at generation time instead of producing a file nobody
 * reads closely.
 */
export function ident(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new Error(
      `privilege manifest: ${JSON.stringify(name)} is not a plain lower-case identifier`,
    )
  }
  return name
}

export function literal(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export const CLASSES: readonly PrivilegeClass[] = Object.keys(PRIVILEGE_CLASSES) as PrivilegeClass[]

/** The relations of a class, sorted, validated. */
export function relationsOf(cls: PrivilegeClass): string[] {
  return [...PRIVILEGE_CLASSES[cls]].map(ident).sort()
}

export function privilegesFor(
  cls: PrivilegeClass,
  role: 'app' | 'collector',
): readonly TablePrivilege[] {
  return CLASS_PRIVILEGES[cls][role]
}

export function header(file: string, title: string): string {
  return `-- ${file} — ${title}
--
-- GENERATED FILE. Do not edit by hand: regenerate with
--   pnpm --filter @crm/api db:privileges:generate
-- Source of truth: apps/api/src/database/privileges/privilege-classes.ts
-- Specification:   docs/architecture/2026-10-17-db-least-privilege-roles.md
--
-- Applied by deploy.yml as \`psql -v ON_ERROR_STOP=1 < file\`, which is statement-level
-- autocommit, so every statement below is idempotent and independently applicable.
`
}
