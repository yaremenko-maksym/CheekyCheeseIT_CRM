import { HttpStatus } from '@nestjs/common'
import { and, eq } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { assertNotChangedSince } from '../common/expected-updated-at'
import { lockUserRowFirst, lockUserRowsFirst } from '../common/lock-order'
import type { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import { assertOnAtMostOneRegularTeam } from '../teams/team-membership.util'
import { payoutRequests, userEmails, users, type User } from '../database/schema'
import { markUserEditDirty } from '../job-sourcing/dirty-producers'
import type { DrizzleTx } from '../database/types'
import { assertEmailAvailable, writeUserEmailOrConflict } from './user-emails.util'
import {
  assertAdminTargetEditableForRoleChange,
  assertAdminTargetEditableForUpdate,
  assertAssignableRole,
  assertAssignableRoleOnChange,
  assertSeniorOnlyRoles,
  assertSeniorRoleFloor,
  rolesChanged,
} from './role-guards.util'
import { buildAdminUserUpdateSet } from './user-update.util'
import { assertAvatarDocument } from './user-avatar.util'
import { updateUserRow } from './user-write.util'
import {
  assertActorMayWriteUser,
  assertManagerDropRoleChange,
  lockAndAssertActorMayWriteUser,
  type WriteActor,
} from './manager-user-writes'
import { markResumeRecheckNeeded } from '../resumes/verification/recheck-flag'

type AppRole = 'ADMIN' | 'SENIOR' | 'JUNIOR' | 'HR' | 'DROP' | 'MANAGER'

export interface AdminUpdateUserInput {
  /** The `updatedAt` the form was opened with; see `assertNotChangedSince`. */
  expectedUpdatedAt?: string | undefined
  email?: string
  displayName?: string
  role?: AppRole
  telegram?: string | null | undefined
  phone?: string | null | undefined
  avatarUrl?: string | null | undefined
  avatarDocumentId?: string | null | undefined
  techStack?: string[] | null | undefined
  technicalRoles?: string[] | undefined
  seniorSharePercent?: number | undefined
  dropSharePercent?: number | undefined
  monthlySalary?: number | null | undefined
  salaryCurrency?: 'USDT' | 'USD' | 'EUR' | 'UAH' | undefined
  paymentMethod?: 'USDT_ERC20' | 'BANK_UAH_FOP' | undefined
  walletUsdtErc20?: string | null | undefined
  walletUsdtLabel?: string | null | undefined
  bankUahRecipient?: string | null | undefined
  bankUahIban?: string | null | undefined
  bankUahRnokpp?: string | null | undefined
  bankUahBankName?: string | null | undefined
  hrIds?: string[] | undefined
  /**
   * Legal full name (Cyrillic, order: Surname First Patronymic).
   * Used in MSA contract instead of displayName. Optional in admin update.
   */
  legalFullName?: string | undefined
  /**
   * Ukrainian registration address (ФОП).
   * Used in contract template as {{registrationAddress}}.
   */
  registrationAddress?: string | null | undefined
}

/** `PATCH /users/me/requisites` (and the ADMIN requisites edit): one payout method at a time. */
export interface RequisitesInput {
  expectedUpdatedAt?: string | undefined
  paymentMethod: 'USDT_ERC20' | 'BANK_UAH_FOP'
  walletUsdtErc20?: string
  walletUsdtLabel?: string | null
  bankUahRecipient?: string
  bankUahIban?: string
  bankUahRnokpp?: string
  bankUahBankName?: string | null
}

/**
 * Helpers SHARED with other `UsersService` writers (`createUser`, `createDrop`) or owned by sibling
 * collaborators. They stay implemented once and are passed in as bound callbacks.
 */
export interface AdminUserUpdateHelpers {
  upsertWorkEmail(
    db: DatabaseService['db'] | DrizzleTx,
    userId: string,
    email: string,
  ): Promise<void>
  findByEmail(email: string): Promise<User | undefined>
  findById(id: string): Promise<User | undefined>
  proposeSeniorShareChangeInTx(
    tx: DrizzleTx,
    existing: Pick<User, 'id' | 'archivedAt' | 'seniorSharePercent'>,
    requestedPercent: number,
    actorId: string,
  ): Promise<{ pendingSeniorSharePercent: number | null } | null>
  cancelShareProposalsInTx(tx: DrizzleTx, userId: string, operatorId: string): Promise<void>
  reconcileSeniorTeamTx(
    tx: DrizzleTx,
    seniorId: string,
    data: { hrIds?: string[] | undefined },
    actorId: string | null,
    actor: WriteActor,
  ): Promise<void>
}

/**
 * Admin edit of a user (`PATCH /users/:id`), split out of `UsersService` together with `changeRole`,
 * `setAdminNote` and `updateRequisites` (PR #1559, CR2-M-1: the facade stays under 800 lines).
 * `adminUpdateUser` is one transaction, in this order: cancel of the pending share proposals when
 * the role SENIOR is taken away, users row, new share proposal, WORK email, team reconcile.
 */
export class AdminUserUpdateService {
  constructor(
    private readonly db: DatabaseService,
    private readonly helpers: AdminUserUpdateHelpers,
  ) {}

  async adminUpdateUser(
    id: string,
    data: AdminUpdateUserInput,
    actorId: string | null,
    actor: WriteActor,
  ): Promise<User> {
    // Review round 1 on PR #1559 (CR-M-2): the MANAGER scope gate, also here in the service.
    await assertActorMayWriteUser(this.db, actor, id)
    // ut-10/11: ADMIN protection. Fetch the existing row first so we can apply
    // role-aware guards before any UPDATE statement.
    const existing = await this.helpers.findById(id)
    if (!existing) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)

    assertAdminTargetEditableForUpdate(existing, data.role, actorId)
    // MED (security-audit authz-hardening): mirror changeRole's privilege-
    // escalation guards here. PATCH /:id/role already forbids elevating
    // anyone to ADMIN (fixed pool) and moving a user to DROP (must go
    // through POST /users/drops, which atomically provisions the mandatory
    // drop-team). Without this, the SAME `role` field on the general
    // PATCH /:id body bypassed both invariants — this only fires on an
    // ACTUAL role change (data.role !== existing.role) so the routine
    // round-trip of resubmitting the current role (e.g. an ADMIN self-edit,
    // or editing a DROP user's other fields) is unaffected.
    assertAssignableRoleOnChange(data.role, existing.role)
    const effectiveRole = data.role ?? existing.role
    // Senior roles PR 2: checked against the EFFECTIVE role (after a role change in this write).
    assertSeniorOnlyRoles(effectiveRole, data.technicalRoles)
    // SENIOR role floor: on a role change TO SENIOR or an actual roles change;
    // an unrelated edit of a legacy SENIOR with no roles still passes.
    const technicalRolesChanged = rolesChanged(data.technicalRoles, existing.technicalRoles)
    // (`assertSeniorRoleFloor` is a no-op unless `effectiveRole` is SENIOR.)
    if (existing.role !== 'SENIOR' || technicalRolesChanged) {
      assertSeniorRoleFloor(effectiveRole, data.technicalRoles ?? existing.technicalRoles)
    }
    // Email uniqueness check — only when actually changing it.
    if (data.email !== undefined && data.email !== existing.email) {
      const conflict = await this.helpers.findByEmail(data.email)
      if (conflict && conflict.id !== id) {
        throw apiError('USER_EMAIL_EXISTS', HttpStatus.CONFLICT)
      }
      // COPY-M-15 (copy-review PR #623 closing round): the routine case of
      // this SAME user's own WORK/PERSONAL swap, named and dispatched with
      // its own message BEFORE `assertEmailAvailable` below — that check's
      // `isOwnRow` pass-through deliberately lets a same-user collision
      // through (see its own doc) and leaves the DB's unique index as the
      // ONLY thing catching it, which surfaces as the generic 409
      // `writeUserEmailOrConflict` throws downstream. The frontend's
      // `explainUserMutationError` (`UserDialog.tsx`) overwrites EVERY 409
      // from this endpoint with a hardcoded "already exists" toast — an
      // admin who set the WORK address to this SAME employee's own
      // PERSONAL address would read that and go looking for a second
      // account that does not exist. 400 is not intercepted by that
      // handler (only 409 is), so this message reaches the toast verbatim.
      // Mirrors `changePersonalEmail`'s identical check from the other
      // direction (`newEmail.toLowerCase() === target.email.toLowerCase()`
      // → "Личный email должен отличаться от рабочего").
      const ownPersonalRow = await this.db.db.query.userEmails.findFirst({
        where: and(eq(userEmails.userId, id), eq(userEmails.kind, 'PERSONAL')),
      })
      if (ownPersonalRow && ownPersonalRow.email.toLowerCase() === data.email.toLowerCase()) {
        throw apiError('WORK_EMAIL_MUST_DIFFER_FROM_PERSONAL', HttpStatus.BAD_REQUEST)
      }
      // §4.4 — see createUser's identical check: users.email alone cannot
      // see a collision with someone else's PERSONAL row.
      await assertEmailAvailable(this.db.db, data.email, id)
    }

    // Pure set-builder (see user-update.util.ts). Never throws, so moving the
    // avatar assertion after it leaves the error order unchanged.
    const { set, requestedSeniorSharePercent } = buildAdminUserUpdateSet(data, effectiveRole)
    if ('avatarDocumentId' in data) {
      // The avatar document must be an AVATAR owned by the target user `id`.
      // The owner check is unconditional: there is no ADMIN/invoker bypass.
      await assertAvatarDocument(this.db.db, data.avatarDocumentId ?? null, id)
      set.avatarDocumentId = data.avatarDocumentId ?? null
    }

    // The strongest lock this edit takes on the target, so an edit that sends HRs or makes a SENIOR
    // never raises it later: `users.email` is a unique key, so its UPDATE locks `FOR UPDATE`, as the
    // MANAGER gate does. An ADMIN edit of the e-mail together with the wallet or a resume field does
    // raise it: the reads before the UPDATE take `FOR NO KEY UPDATE` (`withDeadlockRetry` covers it).
    const targetLock =
      actor.role === 'MANAGER' || (data.email !== undefined && data.email !== existing.email)
        ? 'update'
        : 'no key update'

    // The user UPDATE and the SENIOR-only team composition reconcile are committed
    // as one transaction. Pair invariant SENIOR ≡ team means a partial commit (user
    // saved but the team change lost) would leave inconsistent state.
    const updated = await withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        await this.lockOperatorFirst(tx, id, data.role, actor)
        // PR #1690 (SR-L-4): the senior and the HRs of the new list, locked before the team. An archive
        // or a role change of one of the HRs has then committed or waits, so the `assertTeamStaffRoles`
        // read of the reconcile is binding. Only locked here: that read refuses the added HRs alone,
        // not an existing member.
        if (effectiveRole === 'SENIOR' && data.hrIds?.length) {
          const hrs = data.hrIds.map((hrId) => [hrId, 'share'] as const)
          await lockUserRowsFirst(tx, [...hrs, [id, targetLock]])
        }
        // Review round 2 on PR #1559 (SR-L-1): the MANAGER gate again, under the row lock.
        const lockedRole = await lockAndAssertActorMayWriteUser(tx, actor, id)
        // Round 6 (SO-R5-6): the role read under the lock is the one every check above used.
        assertRoleUnchangedUnderLock(lockedRole, existing.role)
        // Review round 3 on PR #1559 (SR-L-5): the drop role-change gate reads under the same lock,
        // from the role read under it (round 4, SO-R3-2).
        await assertManagerDropRoleChange({ db: tx }, actor, id, lockedRole, data.role)
        // Before the first write of this edit: each one moves `updatedAt`.
        if (data.expectedUpdatedAt !== undefined) {
          // `update` when the role SENIOR is taken away: the cancel below locks so, no lock upgrade.
          const leavesSenior = existing.role === 'SENIOR' && effectiveRole !== 'SENIOR'
          const target = await lockWalletOwnerRow(tx, id, leavesSenior ? 'update' : targetLock)
          if (target) assertNotChangedSince(target.updatedAt, data.expectedUpdatedAt)
        }
        await assertMayBecomeSenior(tx, id, existing.role, data.role, targetLock)
        await this.cancelShareProposalsOnLeavingSenior(
          tx,
          id,
          existing.role,
          data.role,
          actor,
          targetLock,
        )
        // task-archived-user-completeness (AC2): routed through `updateUserRow`
        // so this endpoint refuses exactly what `PATCH /:id/role` refuses. Note
        // it refuses on an ACTUAL change only — an admin fixing an archived
        // employee's IBAN so their earned payout can be sent resubmits the whole
        // form, unchanged `role` and `monthlySalary` included, and must not be
        // blocked (that edit is settlement, not a new entitlement).
        // F3: lock order is the users row (this read, then the UPDATE), team, advisory lock.
        const walletOwner = 'walletUsdtErc20' in set ? await lockWalletOwnerRow(tx, id) : undefined
        // Backlog 442: before the UPDATE, so its locked read sees the values this write replaces.
        await markResumeRecheckNeeded(tx, id, set)
        const u = await writeUserEmailOrConflict(() => updateUserRow(tx, id, existing, set))
        await assertAdminWalletUnlocked(tx, walletOwner, set.walletUsdtErc20 ?? null)

        // task-pending-share (position 5): a requested base-share change opens
        // a proposal instead of writing `seniorSharePercent` directly — see
        // `requestedSeniorSharePercent`'s own comment above. Runs in the SAME
        // transaction as `updateUserRow` so an interruption between the two
        // cannot leave the rest of this PATCH applied while the share change
        // silently vanished (or vice versa).
        if (requestedSeniorSharePercent !== undefined) {
          if (!actorId) {
            throw apiError('SHARE_CHANGE_REQUESTER_REQUIRED', HttpStatus.BAD_REQUEST)
          }
          const shareChangeResult = await this.helpers.proposeSeniorShareChangeInTx(
            tx,
            existing,
            requestedSeniorSharePercent,
            actorId,
          )
          // `u` was already fetched (via updateUserRow's own `.returning()`)
          // BEFORE this call ran its own write, in the SAME transaction — patch
          // it here so the HTTP response reflects what the DB now actually
          // holds, not a stale pre-propose snapshot (see this method's own doc).
          // task-648-fix-round-1 (SR-H-1): `shareChangeResult` is non-null for
          // BOTH propose and cancel outcomes now — either way, its
          // `pendingSeniorSharePercent` is what the DB now holds.
          if (shareChangeResult)
            u.pendingSeniorSharePercent = shareChangeResult.pendingSeniorSharePercent
        }

        // §4.4: keep the WORK row in `user_emails` in sync — login now reads
        // THAT table (findLoginableUserByEmail), so without this an admin
        // changing a user's email would silently lock them out of the new
        // address (and leave the old one still working, which is worse).
        if (data.email !== undefined && data.email !== existing.email) {
          await this.helpers.upsertWorkEmail(tx, u.id, u.email)
        }

        // SENIOR-only: optional team composition reconcile.
        if (u.role === 'SENIOR' && data.hrIds !== undefined) {
          await this.helpers.reconcileSeniorTeamTx(
            tx,
            u.id,
            {
              hrIds: data.hrIds,
            },
            actorId,
            actor,
          )
        }

        // Round 7 (SR-R7-L-1): last, after the team writes, so the order is user, team, advisory lock.
        await markUserEditDirty(tx, id, existing, set)
        return u
      }),
    )

    return updated
  }

  async updateRequisites(id: string, data: RequisitesInput): Promise<User> {
    const set: Record<string, unknown> = {
      paymentMethod: data.paymentMethod,
      updatedAt: new Date(),
    }
    if (data.paymentMethod === 'USDT_ERC20') {
      set.walletUsdtErc20 = data.walletUsdtErc20 ?? null
      set.walletUsdtLabel = data.walletUsdtLabel ?? null
      set.bankUahRecipient = null
      set.bankUahIban = null
      set.bankUahRnokpp = null
      set.bankUahBankName = null
    } else {
      set.bankUahRecipient = data.bankUahRecipient ?? null
      set.bankUahIban = data.bankUahIban ?? null
      set.bankUahRnokpp = data.bankUahRnokpp ?? null
      set.bankUahBankName = data.bankUahBankName ?? null
      set.walletUsdtErc20 = null
      set.walletUsdtLabel = null
    }
    // F3: one transaction; the users row is locked first, the PENDING check runs after the UPDATE.
    return this.db.db.transaction(async (tx) => {
      const walletOwner = await lockWalletOwnerRow(tx, id)
      if (walletOwner) assertNotChangedSince(walletOwner.updatedAt, data.expectedUpdatedAt)
      const rows = await tx.update(users).set(set).where(eq(users.id, id)).returning()
      const updated = rows[0]
      if (!updated) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
      await assertAdminWalletUnlocked(
        tx,
        walletOwner,
        (set.walletUsdtErc20 as string | null) ?? null,
      )
      return updated
    })
  }

  async changeRole(
    id: string,
    role: User['role'],
    actorId: string,
    actor: WriteActor,
  ): Promise<User> {
    // SEC-03 (MED): privilege-escalation guards. These mirror the protections in
    // adminUpdateUser and createUser so that the lightweight PATCH /:id/role
    // endpoint cannot be used to bypass them.

    // (1)+(2) ADMIN pool fixed; DROP only via POST /users/drops.
    assertAssignableRole(role)
    // Review round 1 on PR #1559 (CR-M-2): the MANAGER scope gate, also here in the service.
    await assertActorMayWriteUser(this.db, actor, id)

    const existing = await this.helpers.findById(id)
    if (!existing) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)

    // (3)+(4) ADMIN targets are never editable here (another ADMIN / self-demotion).
    assertAdminTargetEditableForRoleChange(existing, actorId)
    // A MANAGER's own role is frozen too (into MANAGER is refused above).
    assertAssignableRoleOnChange(role, existing.role)

    // SENIOR role floor — only when the user BECOMES a SENIOR here, against the stored roles.
    if (existing.role !== 'SENIOR') assertSeniorRoleFloor(role, existing.technicalRoles)

    // (5) task-archived-user-completeness (AC2): an archived user's role is
    // frozen. Guards (1)–(4) are about privilege; this one is about money —
    // the role is half of what the salary cron reads to mint a new PENDING
    // salary, so flipping a dismissed employee back to JUNIOR/HR re-opens an
    // accrual they cannot earn. Enforced in `updateUserRow`, not inline, so
    // `PATCH /:id` (adminUpdateUser) cannot disagree with `PATCH /:id/role`.
    const set = { role, updatedAt: new Date() }
    return withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        await this.lockOperatorFirst(tx, id, role, actor)
        const lockedRole = await lockAndAssertActorMayWriteUser(tx, actor, id) // SR-L-1, under the lock
        assertRoleUnchangedUnderLock(lockedRole, existing.role) // SO-R5-6
        await assertManagerDropRoleChange({ db: tx }, actor, id, lockedRole, role) // SR-L-5, SO-R3-2
        await assertMayBecomeSenior(tx, id, existing.role, role)
        await this.cancelShareProposalsOnLeavingSenior(tx, id, existing.role, role, actor)
        const updated = await updateUserRow(tx, id, existing, set)
        await markUserEditDirty(tx, id, existing, set) // r5 4.6 S5: in the write's tx
        return updated
      }),
    )
  }

  /** The operator, named by the audit entry of a cancelled proposal, before the person (lock order). */
  private async lockOperatorFirst(
    tx: DrizzleTx,
    id: string,
    role: User['role'] | undefined,
    actor: WriteActor,
  ): Promise<void> {
    const operatorId = actor.impersonatorId ?? actor.id
    if (role === undefined || role === 'SENIOR' || operatorId === id.toLowerCase()) return
    await lockUserRowFirst(tx, operatorId)
  }

  /**
   * Owner decisions 2026-12-25 and 2026-12-26: a write that takes the role SENIOR away cancels the
   * pending share proposals, the person's own and those of their projects. Decided by the role read
   * under the lock, not by `existing` (an ADMIN's can be stale). Before the users UPDATE: after it
   * that read would see the new role, not the old one. A person known as a SENIOR is locked
   * `FOR UPDATE` at once, as the cancel does: no lock upgrade.
   */
  private async cancelShareProposalsOnLeavingSenior(
    tx: DrizzleTx,
    id: string,
    roleBefore: User['role'],
    role: User['role'] | undefined,
    actor: WriteActor,
    strength: 'no key update' | 'update' = 'no key update',
  ): Promise<void> {
    if (role === undefined || role === 'SENIOR') return
    const lock = roleBefore === 'SENIOR' ? 'update' : strength
    const [locked] = await lockUserRowsFirst(tx, [[id, lock]])
    if (locked?.role === 'SENIOR') {
      await this.helpers.cancelShareProposalsInTx(tx, id, actor.impersonatorId ?? actor.id)
    }
  }

  async setAdminNote(id: string, note: string | null, actor: WriteActor): Promise<User> {
    await assertActorMayWriteUser(this.db, actor, id)
    return this.db.db.transaction(async (tx) => {
      await lockAndAssertActorMayWriteUser(tx, actor, id) // SR-L-1: the MANAGER gate, under the lock
      const rows = await tx
        .update(users)
        .set({ adminNote: note, updatedAt: new Date() })
        .where(eq(users.id, id))
        .returning()
      const updated = rows[0]
      if (!updated) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
      return updated
    })
  }
}

