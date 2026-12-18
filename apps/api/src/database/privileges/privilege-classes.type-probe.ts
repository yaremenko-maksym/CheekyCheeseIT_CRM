import type {
  EvidenceGrantColumns,
  RETENTION_OWNER_EVIDENCE_COLUMN_GRANT,
  RETENTION_OWNER_REDACTION_COLUMN_GRANT,
  RedactionGrantColumns,
} from './privilege-classes'

/**
 * TYPES ONLY (same convention as `rss.provider.type-probe.ts`): no runtime statement, so the
 * mutation gate has nothing to mutate. `Holds<…>` accepts only `true`; a probe whose condition
 * is `false` is a compile error, and `@ts-expect-error` claims exactly that error. Compiled by
 * `pnpm typecheck` (backlog 292).
 *
 * HOW IT FAILS: widen a grant's declared type back to plain `ColumnWriteGrant` (columns
 * `readonly string[]`) and a longer list becomes assignable — the error disappears, the
 * directive goes unused, and `tsc` reports it.
 */
type Holds<T extends true> = T
type EvidenceColumns = (typeof RETENTION_OWNER_EVIDENCE_COLUMN_GRANT)['columns']
type RedactionColumns = (typeof RETENTION_OWNER_REDACTION_COLUMN_GRANT)['columns']

/** The declared lists themselves fit, so the refusals below are about length, not shape. */
export type EvidenceListFits = Holds<EvidenceGrantColumns extends EvidenceColumns ? true : false>
export type RedactionListFits = Holds<RedactionGrantColumns extends RedactionColumns ? true : false>

/** Appending a seventh column to the evidence-row INSERT grant does not compile. */
export type EvidenceRefusesAppendedColumn = Holds<
  // @ts-expect-error a seven-column list is not the evidence grant's six-column tuple
  readonly [...EvidenceGrantColumns, 'created_at'] extends EvidenceColumns ? true : false
>

/** Appending a second column to the redaction UPDATE grant does not compile. */
export type RedactionRefusesAppendedColumn = Holds<
  // @ts-expect-error a two-column list is not the redaction grant's one-column tuple
  readonly [...RedactionGrantColumns, 'actor_id'] extends RedactionColumns ? true : false
>
