/**
 * HISTORICAL company-account ledger reader — kept for C1 (historical
 * COMPANY_ACCOUNT / COMPANY_DEPOSIT / DIVIDEND_TO_ADMIN rows stay readable and
 * counted) until S3a/S3b of the company-account removal. There is NO writer:
 * the company-account controller, service and its deposit / dividend /
 * wallet / requisites endpoints were removed in S2, so this module only reads
 * rows that already exist.
 *
 * Remaining callers: the edit cascade (`lockCompanyAccount`,
 * `COMPANY_ACCOUNT_FUNDING_SOURCE`), the on-chain claim paths
 * (`COMPANY_ACCOUNT_FUNDING_SOURCE`) and the former-partner migration runner
 * (`lockCompanyAccount`, `computeCompanyAccountBalanceFromLedger`).
 *
 * Implemented as a plain free function taking the Drizzle `db` instance (not a
 * NestJS service) so it carries no DI dependency.
 *
 * Ledger formula (all terms PAID, all USDT — company account is USDT-only, so
 * NO currency conversion is applied):
 *
 *   Balance = + Σ(COMPANY_DEPOSIT        PAID, currency='USDT')
 *             + Σ(PAYOUT                 PAID, fundingSource='COMPANY_ACCOUNT', currency='USDT')
 *             + Σ(ADMIN_INCOME           PAID, fundingSource='COMPANY_ACCOUNT', currency='USDT')
 *             − Σ(DIVIDEND_TO_ADMIN      PAID, currency='USDT')
 *             − Σ(SALARY                 PAID, fundingSource='COMPANY_ACCOUNT', currency='USDT')
 *             − Σ(EXPENSE                PAID, fundingSource='COMPANY_ACCOUNT', currency='USDT')
 *             − Σ(SENIOR_INCOME          PAID, fundingSource='COMPANY_ACCOUNT', currency='USDT')
 *             − Σ(PAYOUT_DROP            PAID, fundingSource='COMPANY_ACCOUNT', currency='USDT')
 *
 * AC5 (BIZ-23 defence-in-depth): every term is additionally filtered by
 * currency='USDT', so a mis-categorised row cannot silently distort the
 * balance.
 *
 * The SENIOR_INCOME − term (task-drop-payout-company-account): when a DROP
 * settled to the company the FULL payable was credited (+PAYOUT
 * COMPANY_ACCOUNT), and a company-funded SENIOR_INCOME that later closed the
 * senior's share debits it, else the senior share would be double-counted.
 * Legacy DROP-debt settlements + ordinary senior income leave the marker NULL
 * and are correctly ignored here.
 *
 * `computeCompanyAccountBalanceFromLedger` throws on a detected off-currency
 * company row (`CompanyAccountOffCurrencyError`, see C-3 below): a caller
 * that moves money against this balance must not trust a number it knows
 * might be wrong.
 */
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
// security-review PR #456 round 2: reads the `nonDeletedTransactions` VIEW,
// not the raw `transactions` table — see schema.ts's doc on the view for why
// (eliminate the "forgot the deletedAt filter" class, don't rely on a scanner
// to detect it). This module never needs to see a deleted row (a company
// balance has no "ADMIN sees it anyway" concept), so the view covers 100% of
// its reads.
import { nonDeletedTransactions } from '../database/schema'

/**
 * Either the base pool handle (`DatabaseService['db']`) or a transaction handle
 * (`DrizzleTx`) opened by `db.transaction(...)`. The balance is read through the
 * SAME query surface from both; the gate paths pass the `DrizzleTx` so the read
 * runs INSIDE the advisory-locked transaction and sees the consistent view.
 */
type Db = DatabaseService['db'] | DrizzleTx

/** Funding-source marker for company-account-routed money movements. */
const COMPANY_ACCOUNT = 'COMPANY_ACCOUNT'

/**
 * Public alias of the funding-source marker so the read paths (edit cascade,
 * on-chain claims) match the SAME value the ledger formula reads — one
 * constant, no drift.
 */
export const COMPANY_ACCOUNT_FUNDING_SOURCE = COMPANY_ACCOUNT