/**
 * Review round 6 on PR #1559 (SO-R5-6): a MANAGER write locks the user row and reads his role under
 * the lock (`lockedRole`; `undefined` for other actors, who take no lock there). A role changed since
 * `existing` was read makes the checks made on `existing.role` stale: refuse, the caller retries.
 */
function assertRoleUnchangedUnderLock(
  lockedRole: User['role'] | undefined,
  role: User['role'],
): void {
  if (lockedRole !== undefined && lockedRole !== role) {
    throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.CONFLICT)
  }
}

/** Null-safe wallet compare: case and surrounding spaces do not make a different address. */
export function usdtWalletChanged(before: string | null, after: string | null): boolean {
  const norm = (w: string | null): string | null => {
    const trimmed = w?.trim() || null
    // Stryker disable next-line MethodExpression: equivalent — toUpperCase folds case the same way for a compare
    return trimmed && trimmed.toLowerCase()
  }
  return norm(before) !== norm(after)
}

type WalletOwnerRow = Pick<User, 'role' | 'walletUsdtErc20' | 'updatedAt'>

/**
 * PR #1689 fix round 1 (F3): the target's role, stored wallet and `updatedAt`, read under `FOR NO KEY UPDATE`
 * (the lock the UPDATE takes next, as `markResumeRecheckNeeded` does), so the compare cannot go
 * stale. It waits for a payout-request creator that holds `FOR SHARE` (`resolveSoleAdmin`).
 */
