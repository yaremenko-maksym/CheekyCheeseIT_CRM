import { HttpStatus, Injectable } from '@nestjs/common'
import { and, eq, ne, sql } from 'drizzle-orm'
import type {
  ContractTargetRole,
  ContractVariableInfo,
  ContractVariableSource,
  ContractVariablesResponse,
  CustomVariable,
  Locale,
  RevertContractBody,
  SessionUser,
} from '@crm/shared'
import {
  COMPANY_DETAIL_KEYS,
  CONTRACT_VARIABLE_DESCRIPTIONS,
  DEFAULT_LOCALE,
  NOTIFICATION_TITLES,
  createI18n,
} from '@crm/shared'
import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import { isUniqueViolation, withDeadlockRetry } from '../database/pg-errors'
import { NotificationsService } from '../notifications/notifications.service'
import { contractTemplates, employeeContracts, tosAcceptances } from '../database/schema'
import type { EmployeeContract } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { ContractTemplatesService } from './contract-templates.service'
import { companyDetailsForContract, readCompanyDetails } from './company-details.store'
import { HARD_LINE_BREAK, buildContractVariableMap } from './contract-rendering'
import { assertReadyToOffer } from './contract-ready-check'
import { assertMayWriteUserContract, contractUserFor } from './manager-contract-access'

/**
 * A3-1 — per-employee contract lifecycle.
 *
 * Lifecycle:
 *   lazy-create DRAFT → (ADMIN, or MANAGER for his exclusive user, edits body) → READY_TO_SIGN → (user signs) → SIGNED
 *   ADMIN (or MANAGER for his exclusive user) can revert SIGNED | READY_TO_SIGN → DRAFT (re-opens onboarding)
 *   ADMIN can cancel (terminal CANCELLED, partial-unique allows a new active row)
 *   ADMIN (or MANAGER for his exclusive user) can reset body to current active template (DRAFT only)
 *
 * Partial-unique index `employee_contracts_one_per_user`:
 *   ON employee_contracts (user_id) WHERE status != 'CANCELLED'
 *   — means only one non-CANCELLED row per user.
 *
 * DB trigger `employee_contracts_check_user_not_admin` prevents
 * ADMIN users from appearing as the employee (user_id field).
 * Service also guards at the application level for fast 400.
 */