/**
 * MED-1 (TOCTOU) — single advisory-lock key that serializes every
 * balance-mutating debit on the company USDT account.
 *
 * The company balance is a GLOBAL ledger aggregate (SUM over many rows), not a
 * single stored column, so a `SELECT … FOR UPDATE` on one row cannot serialize
 * the "read balance → check ≥ amount → write debit" sequence. Instead every
 * debit path wraps that sequence in a DB transaction and acquires this SAME
 * transaction-scoped advisory lock first (`pg_advisory_xact_lock`). Two
 * concurrent debits therefore run STRICTLY one-after-the-other: the second
 * blocks on the lock, then re-reads the already-reduced balance and correctly
 * fails the gate — the account can never be driven negative.
 *
 * MUST be the ONE key shared by createExpense / createSalary / paySalary (and
 * any future company-account debit). Value is an arbitrary fixed bigint
 * namespaced to this lock; never reuse it for unrelated advisory locks.
 */
export const COMPANY_ACCOUNT_LOCK_KEY = 8841001n

/**
 * Acquire the company-account advisory lock for the CURRENT transaction. Held
 * until the transaction commits/rolls back, then auto-released. Call this as the
 * FIRST statement inside the `db.transaction(...)` block that gates+writes a
 * company-account debit, BEFORE re-reading the balance.
 */
export async function lockCompanyAccount(dbtx: DrizzleTx): Promise<void> {
  await dbtx.execute(sql`SELECT pg_advisory_xact_lock(${COMPANY_ACCOUNT_LOCK_KEY})`)
}

/**
 * SUM(amount) over `where`, parsed to a finite number (0 on NULL / NaN).
 *
 * security-review PR #456 round 2: sources from `nonDeletedTransactions` (a
 * VIEW pre-filtered to `deleted_at IS NULL`) instead of ANDing the condition
 * in by hand — a soft-deleted row cannot appear in this SUM no matter what
 * `where` a future caller passes, because there is no code path that could
 * omit the filter (it is not a condition here, it is the FROM target).
 */
async function sumAmount(db: Db, where: ReturnType<typeof and>): Promise<number> {
  const rows = await db
    .select({ total: sql<string>`COALESCE(SUM(${nonDeletedTransactions.amount}), 0)` })
    .from(nonDeletedTransactions)
    .where(where)
  const total = parseFloat(rows[0]?.total ?? '0')
  return Number.isFinite(total) ? total : 0
}

/**
 * SUM(settled_amount) over `where`, parsed the same way `sumAmount` above
 * parses SUM(amount).
 *
 * task-cascade-apply (task 3), addendum §1.3 — DELIBERATELY not a parameter
 * on `sumAmount`: the two sum genuinely different columns for genuinely
 * different reasons, and a `column` parameter would make every one of the
 * eight existing call sites read as if the choice were open there too. The
 * 9th term must sum the MONOTONIC accumulator (`settled_amount` = what
 * physically left the account), never `amount` (which the cascade has just
 * rewritten to the NEW share) — summing `amount` here would return a debit
 * that never happened.
 *
 * Same `nonDeletedTransactions` VIEW as `sumAmount`, for the same reason (a
 * soft-deleted row cannot appear no matter what `where` is passed).
 */
async function sumSettledAmount(db: Db, where: ReturnType<typeof and>): Promise<number> {
  const rows = await db
    .select({ total: sql<string>`COALESCE(SUM(${nonDeletedTransactions.settledAmount}), 0)` })
    .from(nonDeletedTransactions)
    .where(where)
  // Stryker disable next-line StringLiteral: equivalent mutant — this fallback
  // ('0' vs '') is consumed ONLY by `parseFloat` on this line and the
  // `Number.isFinite` guard on the next. parseFloat('0') === 0 is finite and
  // returns 0; parseFloat('') === NaN is not finite and ALSO returns 0. No
  // assertion on this literal's exact value can distinguish the two — the
  // observable behaviour ("an empty result set contributes zero") is pinned
  // instead, in company-account-balance.spec.ts.
  const total = parseFloat(rows[0]?.total ?? '0')
  return Number.isFinite(total) ? total : 0
}