async function lockWalletOwnerRow(
  tx: DrizzleTx,
  id: string,
  strength: 'no key update' | 'update' = 'no key update',
): Promise<WalletOwnerRow | undefined> {
  const [row] = await tx
    .select({
      role: users.role,
      walletUsdtErc20: users.walletUsdtErc20,
      updatedAt: users.updatedAt,
    })
    .from(users)
    .where(eq(users.id, id))
    .for(strength)
  return row
}

/**
 * PR #1689 fix round 1 (F3): a payout request snapshots the sole ADMIN's wallet as its destination,
 * so an ADMIN's wallet change is refused while any request is PENDING. Call it after the users
 * UPDATE in the same transaction: under READ COMMITTED this statement sees a request committed while
 * the row lock was awaited. Throwing rolls the UPDATE back.
 */
export async function assertAdminWalletUnlocked(
  tx: DrizzleTx,
  before: WalletOwnerRow | undefined,
  nextWallet: string | null,
): Promise<void> {
  if (before?.role !== 'ADMIN' || !usdtWalletChanged(before.walletUsdtErc20, nextWallet)) return
  const [pending] = await tx
    .select({ id: payoutRequests.id })
    .from(payoutRequests)
    .where(eq(payoutRequests.status, 'PENDING'))
    .limit(1)
  if (pending) throw apiError('FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT', HttpStatus.CONFLICT)
}

/**
 * A write of the role SENIOR (owner decision 2026-12-19): refused when the user becomes one while on
 * more than one regular team. Every team join of a non-SENIOR holds `FOR SHARE` on the user's row
 * (`lockUserRowsFirst`), so this lock waits for it and the count below sees its row, or the join waits
 * and then reads the new role. It is the lock the UPDATE takes next anyway. The role read under it must
 * be the one `existing` had, for every actor: a user who stopped being a SENIOR meanwhile would
 * otherwise skip the count.
 */
async function assertMayBecomeSenior(
  tx: DrizzleTx,
  id: string,
  roleBefore: User['role'],
  role: User['role'] | undefined,
  strength: 'no key update' | 'update' = 'no key update',
): Promise<void> {
  if (role !== 'SENIOR') return
  const [locked] = await lockUserRowsFirst(tx, [[id, strength]])
  assertRoleUnchangedUnderLock(locked?.role, roleBefore)
  if (roleBefore !== 'SENIOR') await assertOnAtMostOneRegularTeam(tx, id)
}