@Injectable()
export class EmployeeContractsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly contractTemplatesService: ContractTemplatesService,
    // task-notification-types-producers (позиция 6). Производитель «ждёт
    // решения: документ на подпись».
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Get or lazy-create the active employee_contract for a user.
   *
   * - Verifies user exists and is not ADMIN.
   * - Returns existing non-CANCELLED row if found.
   * - Otherwise fetches the current active template for user's role and
   *   creates a DRAFT contract with body copied from the template.
   * - 404 if no active template for the user's role.
   * - 400 if user is ADMIN.
   */
  async getOrCreateForUser(userId: string, viewer: SessionUser): Promise<EmployeeContract> {
    await assertMayWriteUserContract(this.db, viewer, userId) // manager-role plan PR 3b: 2nd gate
    const user = await this.db.db.query.users.findFirst({
      where: (tbl, { eq }) => eq(tbl.id, userId),
    })
    if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    if (user.role === 'ADMIN') {
      throw apiError('CONTRACT_ADMIN_NOT_ALLOWED', HttpStatus.BAD_REQUEST)
    }

    const existing = await this.db.db.query.employeeContracts.findFirst({
      where: (tbl, { eq, and, ne }) => and(eq(tbl.userId, userId), ne(tbl.status, 'CANCELLED')),
    })
    if (existing) return existing
    // MANAGER needs no employee contract (owner decision 2026-12-09): never create one.
    if (user.role === 'MANAGER')
      throw apiError('CONTRACT_MANAGER_NOT_ALLOWED', HttpStatus.BAD_REQUEST)

    const template = await this.contractTemplatesService.getCurrentForRole(
      user.role as ContractTargetRole,
    )
    if (!template) {
      throw apiError('CONTRACT_TEMPLATE_MISSING', HttpStatus.NOT_FOUND)
    }

    let created: typeof employeeContracts.$inferSelect | undefined
    try {
      ;[created] = await this.db.db
        .insert(employeeContracts)
        .values({
          userId,
          sourceTemplateId: template.id,
          bodyMarkdown: template.bodyMarkdown,
          status: 'DRAFT',
          createdByUserId: viewer.id,
        })
        .returning()
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        // Race: another concurrent request created the contract between our
        // findFirst check and this insert. Return the now-existing row.
        const raced = await this.db.db.query.employeeContracts.findFirst({
          where: (tbl, { eq, and, ne }) => and(eq(tbl.userId, userId), ne(tbl.status, 'CANCELLED')),
        })
        if (raced) return raced
      }
      throw err
    }

    if (!created) throw new Error('Failed to create employee contract')
    return created
  }

  /**
   * Update the body markdown of the contract.
   * Only allowed when status is DRAFT (MED#2 — editing READY_TO_SIGN requires
   * an explicit revert → DRAFT first; this makes the freeze a real server-side invariant).
   * 409 CONTRACT_NOT_EDITABLE if status is READY_TO_SIGN, SIGNED or CANCELLED.
   */
  async updateBody(userId: string, body: string, viewer: SessionUser): Promise<EmployeeContract> {
    await assertMayWriteUserContract(this.db, viewer, userId) // manager-role plan PR 3b: 2nd gate
    const contract = await this.getActiveOrThrow(userId)

    if (contract.status !== 'DRAFT') {
      throw apiError('CONTRACT_NOT_EDITABLE', HttpStatus.CONFLICT)
    }

    const [updated] = await this.db.db
      .update(employeeContracts)
      .set({ bodyMarkdown: body, updatedAt: new Date() })
      // SO4-M-1: the status check above is an unlocked read; a mark-ready that commits in
      // between must not have its READY text overwritten — zero rows = no longer DRAFT.
      .where(and(eq(employeeContracts.id, contract.id), eq(employeeContracts.status, 'DRAFT')))
      .returning()

    if (!updated) throw apiError('CONTRACT_NOT_EDITABLE', HttpStatus.CONFLICT)
    return updated
  }

  /**
   * Transition contract from DRAFT → READY_TO_SIGN.
   * 409 if not in DRAFT status. The company details it was checked with are frozen in the row.
   */
  async markReady(
    userId: string,
    viewer: SessionUser,
    viewerLocale: Locale = DEFAULT_LOCALE,
  ): Promise<EmployeeContract> {
    await assertMayWriteUserContract(this.db, viewer, userId) // manager-role plan PR 3b: 2nd gate
    // CR-M-1 / SO2-M-1 / QA-HIGH-1: render exactly what `sign` would snapshot (same inputs,
    // same resolution as the preview) and never offer a contract for signing while it still
    // holds an unfilled custom variable, a leftover `{{key}}` or a `[ВПИШИ` stub.
    const user = await this.db.db.query.users.findFirst({
      where: (tbl, { eq: eqOp }) => eqOp(tbl.id, userId),
    })
    // SO-3: a MANAGER target is refused before the contract lookup, so it never reads as 404/409.
    if (user?.role === 'MANAGER')
      throw apiError('CONTRACT_MANAGER_NOT_ALLOWED', HttpStatus.BAD_REQUEST)
    const contract = await this.getActiveOrThrow(userId)

    if (contract.status !== 'DRAFT') {
      throw apiError('CONTRACT_NOT_DRAFT', HttpStatus.CONFLICT)
    }

    if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)

    // task-notification-types-producers (позиция 6): DRAFT → READY_TO_SIGN —
    // ровно тот момент, когда от сотрудника начинают ждать подписи, и
    // единственный переход, о котором ему нужно узнать. Переход и уведомление
    // — одна транзакция: договора, ждущего подписи без просьбы подписать (и
    // просьбы без договора), не существует.
    // CR-M-2 (код-ревью круг 1): ключ идемпотентности считается из строки,
    // прочитанной ДО перехода. Раньше он строился на `row.updatedAt` — то
    // есть на значении, которое пишет ТА ЖЕ операция, которую он должен
    // дедуплицировать: два одновременных вызова получали два разных ключа, и
    // частичный индекс дубль не ловил.
    //
    // Версия в ключе сохранена намеренно: возврат договора в черновик и
    // повторная подготовка — НОВАЯ просьба подписать, и она обязана доехать.
    // Без версии её погасил бы индекс, пока живо старое уведомление.
    const markReadyInTx = async (tx: DrizzleTx) => {
      // Security r3 LOW / SR-M-1: the completeness check and the DRAFT → READY transition read
      // the same row, locked `FOR UPDATE` (the pattern `sign` uses). The lock alone does not
      // close the race: a body / custom-values / reset write that passed its own unlocked DRAFT
      // check waits on this lock and then runs. Those writers re-check `status = 'DRAFT'` in
      // their UPDATE, so after this commits they update zero rows and answer 409.
      const [locked] = await tx
        .select()
        .from(employeeContracts)
        .where(and(eq(employeeContracts.id, contract.id), eq(employeeContracts.status, 'DRAFT')))
        .for('update')
        .limit(1)
      if (!locked) throw apiError('CONTRACT_NOT_DRAFT', HttpStatus.CONFLICT)
      const { details } = await readCompanyDetails(tx)
      await assertReadyToOffer(tx, locked, user, details, viewerLocale)

      const dedupeKey = `DOCUMENT_SIGN_REQUIRED:${locked.id}:DRAFT@${locked.updatedAt.toISOString()}`

      const [row] = await tx
        .update(employeeContracts)
        .set({ status: 'READY_TO_SIGN', companyDetailsSnapshot: details, updatedAt: new Date() })
        // CR4-L-3: concurrent calls are separated by the locked re-read above (the second one
        // waits on the row lock, then finds no DRAFT row). This predicate only restates it.
        .where(and(eq(employeeContracts.id, contract.id), eq(employeeContracts.status, 'DRAFT')))
        .returning()

      // SR-L-5 (security-review круг 2): проигравший гонку получает 409, а не
      // 500. Исход гонки — «договор уже не черновик», то есть РОВНО то, что
      // сообщает guard выше по методу; отвечать на одну и ту же ситуацию то
      // отказом клиента, то отказом сервера значит показывать легитимную
      // одновременность как поломку — в том числе в телеметрии ошибок.
      if (!row) {
        throw apiError('CONTRACT_NOT_DRAFT', HttpStatus.CONFLICT)
      }

      // SR-H-2 (круг 2): путь производителя — во вложенной транзакции.
      // Переход в READY_TO_SIGN уже случился; уронить его из-за того, что
      // просьба подписать не собралась, — та самая цена, которую круг 2
      // запретил платить. Savepoint оставляет инвариант «нет договора, ждущего
      // подписи, без просьбы» там, где он держится (откат события уносит и
      // запись), и снимает обратное вето.
      await this.notifications.emitInTx(tx, async (sp) => {
        await this.notifications.createInTx(sp, {
          userId,
          type: 'DOCUMENT_SIGN_REQUIRED',
          title: NOTIFICATION_TITLES.DOCUMENT_SIGN_REQUIRED,
          subjectType: 'EMPLOYEE_CONTRACT',
          subjectId: row.id,
          // COPY-M-5 (copy-review круг 1, #664): один документ под тремя
          // именами («документ» / «договор» / «контракт») на пути в один
          // переход, и «Договор с сотрудником» написан с точки зрения
          // кадровика — читает же его сам сотрудник, про свой контракт.
          //
          // i18n server-text PR2: сервер больше не кладёт русскую строку —
          // только код вида документа; слова принадлежат клиенту.
          data: { documentKind: 'EMPLOYEE_CONTRACT' },
          dedupeKey,
        })
      })

      return row
    }

    return withDeadlockRetry(() => this.db.db.transaction(markReadyInTx))
  }

  /**
   * Revert contract to DRAFT.
   * Allowed from READY_TO_SIGN or SIGNED.
   * 409 if already DRAFT or CANCELLED.
   *
   * If reverting from SIGNED:
   *   - Clears signedContractId (employee_contract link, not the audit row itself)
   *   - Deletes tos_acceptances for the user → requiresTos=true on next status check
   *   - signed_contracts row is immutable audit — NOT deleted
   *
   * MED#1: UPDATE employee_contracts + DELETE tos_acceptances run inside a
   * single db.transaction so a partial failure cannot leave status=DRAFT with
   * stale ToS (which would incorrectly skip re-onboarding).
   */
  async revert(
    userId: string,
    expectedStatus: RevertContractBody['expectedStatus'],
    viewer: SessionUser,
  ): Promise<EmployeeContract> {
    await assertMayWriteUserContract(this.db, viewer, userId) // manager-role plan PR 3b: 2nd gate
    const contract = await this.getActiveOrThrow(userId)

    if (contract.status === 'DRAFT' || contract.status === 'CANCELLED') {
      throw apiError('CONTRACT_ALREADY_STATUS_CANNOT_REVERT', HttpStatus.CONFLICT, {
        status: contract.status,
      })
    }

    // Fail-closed (QA-M-1): the viewer confirmed a revert of the status he was shown and warned
    // about. If the contract moved meanwhile (e.g. READY_TO_SIGN got signed), refuse — a mild
    // READY_TO_SIGN confirmation must never silently undo a signature.
    if (contract.status !== expectedStatus) {
      throw apiError('CONTRACT_STATUS_CHANGED', HttpStatus.CONFLICT)
    }

    const wasSigned = expectedStatus === 'SIGNED'

    return this.db.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(employeeContracts)
        .set({
          status: 'DRAFT',
          signedContractId: null,
          companyDetailsSnapshot: null, // a draft follows the stored details again
          updatedAt: new Date(),
        })
        // SR-L-1: the status read above is unlocked. The write only applies to the status it
        // was decided for — `wasSigned` (the ToS delete below) must match the row it reverts.
        .where(
          and(eq(employeeContracts.id, contract.id), eq(employeeContracts.status, expectedStatus)),
        )
        .returning()

      // The status moved since the read: marked ready, signed, cancelled or already reverted
      // by someone else. Not "not editable" — the caller only needs to refresh and see the new status.
      if (!updated) throw apiError('CONTRACT_STATUS_CHANGED', HttpStatus.CONFLICT)

      if (wasSigned) {
        // SECURITY INVARIANT (A3-2): Deleting tos_acceptances is the ONLY mechanism
        // that forces re-onboarding after a SIGNED→DRAFT revert. Without this delete,
        // OnboardingGuard.getStatus() would return requiresTos=false and the employee
        // could bypass the sign-ToS wizard entirely on their next login.
        //
        // Why tos_acceptances (not just signed_contracts): signed_contracts is an
        // immutable audit log — we never delete it. tos_acceptances is the live "has
        // this user currently accepted ToS" table consulted by OnboardingService.
        // Removing the row sets requiresTos=true AND requiresContract=true on next
        // status check because the contract status is back to DRAFT (not READY_TO_SIGN).
        //
        // The UPDATE + DELETE run inside a single db.transaction (MED#1) so a partial
        // failure cannot produce status=DRAFT with stale ToS (which would skip re-onboarding).
        await tx.delete(tosAcceptances).where(eq(tosAcceptances.userId, userId))
      }

      return updated
    })
  }

  /**
   * Re-derive the contract body from the currently active template.
   * Only allowed in DRAFT status.
   * 409 if not DRAFT. 404 if no active template for the role.
   */
  async resetToTemplate(userId: string, viewer: SessionUser): Promise<EmployeeContract> {
    await assertMayWriteUserContract(this.db, viewer, userId) // manager-role plan PR 3b: 2nd gate
    const user = await this.db.db.query.users.findFirst({
      where: (tbl, { eq }) => eq(tbl.id, userId),
    })
    // SO-3: a MANAGER target is refused before the contract lookup, so it never reads as 404/409.
    if (user?.role === 'MANAGER')
      throw apiError('CONTRACT_MANAGER_NOT_ALLOWED', HttpStatus.BAD_REQUEST)
    const contract = await this.getActiveOrThrow(userId)

    if (contract.status !== 'DRAFT') {
      throw apiError('CONTRACT_NOT_DRAFT', HttpStatus.CONFLICT)
    }

    if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)

    const template = await this.contractTemplatesService.getCurrentForRole(
      user.role as ContractTargetRole,
    )
    if (!template) {
      throw apiError('CONTRACT_TEMPLATE_MISSING', HttpStatus.NOT_FOUND)
    }

    const [updated] = await this.db.db
      .update(employeeContracts)
      .set({
        bodyMarkdown: template.bodyMarkdown,
        sourceTemplateId: template.id,
        updatedAt: new Date(),
      })
      // CR4-M-1: same race as `updateBody` — the write re-checks DRAFT, zero rows = 409.
      .where(and(eq(employeeContracts.id, contract.id), eq(employeeContracts.status, 'DRAFT')))
      .returning()

    if (!updated) throw apiError('CONTRACT_NOT_DRAFT', HttpStatus.CONFLICT)
    return updated
  }

  /**
   * Cancel the contract (terminal state).
   * After cancellation, the partial-unique index allows creating a new active row.
   */
  async cancel(userId: string, _viewer: SessionUser): Promise<EmployeeContract> {
    const contract = await this.getActiveOrThrow(userId)

    const [updated] = await this.db.db
      .update(employeeContracts)
      .set({ status: 'CANCELLED', updatedAt: new Date() })
      // SR-L-1: any active status may be cancelled (terminal); a row cancelled since the read is
      // no longer active — the same 404 the read gives.
      .where(and(eq(employeeContracts.id, contract.id), ne(employeeContracts.status, 'CANCELLED')))
      .returning()

    if (!updated) throw apiError('EMPLOYEE_CONTRACT_NOT_FOUND', HttpStatus.NOT_FOUND)
    return updated
  }

  /**
   * Return the READY_TO_SIGN contract for a user.
   * Called by SignedContractsService.sign() to get the contract body.
   * 409 CONTRACT_NOT_READY if no READY_TO_SIGN contract exists.
   *
   * When `tx` is supplied the SELECT runs inside that transaction with a
   * `FOR UPDATE` row-level lock (blocking concurrent signers on the same row
   * until the transaction commits). This prevents double-signing: the second
   * concurrent call blocks here, then re-reads status=SIGNED → no READY_TO_SIGN
   * row found → throws 409 CONTRACT_NOT_READY (security MED#1 / MED#2).
   *
   * Without `tx` (e.g. OnboardingService reads) — plain SELECT, no lock.
   */
  async getReadyForSigning(userId: string, tx?: DrizzleTx): Promise<EmployeeContract> {
    if (tx) {
      // Locking read: SELECT ... FOR UPDATE — blocks concurrent sign() calls on
      // the same user's READY_TO_SIGN row until this transaction commits.
      // Must use select-builder (not query.findFirst) because relational API
      // does not expose .for() / locking-mode options.
      const rows = await tx
        .select()
        .from(employeeContracts)
        .where(
          and(eq(employeeContracts.userId, userId), eq(employeeContracts.status, 'READY_TO_SIGN')),
        )
        .for('update')
        .limit(1)

      if (!rows[0]) {
        throw apiError('CONTRACT_NOT_READY', HttpStatus.CONFLICT)
      }
      return rows[0]
    }

    // No transaction — plain read (no lock needed, no side effects).
    const contract = await this.db.db.query.employeeContracts.findFirst({
      where: (tbl, { eq, and }) => and(eq(tbl.userId, userId), eq(tbl.status, 'READY_TO_SIGN')),
    })

    if (!contract) {
      throw apiError('CONTRACT_NOT_READY', HttpStatus.CONFLICT)
    }

    return contract
  }

  /**
   * Boolean existence check — used by OnboardingService.requiresContract (A3-4).
   * Returns true if user has a SIGNED employee_contract.
   */
  async hasSignedContract(userId: string): Promise<boolean> {
    const result = await this.db.db
      .select({ exists: sql<boolean>`true` })
      .from(employeeContracts)
      .where(and(eq(employeeContracts.userId, userId), eq(employeeContracts.status, 'SIGNED')))
      .limit(1)

    return result.length > 0
  }

  /**
   * Boolean existence check — used by OnboardingStatusService.
   * Returns true if user has a READY_TO_SIGN employee_contract.
   */
  async hasReadyContract(userId: string): Promise<boolean> {
    const result = await this.db.db
      .select({ exists: sql<boolean>`true` })
      .from(employeeContracts)
      .where(
        and(eq(employeeContracts.userId, userId), eq(employeeContracts.status, 'READY_TO_SIGN')),
      )
      .limit(1)

    return result.length > 0
  }

  /**
   * Get the status of the active (non-CANCELLED) employee contract for the current user.
   * Self-only by construction — caller passes their own userId from JWT.
   * Returns null if no non-CANCELLED contract exists yet.
   *
   * AC1 fix: source is employee_contracts.status, not signed_contracts list.
   * signed_contracts rows lack the `status` field → contractMeDtoSchema.parse() threw.
   */
  async getMyStatus(userId: string): Promise<{ id: string; status: string } | null> {
    const result = await this.db.db
      .select({ id: employeeContracts.id, status: employeeContracts.status })
      .from(employeeContracts)
      .where(and(eq(employeeContracts.userId, userId), ne(employeeContracts.status, 'CANCELLED')))
      .limit(1)

    return result[0] ?? null
  }

  /**
   * Mark a contract as SIGNED and set the signedContractId.
   * Called by SignedContractsService after successful INSERT into signed_contracts.
   * Only transitions from READY_TO_SIGN → SIGNED.
   *
   * The optional `tx` parameter allows the caller to run this UPDATE inside an
   * existing Drizzle transaction. SignedContractsService.sign() passes its `tx`
   * so that the INSERT into signed_contracts and this UPDATE share the same
   * connection — required for the FK constraint on signed_contract_id to resolve
   * against the uncommitted INSERT within the same transaction.
   */
  async markSigned(
    userId: string,
    signedContractId: string,
    tx?: DrizzleTx,
  ): Promise<EmployeeContract> {
    const db = tx ?? this.db.db
    const contract = await this.getReadyForSigning(userId, tx)

    const [updated] = await db
      .update(employeeContracts)
      .set({
        status: 'SIGNED',
        signedContractId,
        updatedAt: new Date(),
      })
      .where(eq(employeeContracts.id, contract.id))
      .returning()

    if (!updated) throw new Error('Failed to mark employee contract as signed')
    return updated
  }

  /**
   * Get the active (non-CANCELLED) contract for a user.
   * Used internally by PDF render endpoints.
   * 404 if no active contract.
   */
  async getActiveForUser(userId: string): Promise<EmployeeContract> {
    return this.getActiveOrThrow(userId)
  }

  // ─── Screen 2: custom variable values ────────────────────────────────────

  /**
   * PATCH /api/users/:id/contract/custom-values
   * Save custom variable values (ADMIN, or MANAGER for his exclusive user).
   * Only allowed in DRAFT status (same gate as updateBody).
   * 409 CONTRACT_NOT_EDITABLE if status is not DRAFT.
   *
   * Security hardening: cross-validates keys against the template's declared
   * customVariables — arbitrary keys not declared in the template are rejected
   * with 400 to prevent storing unconstrained data.
   */
  async updateCustomValues(
    userId: string,
    customValues: Record<string, string>,
    viewer: SessionUser,
  ): Promise<EmployeeContract> {
    await assertMayWriteUserContract(this.db, viewer, userId) // manager-role plan PR 3b: 2nd gate
    const contract = await this.getActiveOrThrow(userId)

    if (contract.status !== 'DRAFT') {
      throw apiError('CONTRACT_NOT_EDITABLE', HttpStatus.CONFLICT)
    }

    // Cross-validate keys against the template's declared customVariables.
    // Unknown keys are rejected to prevent storing arbitrary payloads.
    // LOW-1 fix: if sourceTemplateId is orphaned (template deleted), throw 404
    // before proceeding — a missing template means we cannot determine the
    // allowed key set, so a 400 "unknown keys" is misleading and incorrect.
    const template = await this.db.db.query.contractTemplates.findFirst({
      where: eq(contractTemplates.id, contract.sourceTemplateId),
    })
    if (!template) {
      throw apiError('CONTRACT_TEMPLATE_NOT_FOUND', HttpStatus.NOT_FOUND)
    }
    const declared = template.customVariables as CustomVariable[] | null | undefined
    const allowedKeys = new Set((declared ?? []).map((v) => v.key))
    const unknownKeys = Object.keys(customValues).filter((k) => !allowedKeys.has(k))
    if (unknownKeys.length > 0) {
      throw apiError('CONTRACT_UNKNOWN_CUSTOM_VARIABLE_KEYS', HttpStatus.BAD_REQUEST, {
        keys: unknownKeys.join(', '),
      })
    }

    const [updated] = await this.db.db
      .update(employeeContracts)
      .set({ customValues, updatedAt: new Date() })
      // SO4-M-1: same race as `updateBody` — the write re-checks DRAFT, zero rows = 409.
      .where(and(eq(employeeContracts.id, contract.id), eq(employeeContracts.status, 'DRAFT')))
      .returning()

    if (!updated) throw apiError('CONTRACT_NOT_EDITABLE', HttpStatus.CONFLICT)
    return updated
  }

  /**
   * GET /api/users/:id/contract/variables
   * Resolve all {{token}} occurrences in the contract body and classify each:
   *   user      — from user profile fields
   *   company   — from the company details this contract is rendered with
   *   auto      — computed server-side (onboardingDate)
   *   custom    — in template's customVariables list
   *   unknown   — found in body but not in any known source
   *
   * `viewerLocale` — the requesting viewer's locale (this endpoint is
   * `@Roles('ADMIN', 'MANAGER')` on the whole controller, no override on this
   * handler — see fix-round 1, COPY-H-3/CR-H-1), NOT the employee whose
   * contract this is. The reader of `label` is the ADMIN or MANAGER looking at
   * Screen 2, so the descriptions render on the viewer's own locale. Defaults to
   * `DEFAULT_LOCALE` ('uk') — the controller always passes the resolved
   * request locale explicitly; the default only covers call sites (mostly
   * tests) that do not care about locale.
   *
   * Returns:
   *   variables         — per-token metadata including resolved value + isEmpty flag
   *   customVariables   — raw template customVariable definitions (for input rendering)
   */
  async getContractVariables(
    userId: string,
    viewer: Pick<SessionUser, 'id' | 'role'>,
    viewerLocale: Locale = DEFAULT_LOCALE,
  ): Promise<ContractVariablesResponse> {
    const contract = await this.getActiveOrThrow(userId)

    // Load user row for value resolution
    const row = await this.db.db.query.users.findFirst({
      where: (tbl, { eq: eqOp }) => eqOp(tbl.id, userId),
    })
    if (!row) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    const user = contractUserFor(row, viewer) // manager-role plan PR 3b: requisites withheld

    // Load template for customVariables definition
    const [templateRow] = await this.db.db
      .select({ customVariables: contractTemplates.customVariables })
      .from(contractTemplates)
      .where(eq(contractTemplates.id, contract.sourceTemplateId))
      .limit(1)

    const templateCustomVars: CustomVariable[] =
      (templateRow?.customVariables as CustomVariable[] | null) ?? []

    // Build a set of known custom keys from the template
    const customKeySet = new Set(templateCustomVars.map((cv) => cv.key))

    // Classify each known system variable's source
    const USER_KEYS = new Set<string>([
      'employeeName',
      'employeeEmail',
      'role',
      'walletUsdt',
      'bankUahFop',
      'preferredMethod',
      'requisites',
      'salary',
      'salaryCurrency',
      'sharePercent',
      'companySharePercent',
      'rnokpp',
      'phone',
      'registrationAddress',
    ])
    const COMPANY_KEYS = new Set<string>(COMPANY_DETAIL_KEYS)
    const AUTO_KEYS = new Set<string>(['onboardingDate'])

    // Helper: determine whether a user-sourced variable value is empty
    const resolveUserFieldEmpty = (key: string): boolean => {
      switch (key) {
        case 'employeeName':
          return !(user.legalFullName?.trim() || user.displayName)
        case 'employeeEmail':
          return !user.email
        case 'role':
          return !user.role
        case 'walletUsdt':
          return !user.walletUsdtErc20?.trim()
        case 'bankUahFop':
          return !(
            user.bankUahRecipient?.trim() ||
            user.bankUahIban?.trim() ||
            user.bankUahRnokpp?.trim() ||
            user.bankUahBankName?.trim()
          )
        case 'preferredMethod':
          return !user.paymentMethod
        case 'requisites': {
          if (user.paymentMethod === 'USDT_ERC20') return !user.walletUsdtErc20?.trim()
          if (user.paymentMethod === 'BANK_UAH_FOP')
            return !(
              user.bankUahRecipient?.trim() ||
              user.bankUahIban?.trim() ||
              user.bankUahRnokpp?.trim() ||
              user.bankUahBankName?.trim()
            )
          return true
        }
        case 'salary':
          return user.monthlySalary == null || String(user.monthlySalary).trim() === ''
        case 'salaryCurrency':
          return !user.salaryCurrency
        case 'sharePercent':
        case 'companySharePercent':
          // For SENIOR/DROP: empty only when the share value is missing.
          // For other roles (HR, JUNIOR): sharePercent is not
          // applicable — it should never block the "mark ready" gate even if
          // the token was accidentally inserted in a template for that role.
          if (user.role === 'SENIOR') return false
          if (user.role === 'DROP') return user.dropSharePercent == null
          return false
        case 'rnokpp':
          return !user.bankUahRnokpp?.trim()
        case 'phone':
          return !user.phone?.trim()
        case 'registrationAddress':
          return !user.registrationAddress?.trim()
        default:
          return false
      }
    }

    // Extract all {{token}} keys from the contract body (deduplicated, order of first appearance)
    const tokenRegex = /\{\{([a-zA-Z0-9_]+)\}\}/g
    const seenKeys = new Set<string>()
    const orderedKeys: string[] = []
    let match: RegExpExecArray | null
    while ((match = tokenRegex.exec(contract.bodyMarkdown)) !== null) {
      const k = match[1]
      if (k && !seenKeys.has(k)) {
        seenKeys.add(k)
        orderedKeys.push(k)
      }
    }

    const savedCustomValues = (contract.customValues as Record<string, string> | null) ?? {}

    // Build the full resolved variable map using the shared helper — this is the
    // same logic used by renderContractTemplate / PDF generation, so the values
    // shown in the list are byte-for-byte identical to what ends up in the PDF.
    // We pass `new Date()` for onboardingDate because the contract hasn't been
    // signed yet; the value is shown as a preview (not stored).
    const company = await companyDetailsForContract(this.db.db, contract)
    const resolvedMap = buildContractVariableMap(user, company, new Date())

    // task-i18n-stage4-task5, fix-round 1 (COPY-H-3/CR-H-1): `CONTRACT_-
    // VARIABLE_DESCRIPTIONS` values are `MessageDescriptor`s. The reader is
    // the ADMIN, or a MANAGER with the user in his read scope, never the
    // employee themselves — so the labels render on the VIEWER's locale
    // (`viewerLocale`, resolved by `@RequestLocale()` in the controller),
    // not `user.locale` (the employee whose contract this is).
    const labelsI18n = createI18n(viewerLocale)

    const variables: ContractVariableInfo[] = orderedKeys.map((key) => {
      let source: ContractVariableSource
      if (USER_KEYS.has(key)) source = 'user'
      else if (COMPANY_KEYS.has(key)) source = 'company'
      else if (AUTO_KEYS.has(key)) source = 'auto'
      else if (customKeySet.has(key)) source = 'custom'
      else source = 'unknown'

      const label =
        key in CONTRACT_VARIABLE_DESCRIPTIONS
          ? labelsI18n._(
              CONTRACT_VARIABLE_DESCRIPTIONS[key as keyof typeof CONTRACT_VARIABLE_DESCRIPTIONS],
            )
          : (templateCustomVars.find((cv) => cv.key === key)?.label ?? key)

      let value = ''
      let isEmpty = false

      if (source === 'user') {
        isEmpty = resolveUserFieldEmpty(key)
        // Use the real resolved value from the shared map (same as PDF).
        // Empty when the source profile field is not filled.
        value = isEmpty ? '' : (resolvedMap[key as keyof typeof resolvedMap] ?? '')
      } else if (source === 'company') {
        const resolved = resolvedMap[key as keyof typeof resolvedMap] ?? ''
        isEmpty = !resolved.trim()
        // Only ADMIN gets the values; other readers learn filled or not filled.
        value = viewer.role === 'ADMIN' ? resolved.replaceAll(HARD_LINE_BREAK, '\n') : ''
      } else if (source === 'auto') {
        // Auto-computed values (e.g. onboardingDate) from the shared map.
        value =
          resolvedMap[key as keyof typeof resolvedMap] ?? new Date().toISOString().slice(0, 10)
        isEmpty = false
      } else if (source === 'custom' || source === 'unknown') {
        const saved = savedCustomValues[key] ?? ''
        value = saved
        isEmpty = !saved.trim()
      }

      return { key, label, source, value, isEmpty }
    })

    return { variables, customVariables: templateCustomVars }
  }

  // ─── Internal helpers ──────────────────────────────────────────────────────

  private async getActiveOrThrow(userId: string): Promise<EmployeeContract> {
    const contract = await this.db.db.query.employeeContracts.findFirst({
      where: (tbl, { eq, and, ne }) => and(eq(tbl.userId, userId), ne(tbl.status, 'CANCELLED')),
    })

    if (!contract) {
      throw apiError('EMPLOYEE_CONTRACT_NOT_FOUND', HttpStatus.NOT_FOUND)
    }

    return contract
  }
}