/**
 * C-3 (mega-audit wave 2, AC7/AC8) — the two "company-shaped" types that carry
 * no `fundingSource` gate: a row of one of these types is company money by
 * TYPE ALONE (a company deposit, a dividend paid FROM the company).
 */
const COMPANY_TERM_TYPES_UNGATED = ['COMPANY_DEPOSIT', 'DIVIDEND_TO_ADMIN'] as const

/**
 * The remaining seven terms are company money only when ALSO stamped
 * `fundingSource='COMPANY_ACCOUNT'` — mirrors the ledger SUM below exactly
 * (same type list, same funding-source gate).
 */
const COMPANY_TERM_TYPES_FUNDING_GATED = [
  'PAYOUT',
  'ADMIN_INCOME',
  'SALARY',
  'EXPENSE',
  'SENIOR_INCOME',
  'PAYOUT_DROP',
  'MANAGER_PAYOUT',
] as const

/**
 * task-cascade-apply (task 3), addendum §1.3 — the two IOU types a settled
 * derivative is flipped BACK to when an admin edits the source income's
 * amount (`SENIOR_INCOME → SENIOR_PENDING_PAYOUT`,
 * `PAYOUT_DROP → DROP_PENDING_PAYOUT`).
 *
 * ONE constant, read by BOTH the 9th ledger term AND the off-currency guard
 * below (backlog 85: a second copy of a type list is a second description of
 * one rule, and the two drift). Do not inline either list.
 */
const COMPANY_TERM_TYPES_PENDING_SETTLED = ['SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT'] as const

/**
 * C-3 (mega-audit wave 2): every SUM term below already carries a
 * `currency='USDT'` guard (AC5/BIZ-23, defence-in-depth on the NUMBER). Its
 * blind spot: a company-shaped row (any of the twelve type/funding
 * combinations above) booked in a currency OTHER than USDT is simply
 * EXCLUDED from every SUM — the balance silently omits money the ledger says
 * belongs to the company, with no error and no log. There is no DB
 * constraint tying "this row is company money" to `currency='USDT'` (a
 * CHECK constraint achieving that is proposed in the PR description — NOT
 * applied here; prod DDL only lands through `deploy.yml`, by the owner's
 * decision).
 *
 * Until that constraint exists, `computeCompanyAccountBalanceFromLedger`
 * refuses to hand back a balance it knows might be silently wrong: it checks
 * for any such off-currency row and throws loudly instead. The former write
 * paths for these rows hardcoded 'USDT' (see the C-3 audit finding) and were
 * removed in S2, so in the CURRENT data this can never fire; it guards the
 * historical rows, not a live bug.
 *
 * SEC-1 (review round 2): a typed subclass, not a bare `Error` — so a caller
 * can distinguish "the off-currency guard tripped" (a KNOWN, count-only
 * condition) from any OTHER failure reading this ledger (a DB outage, a query
 * bug — which must NOT be silently swallowed anywhere).
 *
 * SEC-1 (review round 4) — STAY A 5xx, if this is ever turned into an
 * `HttpException`. Today, thrown as a plain `Error` from a caller of
 * `computeCompanyAccountBalanceFromLedger`, NestJS's default handling reports
 * it as 500 — and `TelemetryExceptionFilter.recordIfEligible`
 * (telemetry-exception.filter.ts) computes `status = exception instanceof
 * HttpException ? exception.getStatus() : 500` and does `if (status < 500)
 * return` BEFORE recording. That 500 is currently the ONLY signal that
 * reaches the owner at all, so a rejection is the sole trip-wire until
 * someone reads server logs.
 * Wrapping this in `HttpException(..., 4xx)` for a nicer operator-facing
 * message (as suggested in review) would make `recordIfEligible` skip it —
 * trading the only signal that currently reaches the owner for a prettier
 * message in a browser nobody but that same operator is looking at. If this
 * ever becomes an `HttpException`, keep the status >= 500.
 */
