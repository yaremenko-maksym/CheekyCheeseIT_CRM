import { HttpStatus, Injectable } from '@nestjs/common'
import { and, asc, eq, gte, inArray, isNotNull, isNull, ne, notExists, sql } from 'drizzle-orm'
// QueryBuilder assembles SQL without a client — used by
// `salaryReceiverNotArchivedFilter` to build a correlated sub-select that some
// OTHER statement executes. See that method for why it must not go through `db`.
import { QueryBuilder } from 'drizzle-orm/pg-core'
import type {
  SessionUser,
  SalaryMonthGapReportDto,
  SalaryMonthGapReceiverDto,
  SalaryPartsQuery,
  SalaryPartsResponseDto,
  SalaryRecipientsResponse,
} from '@crm/shared'
import { MANAGER_SALARY_RECEIVER_ROLES, salaryRecipientsResponseSchema } from '@crm/shared'
import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import {
  projectFinanceSettings,
  projectMembers,
  projects,
  nonDeletedTransactions,
  salaryMonthInitializations,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { membershipCoversMonth, resolveJuniorSalaryAmount } from './junior-salary-attribution.util'
import { isManagerSalaryReceiver } from './manager-cash-write.policy'
import { managerReadScope } from './manager-money-scope.util'
import { createdAfterMonth, previousSalaryMonthKey } from './salary-month.util'
import { isAutomaticSalaryComponent } from './salary-origin'

/** Ask a population resolver about one person, inside the transaction that books their salary. */
type OneSalaryReceiver = { dbtx: DrizzleTx; receiverId: string }

/** One junior the monthly cron accrues a salary for. */
export type JuniorSalaryReceiver = {
  id: string
  email: string
  displayName: string
  monthlySalary: string
  projectId: string
  projectName: string
  /** PR 5c, AC 2: the active projects carry differing `juniorSalaryOverride`s. */
  salaryOverrideConflict: boolean
}

/**
 * Manager-role plan PR 5c, owner decision 2026-12-06 ("every junior MUST have a salary field"):
 * a junior the AC 2 rule resolves no amount for — no `monthlySalary` and no override shared by
 * every active project. Never accrued (no guessed amount): the cron logs a warning per junior and
 * the gap report lists them with reason `MISSING_MONTHLY_SALARY` (the ADMIN "missing salaries"
 * window on the finance page). Requiring the salary field is the root fix (backlog 506).
 */
export type JuniorWithoutSalary = Pick<
  JuniorSalaryReceiver,
  'id' | 'displayName' | 'projectId' | 'projectName'
>

/**
 * Salary logic that depends on the database ONLY (no shared TransactionsService
 * helpers): receiver resolution for the monthly cron, the archived-receiver
 * money-safety guard, and the month-gap report. Extracted from
 * `TransactionsService` (decomposition stage T-L6). It must never depend on
 * `TransactionsService` — `SalaryPaymentService.paySalary` and
 * `SalaryAccrualService.createMonthlySalaries` call INTO this provider.
 */
@Injectable()
export class SalaryService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Refuse to pay a salary whose receiver has been dismissed.
   *
   * task-finance-fix-wave1 (E-1). Used in THREE places inside `paySalary`: as
   * the up-front gate (so the operator gets this message, not a generic one),
   * and after each of the two write paths reports zero affected rows — where it
   * turns "nothing was written" into the actual reason.
   *
   * Deliberately keyed on the row's OWN `receiverId`: `receiverId` is nullable
   * on `transactions` (label-only counterparties exist for other types), a row
   * with no receiver has no archival to check, and a null id must never reach
   * the query.
   *
   * `db` is the executor to read through, and it is a REQUIRED parameter rather
   * than a default of `this.db.db` (round 3, LOW): one of the callers runs inside
   * `db.transaction()`, and reaching for `this.db.db` there would check out a
   * SECOND pooled connection while the first is still held by the transaction.
   * On a saturated pool that is not a failure, it is a wait for a connection
   * that only frees when the transaction it is nested in finishes — which is
   * waiting on itself. Making the parameter explicit means a caller has to name
   * its executor, so the nesting cannot reappear by omission.
   */
  async assertSalaryReceiverNotArchived(
    db: DatabaseService['db'] | DrizzleTx,
    receiverId: string | null,
  ): Promise<void> {
    if (!receiverId) return
    const receiver = await db.query.users.findFirst({ where: eq(users.id, receiverId) })
    if (receiver && receiver.archivedAt) {
      throw apiError('FINANCE_SALARY_PAYOUT_RECEIVER_ARCHIVED', HttpStatus.BAD_REQUEST)
    }
  }

  /**
   * The same refusal as `assertSalaryReceiverNotArchived`, expressed as a
   * predicate that lives INSIDE the write statement.
   *
   * security-review round 2 (MED-3): the up-front gate alone is a TOCTOU
   * window — the receiver is read before the transaction opens, and an archive
   * committing in between would let the salary go out to a dismissed employee.
   * That window is not microscopic: between the pre-read and the write sit the
   * receipt validation, the amount checks, opening the transaction and WAITING
   * on the company-account advisory lock (i.e. possibly behind another payment).
   * This file already answered the same argument once — PR #456 (MED-1) refused
   * to trust a pre-read for `deleted_at` and moved the condition into the write.
   * Same move here, and it fails CLOSED.
   *
   * WHAT THIS DOES AND DOES NOT GUARANTEE (round 3 — the earlier wording claimed
   * "no instant between check and write", which is half a step stronger than the
   * mechanics, and this PR is the wrong place to leave an absolute that is
   * subtly false). The correlated sub-query reads `users` under the statement's
   * own snapshot; Postgres's re-check-on-lock (EvalPlanQual) applies to the
   * LOCKED row — the `transactions` row — not to `users`. So an archive that
   * commits DURING this UPDATE is not seen by the sub-query. The window
   * therefore shrinks from "several awaits plus a lock wait" to "the duration of
   * one statement", which is the real gain; it does not become zero.
   *
   * Why no row lock on the receiver. `FOR KEY SHARE` — the obvious candidate —
   * does NOT help: measured on Postgres 15, a holder taking `FOR KEY SHARE` on
   * the users row does not block `UPDATE users SET archived_at = now()`, because
   * that UPDATE touches no key column and so takes FOR NO KEY UPDATE, which
   * `FOR KEY SHARE` does not conflict with. `FOR SHARE` and `FOR UPDATE` do
   * block it (also measured). We deliberately take neither:
   *   - it would only cover this path. The ADMIN_PERSONAL flip below runs in NO
   *     transaction by design (nothing to serialise — the company balance is not
   *     touched), and its write already IS a single statement; adding a lock
   *     there means wrapping it in a transaction and changing that contract.
   *   - `FOR SHARE` on a `users` row makes paying a salary serialise against
   *     every ordinary write to that person's row — a display-name edit, an
   *     avatar, a salary-figure change — for as long as this transaction holds,
   *     advisory-lock wait included.
   *   - the residual exposure is qualitatively unlike the bug being fixed:
   *     settling an accrual that already existed before the dismissal (a row an
   *     ADMIN can soft-delete), versus the original defect, which minted a FRESH
   *     accrual every month and left it silently payable forever.
   * The durable fix belongs at the other end — voiding PENDING salaries when a
   * user is archived, in `UsersService.archive`. That is a different zone and a
   * separate task (backlog 88 follow-up), deliberately not smuggled in here.
   *
   * `NOT EXISTS (SELECT id FROM users WHERE users.id = transactions.receiver_id
   * AND users.archived_at IS NOT NULL)` — note this is TRUE when the receiver
   * row is missing entirely, which matches the up-front gate (an absent user is
   * not an archived one) instead of silently blocking the payment.
   *
   * Built with Drizzle's client-less `QueryBuilder`, NOT `this.db.db.select`:
   * this method only assembles SQL (the enclosing UPDATE is what executes it),
   * so it has no business needing a connection. The first version did go through
   * `this.db.db`, and the cost showed up immediately — every existing unit spec
   * that reaches `paySalary` suddenly had to stub `select` or die with
   * `this.db.db.select is not a function` (transactions.finance-audit.spec.ts
   * did, caught by the pre-push suite). A predicate builder that radiates stub
   * requirements into unrelated specs is the wrong shape.
   */
  salaryReceiverNotArchivedFilter() {
    return notExists(
      new QueryBuilder()
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, transactions.receiverId), isNotNull(users.archivedAt))),
    )
  }

  // task-salary-month-gap-and-status (E-5): the two resolvers below are the
  // ONLY definition of "who does the monthly cron accrue a SALARY to, and how
  // much". Extracted (2026-08) out of `createMonthlySalaries` itself so the
  // gap report / backfill (`resolveSalaryMonthGap`, further down) share the
  // EXACT SAME query — not a hand-duplicated read that could silently drift
  // from what the cron actually does. Read-only; the insert + idempotency
  // (unique index + ON CONFLICT DO NOTHING) stays in `createMonthlySalaries`,
  // the only writer.

  /**
   * HR eligible for this month's salary — unconditional on
   * `monthlySalary` being set, same as the cron always was.
   *
   * task-finance-fix-wave1 (E-1): the `archivedAt` term is NOT decoration —
   * without it a DISMISSED employee kept being paid. `UsersService.archive`
   * does exactly one thing for this role beyond stamping `archivedAt`:
   * it sets `leftAt` on their `team_members` rows. It does NOT zero
   * `monthlySalary` and does NOT change the role — so a role-only SELECT went
   * on matching them forever, the `if (!emp.monthlySalary) continue` guard
   * below waved them through, and the partial unique index only dedupes
   * WITHIN one month, so every following month produced a fresh PENDING
   * salary. Those rows are not hidden anywhere in the UI either: paying one
   * was an ordinary ADMIN click on the finance page.
   *
   * The filter belongs in the QUERY, not in the loop below: the loop's only
   * guard is about a MISSING salary figure, and a reader adding the next
   * condition there would have no reason to suspect archival is handled
   * elsewhere. (The JUNIOR resolver needs no equivalent QUERY term — it
   * selects through `projectMembers` with `isNull(projectMembers.leftAt)`,
   * and archiving a junior sets that `leftAt`. See that resolver's comment.)
   *
   * A person whose account was created after `month` ended did not work in it, so neither
   * resolver returns them (`createdAfterMonth`). An ADMIN can still record that salary by hand.
   *
   * `one` asks the same question about a single person on the caller's transaction (backlog 505).
   */
  async resolveHrAccountantSalaryReceivers(
    month: string,
    one?: OneSalaryReceiver,
  ): Promise<
    Array<{
      id: string
      email: string
      displayName: string
      role: 'HR'
      monthlySalary: string
    }>
  > {
    return (await this.hrSalaryPopulation(month, one)).receivers
  }

  /**
   * The HR population behind the resolver above, split like the junior one: `receivers` are the
   * people the cron accrues, `withoutSalary` the ones with no `monthlySalary`, whom it must not
   * accrue and only the ADMIN's gap report lists.
   */
  private async hrSalaryPopulation(month: string, one?: OneSalaryReceiver) {
    const employees = await (one?.dbtx ?? this.db.db).query.users.findMany({
      where: and(
        eq(users.role, 'HR'),
        isNull(users.archivedAt),
        one && eq(users.id, one.receiverId),
      ),
    })

    const receivers: Array<{
      id: string
      email: string
      displayName: string
      role: 'HR'
      monthlySalary: string
    }> = []
    const withoutSalary: Array<{ id: string; displayName: string }> = []
    for (const emp of employees) {
      if (createdAfterMonth(emp, month)) continue
      if (!emp.monthlySalary) {
        withoutSalary.push({ id: emp.id, displayName: emp.displayName })
        continue
      }
      receivers.push({
        id: emp.id,
        email: emp.email,
        displayName: emp.displayName,
        role: 'HR',
        monthlySalary: emp.monthlySalary,
      })
    }
    return { receivers, withoutSalary }
  }

  /**
   * The cron's junior population, split: `receivers` the cron accrues, `withoutSalary` the ones
   * it must not (no resolvable amount) and the gap report must still list. One read, so the two
   * lists can never disagree about who is an active junior. JUNIORs on an active membership of an
   * ACTIVE project; the amount follows the AC 2 rule (`resolveJuniorSalaryAmount`).
   *
   * task-salary-company-account: the LOCKED-until-validated-income mechanic is
   * GONE — juniors always get a PENDING salary regardless of whether the
   * project's senior/drop income has been validated yet. (The
   * unlockJuniorSalaryForProject method + its callers were removed.)
   *
   * task-finance-fix-wave1 (E-1), round-2 correction (MED-1). The first
   * version of this fix left the JUNIOR branch alone, reasoning that
   * archiving a junior sets `leftAt` on their memberships and
   * `isNull(projectMembers.leftAt)` below therefore excludes them. A reviewer
   * showed that holds only AT THE MOMENT of archiving: `ProjectsService`
   * re-opens a membership (`leftAt = null`) when someone is added to a
   * project, without consulting `archivedAt` — so an archived junior can be
   * re-attached and start collecting monthly salaries again. `leftAt` tracks
   * PROJECT membership; `archivedAt` tracks EMPLOYMENT. They are not
   * interchangeable, and the salary decision belongs to the second one.
   *
   * The archival term sits in the LOOP here, not in the query as it does for
   * HR, for a mechanical reason: this query selects
   * `project_members` and reaches the person through a `with: { user }`
   * relation, and Drizzle's relational API cannot filter parent rows by a
   * related table's column. The loop below is already where every USER-level
   * condition is applied (`user.role !== 'JUNIOR'`), so the check is next to
   * its siblings rather than in a place a reader would not look.
   *
   * Not fixed here (deliberately, different zone + PR #541, since merged): the
   * re-attach itself in `ProjectsService.addMember`. Tracked separately.
   *
   * security-review round 3 (SR-H-1, task-project-draft-status): same shape
   * of gap, one door over. `ProjectsService.addMember` does not gate on
   * `project.status` either — a JUNIOR can be seated on a DRAFT (or
   * REJECTED) project, and until this check existed this resolver minted
   * them a fresh PENDING salary every month regardless, bypassing
   * `assertProjectActive` entirely (that guard only sits on the 4
   * income-CREATION entry points in `admin-income.service.ts` and
   * `senior-drop-income.service.ts` — the salary cron is a 5th
   * door with no fetch+check call site to fuse it into). Per the SAME
   * precedent as the archival check three paragraphs up: the fix belongs in
   * THIS resolver's loop, not in `addMember` — Drizzle's relational API
   * cannot filter `project_members` parent rows by the related `project`'s
   * `status` column either, so the check joins its sibling `user.archivedAt`
   * check below rather than living in the query. `project.status` is read
   * off the SAME already-fetched `with: { project }` relation this resolver
   * already loads — no extra query.
   *
   * `one`: see `resolveHrAccountantSalaryReceivers`.
   *
   * @param workedOnly CR-M-1: the ADMIN gap list and backfill can reach any past month: keeps only a
   *   junior with a membership that covers `month`, one that has ended since included. The monthly
   *   cron and its failure check leave it off: they take everybody active on the run day whose
   *   account is not younger than `month`.
   */
  async resolveJuniorSalaryPopulation(
    month: string,
    one?: OneSalaryReceiver,
    workedOnly = false,
  ): Promise<{
    receivers: JuniorSalaryReceiver[]
    withoutSalary: JuniorWithoutSalary[]
  }> {
    const activeMembers = await (one?.dbtx ?? this.db.db).query.projectMembers.findMany({
      where: and(isNull(projectMembers.leftAt), one && eq(projectMembers.userId, one.receiverId)),
      with: {
        user: true,
        project: { with: { financeSettings: true } },
      },
    })

    type ActiveProject = typeof projects.$inferSelect & {
      financeSettings: typeof projectFinanceSettings.$inferSelect | null
    }
    // security-review MED-2: one entry per junior, never one per membership — the E-5 gap
    // report SUMS `expectedAmount` across the entries it is handed, so a junior on 2 projects
    // listed twice inflated the reported total by a full salary (measured on real data: +21%).
    // Manager-role plan PR 5c, AC 2: the amount now reads EVERY active project of the junior
    // (`resolveJuniorSalaryAmount`), so memberships are grouped per junior first; `projectId` /
    // `projectName` stay the first membership's, in iteration order, as before.
    const byJunior = new Map<
      string,
      { user: typeof users.$inferSelect; projects: ActiveProject[] }
    >()
    for (const member of activeMembers) {
      const user = (member as typeof member & { user: typeof users.$inferSelect | null }).user
      const project = (member as typeof member & { project: ActiveProject | null }).project

      // `user.archivedAt` — see the method comment: a dismissed junior whose
      // membership was re-opened must not be accrued a new salary.
      if (!user || user.role !== 'JUNIOR' || user.archivedAt || !project) continue
      if (createdAfterMonth(user, month)) continue
      // SR-H-1 — see the method comment: a DRAFT (never agreed) or REJECTED
      // (explicitly declined) project must not mint money, same Д2 rule
      // `assertProjectActive` enforces on the 4 income-creation entry
      // points (`admin-income.service.ts`, `senior-drop-income.service.ts`).
      // `project.status` comes off the relation already loaded above — no
      // extra fetch.
      if (project.status !== 'ACTIVE') continue
      const entry = byJunior.get(user.id) ?? { user, projects: [] }
      entry.projects.push(project)
      byJunior.set(user.id, entry)
    }

    const worked = new Set<string>()
    if (workedOnly) {
      const memberships = await (one?.dbtx ?? this.db.db).query.projectMembers.findMany({
        where: inArray(projectMembers.userId, [...byJunior.keys()]),
        columns: { userId: true, joinedAt: true, leftAt: true },
      })
      for (const m of memberships) if (membershipCoversMonth(m, month)) worked.add(m.userId)
    }

    const receivers: JuniorSalaryReceiver[] = []
    const withoutSalary: JuniorWithoutSalary[] = []
    for (const { user, projects: active } of byJunior.values()) {
      if (workedOnly && !worked.has(user.id)) continue
      const { amount, conflict } = resolveJuniorSalaryAmount(
        user.monthlySalary,
        active.map((p) => p.financeSettings?.juniorSalaryOverride ?? null),
      )
      const [first] = active
      const project = { projectId: first!.id, projectName: first!.name }
      // Owner decision 2026-12-06: no amount -> no row, but listed by the gap report. Before
      // PR 5c the cron took the first active membership with a value (`override ?? monthlySalary`)
      // and paid that project's override; a junior with neither was skipped silently.
      if (!amount) {
        withoutSalary.push({ id: user.id, displayName: user.displayName, ...project })
        continue
      }
      receivers.push({
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        monthlySalary: String(amount),
        ...project,
        salaryOverrideConflict: conflict,
      })
    }
    return { receivers, withoutSalary }
  }

  /**
   * task-salary-month-gap-and-status (E-5) — «who was the cron supposed to
   * accrue this month, and didn't». Pure read: resolves the two populations
   * `createMonthlySalaries` reads (see the resolvers above), then subtracts
   * whoever already has an automatic/legacy salary component or a durable
   * initialization marker for `month`. It also lists the juniors and HR the cron
   * never accrues (`MISSING_MONTHLY_SALARY`, PR 5c owner decision), so for them
   * `missing` stays non-empty after a backfill until a salary is set.
   * No RBAC here — both public callers below gate first, this is shared,
   * unauthenticated-by-itself plumbing.
   *
   * CR-M-1: lists only people who worked in `month`, the same population an ADMIN backfill
   * accrues. `everyone` is for the cron's own failure check: whoever the cron accrues
   * (`resolveFailedSalaryReceiverIds` drops the entries with a reason).
   */
  async resolveSalaryMonthGap(month: string, everyone = false): Promise<SalaryMonthGapReportDto> {
    const [hr, juniors] = await Promise.all([
      this.hrSalaryPopulation(month),
      this.resolveJuniorSalaryPopulation(month, undefined, !everyone),
    ])

    const expected: SalaryMonthGapReceiverDto[] = [
      ...hr.receivers.map((r) => ({
        userId: r.id,
        displayName: r.displayName,
        role: r.role,
        expectedAmount: Number(r.monthlySalary),
        projectId: null,
        projectName: null,
        reason: null,
      })),
      ...hr.withoutSalary.map((r) => ({
        userId: r.id,
        displayName: r.displayName,
        role: 'HR' as const,
        expectedAmount: null,
        projectId: null,
        projectName: null,
        reason: 'MISSING_MONTHLY_SALARY' as const,
      })),
      ...juniors.receivers.map((r) => ({
        userId: r.id,
        displayName: r.displayName,
        role: 'JUNIOR' as const,
        expectedAmount: Number(r.monthlySalary),
        projectId: r.projectId,
        projectName: r.projectName,
        reason: null,
      })),
      // Owner decision 2026-12-06: listed with no amount, never a guessed one.
      ...juniors.withoutSalary.map((r) => ({
        userId: r.id,
        displayName: r.displayName,
        role: 'JUNIOR' as const,
        expectedAmount: null,
        projectId: r.projectId,
        projectName: r.projectName,
        reason: 'MISSING_MONTHLY_SALARY' as const,
      })),
    ]

    if (expected.length === 0) return { month, missing: [] }

    // Two independent kinds of evidence that a month is accounted for, and the
    // split matters since owner decision D-3 (SR-795-M-1):
    //   - a MARKER. Authoritative, and a manual part now claims one too — which
    //     is how a month recorded by hand stops being advertised here (before
    //     D-3 a manual part was deliberately NOT evidence, and the gap report
    //     kept offering a month that already had a salary in it);
    //   - an automatic ROW (legacy NULL or CRON). Still accepted on its own, so
    //     the first post-upgrade gap check does not advertise an already-accrued
    //     salary on a database whose markers were not backfilled yet.
    // Raw transactions are deliberate: a soft-deleted automatic component must
    // not be resurrected by backfill.
    const receiverIds = expected.map((r) => r.userId)
    const [markers, automaticRows] = await Promise.all([
      this.db.db
        .select({ receiverId: salaryMonthInitializations.receiverId })
        .from(salaryMonthInitializations)
        .where(
          and(
            eq(salaryMonthInitializations.salaryMonth, month),
            inArray(salaryMonthInitializations.receiverId, receiverIds),
          ),
        ),
      this.db.db
        .select({ receiverId: transactions.receiverId })
        .from(transactions)
        .where(
          and(
            eq(transactions.type, 'SALARY'),
            eq(transactions.salaryMonth, month),
            inArray(transactions.receiverId, receiverIds),
            // CR-795-M-7: one shared fragment — see salary-origin.ts.
            isAutomaticSalaryComponent(),
          ),
        ),
    ])
    const existingReceiverIds = new Set([
      ...markers.map((r) => r.receiverId),
      ...automaticRows.map((r) => r.receiverId),
    ])

    return {
      month,
      missing: expected.filter((r) => !existingReceiverIds.has(r.userId)),
    }
  }

  /**
   * Receivers whose automatic salary for `month`, created since `since`, an ADMIN moved to another
   * month. The move frees the month's marker (`migrateSalaryMonthMarker`), so the edit's journal
   * row is the only trace that the month was already accrued. A MANUAL part is not counted: the
   * cron never created a salary for that person.
   */
  async movedSalaryReceiverIds(
    db: DatabaseService['db'] | DrizzleTx,
    month: string,
    since: Date,
  ): Promise<Set<string | null>> {
    const rows = await db
      .select({ receiverId: transactions.receiverId })
      .from(transactions)
      .innerJoin(transactionAuditLog, eq(transactionAuditLog.targetId, transactions.id))
      .where(
        and(
          eq(transactions.type, 'SALARY'),
          ne(transactions.salaryOrigin, 'MANUAL'),
          gte(transactions.createdAt, since),
          sql`${transactionAuditLog.metadata} #>> '{salaryMonth,before}' = ${month}`,
        ),
      )
    return new Set(rows.map((r) => r.receiverId))
  }

  /**
   * Who the salary cron owed a salary for `month` and did not create one. Two kinds of
   * `resolveSalaryMonthGap` entries are not failures of the cron: a junior or HR without an
   * amount (`MISSING_MONTHLY_SALARY`) and a salary an ADMIN moved to another month.
   */
  async resolveFailedSalaryReceiverIds(month: string, since: Date): Promise<string[]> {
    const { missing } = await this.resolveSalaryMonthGap(month, true)
    const moved = await this.movedSalaryReceiverIds(this.db.db, month, since)
    return missing.filter((r) => r.reason === null && !moved.has(r.userId)).map((r) => r.userId)
  }

  /**
   * GET /api/finance/salary-recipients — every active JUNIOR and HR, the people a MANAGER may
   * record a salary for (owner 2026-12-20). ADMIN and MANAGER; id, name and role only, so the
   * salary form needs no wider `/users` scope.
   */
  async listSalaryRecipients(currentUser: SessionUser): Promise<SalaryRecipientsResponse> {
    if (currentUser.role !== 'ADMIN' && currentUser.role !== 'MANAGER') {
      throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
    }
    const rows = await this.db.db
      .select({ id: users.id, displayName: users.displayName, role: users.role })
      .from(users)
      .where(and(inArray(users.role, [...MANAGER_SALARY_RECEIVER_ROLES]), isNull(users.archivedAt)))
      .orderBy(asc(users.displayName), asc(users.id))
    return salaryRecipientsResponseSchema.parse(rows)
  }

  /**
   * GET /api/finance/salary-parts — ADMIN and MANAGER (the pair that may
   * create a salary). SR-795-M-1 / owner decision D-3, second half: the create
   * dialog shows what is already on the ledger for this receiver and month
   * BEFORE the operator submits.
   *
   * It is the answer to the thing the measured defect relied on: nothing in the
   * UI or the API ever mentioned that another part for the same person and month
   * existed, so an operator who hit the 409 and reopened the dialog — which
   * mints a fresh idempotency key — produced a second and a third row without
   * ever being shown the first.
   *
   * Reads the non-deleted view: a deleted part is not an obligation and must not
   * be presented as one. Ordered oldest-first, the same order the legacy
   * single-part projection uses (SR-795-L-3), so the list reads as a history.
   */
  async getSalaryParts(
    currentUser: SessionUser,
    query: SalaryPartsQuery,
  ): Promise<SalaryPartsResponseDto> {
    if (currentUser.role !== 'ADMIN' && currentUser.role !== 'MANAGER') {
      throw apiError('FINANCE_SALARY_MONTH_GAP_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
    // Owner 2026-12-20: for a receiver and month he may record a salary for, a MANAGER sees every
    // part, whoever paid it, so the duplicate-part warning is never blind (no double pay). For any
    // other receiver (QA-MED-1, SR-M-4, PR 7b) he sees only the parts his transactions list shows:
    // the one read predicate (`managerReadScope`, archived projects included), not a copy that could
    // drift. `formerPartner: false` on purpose: a pre-cutoff row is read-only history, never a part
    // he pays.
    const managerScope =
      currentUser.role === 'MANAGER' &&
      !(await isManagerSalaryReceiver(this.db.db, currentUser.id, query.receiverId, query.month))
        ? [
            inArray(
              nonDeletedTransactions.id,
              new QueryBuilder()
                .select({ id: transactions.id })
                .from(transactions)
                .where(managerReadScope(currentUser.id, false)),
            ),
          ]
        : []

    const rows = await this.db.db
      .select({
        id: nonDeletedTransactions.id,
        amount: nonDeletedTransactions.amount,
        currency: nonDeletedTransactions.currency,
        status: nonDeletedTransactions.status,
        salaryOrigin: nonDeletedTransactions.salaryOrigin,
        txDate: nonDeletedTransactions.txDate,
        notes: nonDeletedTransactions.notes,
      })
      .from(nonDeletedTransactions)
      .where(
        and(
          eq(nonDeletedTransactions.type, 'SALARY'),
          eq(nonDeletedTransactions.receiverId, query.receiverId),
          eq(nonDeletedTransactions.salaryMonth, query.month),
          ...managerScope,
        ),
      )
      .orderBy(asc(nonDeletedTransactions.createdAt), asc(nonDeletedTransactions.id))

    return {
      receiverId: query.receiverId,
      month: query.month,
      parts: rows
        // A SALARY row can also be CANCELLED/REJECTED; only the three states the
        // DTO names are obligations an operator should weigh against a new part.
        .filter(
          (row) => row.status === 'PENDING' || row.status === 'PAID' || row.status === 'LOCKED',
        )
        .map((row) => ({
          id: row.id,
          amount: Number(row.amount),
          currency: row.currency,
          status: row.status as 'PENDING' | 'PAID' | 'LOCKED',
          salaryOrigin: row.salaryOrigin ?? null,
          // Same wire shape `mapTx` gives `txDate` everywhere else: an ISO
          // string, never a Date instance.
          txDate: row.txDate.toISOString(),
          // SR-M-6 (fix round 4): free text, blanked for a MANAGER as his list and detail blank it.
          notes: currentUser.role === 'MANAGER' ? null : (row.notes ?? null),
        })),
    }
  }

  /** GET /api/finance/salary-month-gap — ADMIN only. */
  async getSalaryMonthGapReport(
    currentUser: SessionUser,
    month?: string,
  ): Promise<SalaryMonthGapReportDto> {
    if (currentUser.role !== 'ADMIN') {
      throw apiError('FINANCE_SALARY_MONTH_GAP_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
    // security-review HIGH-2: default to the PREVIOUS calendar month — the
    // one `createMonthlySalaries` last targeted — NOT the current month
    // (which the cron never touches; see salary-month.util.ts). Shares the
    // EXACT resolver `SalaryCronService` uses so the two can never drift.
    const targetMonth = month ?? previousSalaryMonthKey()
    return this.resolveSalaryMonthGap(targetMonth)
  }
}