export class CompanyAccountOffCurrencyError extends Error {
  constructor(readonly count: number) {
    super(
      // task-cascade-apply (task 3, AC9): the message used to assert every
      // offending row was `PAID`. Since the guard also looks at reverted IOUs
      // (`PENDING_PAYMENT`, whose off-currency label sits in
      // `settled_currency`), that sentence would now be false for part of the
      // count — and a diagnostic message that misdescribes what it found
      // sends the operator looking in the wrong place.
      `computeCompanyAccountBalanceFromLedger: found ${count} company-account ` +
        `row(s) whose currency label is not USDT. The company account is ` +
        `USDT-only — these rows would silently drop out of the balance instead of ` +
        `being counted or rejected. Fix the offending row(s) (wrong currency label ` +
        `on 'currency' for a settled row, or on 'settled_currency' for one returned ` +
        `to PENDING_PAYMENT) before trusting this balance.`,
    )
    this.name = 'CompanyAccountOffCurrencyError'
  }
}

async function assertNoOffCurrencyCompanyRows(db: Db): Promise<void> {
  const rows = await db
    .select({ total: sql<string>`COUNT(*)` })
    .from(nonDeletedTransactions)
    .where(
      or(
        // The original guard: a SETTLED company-shaped row whose `currency`
        // is not USDT. Unchanged.
        and(
          eq(nonDeletedTransactions.status, 'PAID'),
          ne(nonDeletedTransactions.currency, 'USDT'),
          or(
            inArray(nonDeletedTransactions.type, COMPANY_TERM_TYPES_UNGATED),
            and(
              inArray(nonDeletedTransactions.type, COMPANY_TERM_TYPES_FUNDING_GATED),
              eq(nonDeletedTransactions.fundingSource, COMPANY_ACCOUNT),
            ),
          ),
        ),
        // task-cascade-apply (task 3, AC9 / addendum §1.8) — the NEW class of
        // company-shaped rows the 9th term introduces, in the SAME query (no
        // extra round-trip).
        //
        // The 9th term filters on `settled_currency='USDT'`, so a reverted
        // IOU carrying a foreign label would drop out of the balance exactly
        // as silently as the rows the original branch above exists to catch —
        // the same defect, on a surface that did not exist when the guard was
        // written.
        //
        // `settled_currency IS NULL` is inside the condition on purpose:
        // "there is no label" is NOT "the label matches". Same refusal-to-
        // assume that removed `settledCurrency !== null` from the resolver in
        // round 2 of PR #603.
        //
        // `settled_amount IS NOT NULL AND <> 0` narrows to rows that actually
        // went through a settle: a freshly booked IOU (`PENDING_PAYMENT`,
        // `fundingSource` NULL, no accumulator) is not company money and must
        // not trip a gate.
        //
        // The set is EMPTY under the current code: no write path sets
        // `fundingSource='COMPANY_ACCOUNT'` onto a `*_PENDING_PAYOUT` row.
        // A settle writes `ADMIN_PERSONAL` (pending-settlement-tx.util.ts);
        // the payout row writes `null` (payout-settlement-steps.util.ts).
        // A pre-S2 row can still carry it, and then this guard throws.
        // Verified by provenance (which write paths exist), not by querying
        // data — see AC9 of the task file.
        and(
          eq(nonDeletedTransactions.status, 'PENDING_PAYMENT'),
          inArray(nonDeletedTransactions.type, COMPANY_TERM_TYPES_PENDING_SETTLED),
          eq(nonDeletedTransactions.fundingSource, COMPANY_ACCOUNT),
          isNotNull(nonDeletedTransactions.settledAmount),
          ne(nonDeletedTransactions.settledAmount, '0'),
          or(
            isNull(nonDeletedTransactions.settledCurrency),
            ne(nonDeletedTransactions.settledCurrency, 'USDT'),
          ),
        ),
      ),
    )
  // Stryker disable next-line StringLiteral: equivalent mutant — this default
  // ('0' vs '') is consumed ONLY by the `count > 0` gate two lines below.
  // parseInt('0',10)=0 and parseInt('',10)=NaN both fail `>0`, so a missing
  // row row[0] produces the SAME observable outcome (no throw) either way;
  // no assertion on this fallback's exact string value can ever be written.
  const count = parseInt(rows[0]?.total ?? '0', 10)
  if (count > 0) {
    throw new CompanyAccountOffCurrencyError(count)
  }
}

/**
 * The 8-term ledger SUM, WITHOUT the off-currency guard. Never exported: every
 * external caller goes through `computeCompanyAccountBalanceFromLedger`
 * (guarded), so nobody reads an un-guarded balance.
 */
async function sumLedgerTerms(db: Db): Promise<number> {
  const [
    deposits,
    payouts,
    adminIncome,
    dividends,
    companySalaries,
    companyExpenses,
    companySeniorPayouts,
    companyDropPayouts,
    revertedSettled,
    companyManagerPayouts,
  ] = await Promise.all([
    // AC5 (BIZ-23): currency='USDT' guard on EVERY term — defence-in-depth.
    sumAmount(
      db,
      and(
        eq(nonDeletedTransactions.type, 'COMPANY_DEPOSIT'),
        eq(nonDeletedTransactions.status, 'PAID'),
        eq(nonDeletedTransactions.currency, 'USDT'),
      ),
    ),
    sumAmount(
      db,
      and(
        eq(nonDeletedTransactions.type, 'PAYOUT'),
        eq(nonDeletedTransactions.status, 'PAID'),
        eq(nonDeletedTransactions.fundingSource, COMPANY_ACCOUNT),
        eq(nonDeletedTransactions.currency, 'USDT'),
      ),
    ),
    sumAmount(
      db,
      and(
        eq(nonDeletedTransactions.type, 'ADMIN_INCOME'),
        eq(nonDeletedTransactions.status, 'PAID'),
        eq(nonDeletedTransactions.fundingSource, COMPANY_ACCOUNT),
        eq(nonDeletedTransactions.currency, 'USDT'),
      ),
    ),
    sumAmount(
      db,
      and(
        eq(nonDeletedTransactions.type, 'DIVIDEND_TO_ADMIN'),
        eq(nonDeletedTransactions.status, 'PAID'),
        eq(nonDeletedTransactions.currency, 'USDT'),
      ),
    ),
    sumAmount(
      db,
      and(
        eq(nonDeletedTransactions.type, 'SALARY'),
        eq(nonDeletedTransactions.status, 'PAID'),
        eq(nonDeletedTransactions.fundingSource, COMPANY_ACCOUNT),
        eq(nonDeletedTransactions.currency, 'USDT'),
      ),
    ),
    sumAmount(
      db,
      and(
        eq(nonDeletedTransactions.type, 'EXPENSE'),
        eq(nonDeletedTransactions.status, 'PAID'),
        eq(nonDeletedTransactions.fundingSource, COMPANY_ACCOUNT),
        eq(nonDeletedTransactions.currency, 'USDT'),
      ),
    ),
    // Pre-S2 senior IOU settlements with COMPANY_ACCOUNT funding debit the company account.
    // No settle writes that funding now.
    sumAmount(
      db,
      and(
        eq(nonDeletedTransactions.type, 'SENIOR_INCOME'),
        eq(nonDeletedTransactions.status, 'PAID'),
        eq(nonDeletedTransactions.fundingSource, COMPANY_ACCOUNT),
        eq(nonDeletedTransactions.currency, 'USDT'),
      ),
    ),
    // Pre-S2 DROP IOU settlements (DROP_PENDING_PAYOUT with COMPANY_ACCOUNT funding)
    // debit the company account, like the senior term above.
    // The settle flip now writes PAYOUT_DROP with fundingSource='ADMIN_PERSONAL'
    // (pending-settlement-tx.util.ts), so it is NOT matched here. Rows with
    // fundingSource=null never touched the pool. ADMIN_PERSONAL drop settlements
    // (senderId=admin) are caught by adminBalances.sent in getSummary, so no
    // ledger term is needed for them.
    sumAmount(
      db,
      and(
        eq(nonDeletedTransactions.type, 'PAYOUT_DROP'),
        eq(nonDeletedTransactions.status, 'PAID'),
        eq(nonDeletedTransactions.fundingSource, COMPANY_ACCOUNT),
        eq(nonDeletedTransactions.currency, 'USDT'),
      ),
    ),
    // task-cascade-apply (task 3), addendum §1.3 — the NINTH term.
    //
    // WHAT IT COMPENSATES. Terms 7/8 debit the account for a company-funded
    // IOU once it flips to PAID. A cascade revert (an admin correcting the
    // source income's amount) flips that row BACK to
    // `*_PENDING_PAYOUT` / `PENDING_PAYMENT`, so it silently leaves terms 7/8
    // — and the balance grows by money that has already physically left the
    // account. That is an error in the "+" direction, and the balance is the
    // input to `if (amount > balance) throw` in four money gates: the system
    // would allow spending what it does not have. No other check stands
    // behind it (ADR AC6 risk 4).
    //
    // WHY `settled_amount` AND NOT `amount`. After the revert `amount` already
    // holds the NEW share, while what left the account was the OLD one — and
    // the old figure survives ONLY in the monotonic accumulator. This also
    // makes the term stable across a series of edits: however many times the
    // income is corrected, `settled_amount` does not move, so the returned
    // debit stays exactly the one that was removed.
    //
    // WHY `settled_currency` AND NOT `currency`. `settled_currency` is the
    // label OF THE COLUMN BEING SUMMED. Filtering on `currency` would be
    // checking the label of a DIFFERENT number. Inside this set the two
    // always coincide (addendum §1.5: `fundingSource='COMPANY_ACCOUNT'`
    // implies the settle ran in USDT), but the one to check is the one that
    // belongs to the figure.
    //
    // WHY THERE IS NO `settled_amount > 0`. It would be redundant:
    // `settled_currency = 'USDT'` already excludes NULL (a SQL comparison
    // with NULL yields NULL), and a row with an honest zero contributes zero.
    // A redundant predicate protects nothing and leaves an unkillable mutant
    // (backlog 96, addendum §1.3).
    //
    // The set equals exactly "rows that lost their debit" — proved both ways
    // in addendum §1.4 (⊆ from what the revert changes, ⊇ from the fact that
    // `*_PENDING_PAYOUT` + `COMPANY_ACCOUNT` is reachable only through a pre-S2
    // flip followed by a revert; the current flip writes `ADMIN_PERSONAL`).
    sumSettledAmount(
      db,
      and(
        inArray(nonDeletedTransactions.type, COMPANY_TERM_TYPES_PENDING_SETTLED),
        eq(nonDeletedTransactions.status, 'PENDING_PAYMENT'),
        eq(nonDeletedTransactions.fundingSource, COMPANY_ACCOUNT),
        eq(nonDeletedTransactions.settledCurrency, 'USDT'),
      ),
    ),
    // Manager-role plan PR 7a (design §4.5) — the TENTH term: a manager's payout paid from the
    // company account debits it, like a company SALARY. A settlement expense paid from the
    // company wallet (EXPENSE, scope MANAGER_SETTLEMENT, COMPANY_ACCOUNT) is already the EXPENSE
    // term above. Paid personally by an ADMIN (fundingSource null) it never touches the pool.
    sumAmount(
      db,
      and(
        eq(nonDeletedTransactions.type, 'MANAGER_PAYOUT'),
        eq(nonDeletedTransactions.status, 'PAID'),
        eq(nonDeletedTransactions.fundingSource, COMPANY_ACCOUNT),
        eq(nonDeletedTransactions.currency, 'USDT'),
      ),
    ),
  ])

  return (
    deposits +
    payouts +
    adminIncome -
    dividends -
    companySalaries -
    companyExpenses -
    companySeniorPayouts -
    companyDropPayouts -
    revertedSettled -
    companyManagerPayouts
  )
}

/**
 * Compute the derived company-account USDT balance from the historical ledger
 * (C1). Throws `CompanyAccountOffCurrencyError` when the off-currency guard
 * trips.
 */
export async function computeCompanyAccountBalanceFromLedger(db: Db): Promise<number> {
  // C-3 (AC7/AC8): the 8-term SUM (`sumLedgerTerms`) runs FIRST, exactly as
  // before this function was split out — the guard is still a 9th query run
  // AFTER it, so the existing 8 SUMs (and their call order, pinned by
  // company-account-balance-currency.spec.ts) are completely untouched.
  const total = await sumLedgerTerms(db)
  await assertNoOffCurrencyCompanyRows(db)
  return total
}
