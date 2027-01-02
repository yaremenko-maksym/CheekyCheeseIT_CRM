import { ForbiddenException, HttpStatus, Inject, Injectable, forwardRef } from '@nestjs/common'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import type { ArchiveImpact, ArchivePendingTransaction, SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
import { teams, transactions, users, type User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { TeamsService } from '../teams/teams.service'
import { ProjectAuditLogService } from '../projects/project-audit-log.service'
import { AuditLogService } from './audit-log.service'
import { SeniorShareChangeService } from './senior-share-change.service'
import { loadUserById } from './user-read.util'
import { managerSnapshotScope } from '../finance/manager-money-scope.util'
import { lockArchiveScope, lockTeamsOf } from './archive-scope-lock.util'
import {
  assertArchiveCascadeInScope,
  assertUnarchiveCascadeInScope,
  lockWriteActor,
  type WriteActor,
} from './manager-user-writes'
import { pairRestoreTeam } from './team-lookup.util'
import {
  archiveSeniorPair,
  closeJuniorProjectMemberships,
  closeStaffTeamMemberships,
  leaveOtherTeamsOfDrop,
  type ArchiveCascadeDeps,
} from './user-archive-cascade.util'
import { buildArchiveImpact } from './user-archive-impact.util'
import { withDeadlockRetry } from '../database/pg-errors'

/** ADMIN cannot archive another ADMIN. */
function assertNotAnotherAdmin(user: Pick<User, 'id' | 'role'>, actorId: string | null): void {
  if (user.role === 'ADMIN' && actorId !== null && user.id !== actorId) {
    throw apiError('CANNOT_ARCHIVE_ANOTHER_ADMIN', HttpStatus.FORBIDDEN)
  }
}

@Injectable()
export class UserArchiveService {
  constructor(
    private db: DatabaseService,
    @Inject(forwardRef(() => TeamAuditLogService))
    private teamAuditLogService: TeamAuditLogService,
    @Inject(forwardRef(() => ProjectAuditLogService))
    private projectAuditLogService: ProjectAuditLogService,
    private auditLogService: AuditLogService,
    @Inject(forwardRef(() => TeamsService))
    private teamsService: TeamsService,
    private seniorShare: SeniorShareChangeService,
  ) {}

  private get cascadeDeps(): ArchiveCascadeDeps {
    return {
      teamAudit: this.teamAuditLogService,
      projectAudit: this.projectAuditLogService,
      seniorShare: this.seniorShare,
    }
  }

  /**
   * Soft-archive a user with role-specific cascade:
   *  - SENIOR: paired with their team — archives his regular team + his active projects. No
   *    membership is closed: HR on the team and JUNIORs on the projects stay open (AC7/AC9 note in
   *    `archiveSeniorPair`), and readers drop archived seniors by `notArchived` predicates
   *    (e.g. `getBoardSeniors`), not by a closed membership.
   *  - HR / MANAGER: closes (leftAt) their own team memberships.
   *  - JUNIOR: closes (leftAt) their own project memberships; JUNIORs have no team_members rows.
   *  - ADMIN: just the user row.
   * Whatever the role, the pending share proposals end: the person's own and those of every project
   * they are the senior of.
   * A MANAGER's scope is checked under the lock of the person and of the teams an HR or a DROP
   * leaves, and again on the locked team and projects of a SENIOR, a DROP and a JUNIOR.
   * Audit log entries written to user_audit_log + team_audit_log + project_audit_log.
   * All mutations in one transaction — any throw rolls back the whole cascade.
   *
   * @param id user id
   * @param actorId the session user of the archive; the audit records name the operator behind it
   */
  async archive(id: string, actorId: string | null, actor: WriteActor): Promise<User> {
    // The access checks of the transaction below, here on an unlocked read: a refused actor locks
    // nobody. A user who is missing or archived already gets that answer below, as before.
    const target = await loadUserById(this.db.db, id)
    if (target && !target.archivedAt) {
      if (actor.role === 'MANAGER') await assertArchiveCascadeInScope(this.db, actor.id, id)
      assertNotAnotherAdmin(target, actorId)
    }
    return withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        // PR #1623 fix round 3: the cascade's audit rows reference the actor, who can be the senior
        // of a DROP project locked below. Global lock order: the users rows first, the person's with
        // them. Under impersonation the records and the cancelled proposals name the real operator.
        const operatorId = actor.impersonatorId ?? actorId
        await lockWriteActor(tx, actor, [[id, 'update']])
        // security-review PR #584 round 2 (MED-4): SELECT ... FOR UPDATE locks
        // this row for the lifetime of the transaction. Without it, two
        // concurrent archive requests for the same user both read
        // `archivedAt: null` under READ COMMITTED, both pass the check below,
        // and both run the cascade — duplicate audit-trail rows and
        // timestamp drift (no money moves, no privilege is gained, but the
        // audit trail lies about how many times this happened). The second
        // concurrent caller now blocks here until the first commits, then
        // re-reads `archivedAt` already set and hits the throw below instead.
        const user = await tx
          .select()
          .from(users)
          .where(eq(users.id, id))
          .for('update')
          .then((rows) => rows[0])
        if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
        if (user.archivedAt) throw apiError('USER_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)
        // Review round 1 on PR #1559 (CR-M-2): the MANAGER cascade gate, inside the tx under the lock.
        if (actor.role === 'MANAGER') {
          await lockArchiveScope(tx, id, user.role)
          await assertArchiveCascadeInScope({ db: tx }, actor.id, id)
        }
        // Defense-in-depth: ADMIN cannot archive another ADMIN. The controller
        // already blocks self-archive; this guard makes ADMINs mutually
        // indestructible regardless of how the endpoint is called.
        assertNotAnotherAdmin(user, actorId)

        const now = new Date()

        await tx.update(users).set({ archivedAt: now, updatedAt: now }).where(eq(users.id, id))
        // A SENIOR's team and a DROP's cascade are locked together with theirs, in the branches below.
        if (user.role !== 'SENIOR' && user.role !== 'DROP') {
          await this.seniorShare.cancelShareProposalsInTx(tx, id, operatorId)
        }

        const cascade = { id, actor, operatorId, now }
        if (user.role === 'SENIOR') {
          await archiveSeniorPair(tx, this.cascadeDeps, cascade)
        } else if (user.role === 'HR' || user.role === 'MANAGER') {
          await closeStaffTeamMemberships(tx, this.cascadeDeps, cascade, user.role)
        } else if (user.role === 'JUNIOR') {
          await closeJuniorProjectMemberships(tx, this.cascadeDeps, cascade)
        } else if (user.role === 'DROP') {
          // Drop role - phase 1: pair-archive drop + drop-team + drop-projects.
          // Active SENIOR (if any) is detached but NOT archived. Delegated to
          // TeamsService.archiveDropTeam inside the same transaction.
          const dropTeamId = await leaveOtherTeamsOfDrop(tx, this.cascadeDeps, cascade)
          if (dropTeamId) {
            // With the actor: a MANAGER's scope is checked again on the locked rows.
            await this.teamsService.archiveDropTeam(dropTeamId, tx, id, actor, operatorId)
            await this.teamAuditLogService.record(
              {
                actorId: operatorId,
                targetId: dropTeamId,
                action: 'team_archived',
                changes: { archivedAt: { before: null, after: now.toISOString() } },
              },
              tx,
            )
          } else {
            await this.seniorShare.cancelShareProposalsInTx(tx, id, operatorId)
          }
        }
        // ADMIN: no dependencies.
        // Review round 8 on PR #1559 (SPEC-R8-L-1): the dirty mark (advisory lock) after every team
        // write of the cascade, the order `enqueueDerivedDirty` documents.
        await markSeniorDirty(tx, id, 'senior.archive')

        // Final user_audit_log entry.
        await this.auditLogService.record(
          {
            actorId: operatorId,
            targetId: id,
            action: 'user_archived',
            changes: { archivedAt: { before: null, after: now.toISOString() } },
          },
          tx,
        )

        const updated = await tx
          .select()
          .from(users)
          .where(eq(users.id, id))
          .then((rows) => rows[0])
        // Stryker disable next-line ConditionalExpression: task-i18n-stage4-task1
        // mutation-gate finding — provably unreachable, not merely untested.
        // The guard at the top of this same transaction (`if (!user) throw ...`,
        // under a `FOR UPDATE` lock) already confirmed this row exists, and the
        // `tx.update(users)...` a few lines up wrote to that same locked row and
        // has not committed. No peer transaction can delete a row this one
        // holds locked, and this method issues no DELETE of its own, so between
        // that write and this re-read the row cannot have vanished — a unit
        // mock could only "kill" this mutant by asserting a scenario Postgres
        // itself rules out.
        if (!updated) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
        return updated
      }),
    )
  }

  /**
   * Restore an archived user. A SENIOR or a DROP comes back together with his team —
   * projects remain archived; HR/Acc team_members.leftAt is NOT restored.
   * For HR/Acc/Junior/Admin — only the user row is restored, memberships stay closed.
   * `expectedTeamId`: the team a team-side restore names; see `unarchivePairTx`.
   */
  async unarchive(
    id: string,
    actorId: string | null = null,
    actor: WriteActor | null = null,
    expectedTeamId?: string,
  ): Promise<User> {
    if (actor?.role === 'MANAGER' && (await loadUserById(this.db.db, id))) {
      await assertUnarchiveCascadeInScope(this.db, actor.id, id) // refused, he locks nobody
    }
    return withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        if (actor) await lockWriteActor(tx, actor, [[id, 'update']])
        await this.unarchivePairTx(tx, id, actorId, actor, expectedTeamId)
        // R9-M-1 / SPEC-R8-L-1: the dirty mark after every row write of the pair-unarchive (rows, then
        // the advisory lock). `unarchivePairTx` does not mark: its project-cascade caller writes more rows.
        await markSeniorDirty(tx, id, 'senior.unarchive')
        const updated = await tx
          .select()
          .from(users)
          .where(eq(users.id, id))
          .then((rows) => rows[0])
        // Stryker disable next-line ConditionalExpression: task-i18n-stage4-task1
        // mutation-gate finding — provably unreachable, not merely untested.
        // `unarchivePairTx` just above already confirmed this row exists (its
        // own `if (!user) throw ...`) and read it `FOR UPDATE` within this SAME
        // still-open transaction, a lock that holds until commit (the lock is
        // the reason, not a write: a live DROP whose team is archived gets no
        // update of his own row). No peer transaction can delete a row this
        // one holds locked, and neither this method nor `unarchivePairTx`
        // issues a DELETE, so between that read and this re-read the row
        // cannot have vanished — a unit mock could only "kill" this mutant by
        // asserting a scenario Postgres itself rules out.
        if (!updated) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
        return updated
      }),
    )
  }

  /**
   * Pair-unarchive primitive that runs ENTIRELY within the caller's transaction.
   * Used by:
   *   - `UsersService.unarchive()` — wraps this in its own tx
   *   - `ProjectsService.unarchive(cascade=true)` — passes its outer tx so the
   *     project unarchive + senior/team unarchive commit atomically (no nested
   *     transactions, no orphaned state if the outer flow throws).
   *
   * IMPORTANT: All mutations and audit log writes use the supplied `tx` — never
   * `this.db.db` — so rollback discards everything together. Caller is
   * responsible for opening the transaction. It does NOT mark the senior dirty: each caller does, after
   * its last row write (R9-M-1), so the advisory lock is never taken before a project row.
   *
   * With `expectedTeamId`, a pair whose team is another one is refused (PR #1798, CR-L-3): a restore
   * of an older archived team must not answer success and bring a different team back. `null` expects
   * a user without a team to restore.
   */
  async unarchivePairTx(
    tx: DrizzleTx,
    id: string,
    actorId: string | null = null,
    actor: WriteActor | null = null,
    expectedTeamId?: string | null,
  ): Promise<void> {
    // Review round 3 on PR #1559 (SO-R3-1): the row lock `archive()` takes, so two concurrent
    // unarchives of one user serialise and the second meets `archivedAt` already cleared.
    const user = await tx
      .select()
      .from(users)
      .where(eq(users.id, id))
      .for('update')
      .then((rows) => rows[0])
    if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    // The records name the real operator, the ADMIN behind an impersonation.
    const operatorId = actor?.impersonatorId ?? actorId
    // #1615 g3: a MANAGER brings back only a user whose team(s) are his, under the row lock.
    if (actor?.role === 'MANAGER') {
      // In the strength of the team restore below.
      await lockTeamsOf(tx, id, 'no key update')
      await assertUnarchiveCascadeInScope({ db: tx }, actor.id, id)
    }

    // Pair-unarchive: the team follows its paired user, found by his ACTIVE membership (it stays
    // active while he is archived; a row with `leftAt` is stale). SENIOR: his archived regular team,
    // never a drop team (review round 3 on PR #1559, SO-R2-3). DROP: his drop team, and
    // `dropTeamIdOf` answers a live one first, so he never ends up on two live ones.
    const team = await pairRestoreTeam(tx, user)
    const userArchivedAt = user.archivedAt
    const teamArchivedAt = team?.archivedAt
    // A drop restored before his team followed him is active on an archived team, and his archive
    // answers TEAM_ALREADY_ARCHIVED. For him the restore completes the pair.
    if (!userArchivedAt && !(user.role === 'DROP' && teamArchivedAt)) {
      throw apiError('USER_NOT_ARCHIVED', HttpStatus.BAD_REQUEST)
    }
    if (expectedTeamId !== undefined && (team?.id ?? null) !== expectedTeamId) {
      throw apiError('TEAM_RESTORES_ANOTHER_TEAM', HttpStatus.CONFLICT)
    }

    const now = new Date()

    if (userArchivedAt) {
      await tx.update(users).set({ archivedAt: null, updatedAt: now }).where(eq(users.id, id))
      await this.auditLogService.record(
        {
          actorId: operatorId,
          targetId: id,
          action: 'user_unarchived',
          changes: { archivedAt: { before: userArchivedAt.toISOString(), after: null } },
        },
        tx,
      )
    }

    if (team && teamArchivedAt) {
      await tx.update(teams).set({ archivedAt: null, updatedAt: now }).where(eq(teams.id, team.id))
      await this.teamAuditLogService.record(
        {
          actorId: operatorId,
          targetId: team.id,
          action: 'team_unarchived',
          changes: { archivedAt: { before: teamArchivedAt.toISOString(), after: null } },
        },
        tx,
      )
    }
    // Projects intentionally stay archived (admin re-unarchives them separately, with cascade if
    // needed: `ProjectsService.unarchive`). The archive never closed the HR memberships
    // (task-archive-pending-modal AC9); the senior a drop archive detached is added again by hand.
  }

  /**
   * task-archive-pending-modal (AC2). Earned-but-unpaid rows addressed to this
   * user that will survive the archive — scope matches AC1 exactly (SALARY /
   * SENIOR_INCOME / DROP_INCOME, `status='PENDING'`). Deliberately excludes
   * the `*_PENDING_PAYMENT` obligation rows — those were never blocked from an
   * archived receiver (AC4), so there is nothing new to warn about there.
   */
  private async getPendingTransactionsForArchiveWarning(
    userId: string,
    viewer: SessionUser,
  ): Promise<ArchivePendingTransaction[]> {
    const rows = await this.db.db
      .select({
        id: transactions.id,
        type: transactions.type,
        salaryMonth: transactions.salaryMonth,
        txDate: transactions.txDate,
        amount: transactions.amount,
        currency: transactions.currency,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.receiverId, userId),
          eq(transactions.status, 'PENDING'),
          inArray(transactions.type, ['SALARY', 'SENIOR_INCOME', 'DROP_INCOME']),
          isNull(transactions.deletedAt),
          // #1615 g3: a MANAGER sees only the money rows of his snapshot, as in every money read.
          viewer.role === 'MANAGER' ? managerSnapshotScope(viewer.id) : undefined,
        ),
      )
    return rows as ArchivePendingTransaction[]
  }

  /**
   * Returns the cascade impact summary the UI shows before the admin confirms archive.
   * Shape varies by role — see ArchiveImpact union in @crm/shared.
   */
  async getArchiveImpact(id: string, currentUser: SessionUser): Promise<ArchiveImpact> {
    // security-review PR #584 (round 2, MED-2): this payload now carries
    // salary/income sums (`pendingTransactions`) — mirror the inline RBAC
    // TeamsService/ProjectsService.getArchiveImpact already do, so
    // enforcement on the money-bearing path isn't single-point (controller
    // @Roles only).
    // #1615 g3 (owner 2026-12-10): a MANAGER previews where his archive would pass (DELETE's rule).
    if (currentUser.role !== 'ADMIN' && currentUser.role !== 'MANAGER')
      throw new ForbiddenException()
    if (currentUser.role === 'MANAGER') {
      await assertArchiveCascadeInScope(this.db, currentUser.id, id)
    }
    const user = await loadUserById(this.db.db, id)
    if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)

    const pendingTransactions = await this.getPendingTransactionsForArchiveWarning(id, currentUser)

    return buildArchiveImpact(this.db.db, user, pendingTransactions)
  }

  /**
   * Soft-archive a DROP user with the full cascade:
   *  - Drop-team → archived. Its HR stay members (task-archive-pending-modal AC9).
   *  - Drop-projects → archived. Their JUNIORs stay members too.
   *  - Active SENIOR (if any) → DETACHED from team_members but user row
   *    stays active. Becomes "teamless"; controller layer guards their
   *    sensitive endpoints (interviews → 403, projects → empty).
   *
   * Returns `{ archivedProjects }`.
   * RBAC: ADMIN, or a MANAGER whose cascade stays in his scope (checked in the controller, and again
   * here inside the transaction under the row lock: review round 1 on PR #1559, CR-M-2; and by
   * `archiveDropTeam` on the locked team and projects).
   */
  async archiveDrop(dropId: string, actor: SessionUser): Promise<{ archivedProjects: number }> {
    if (actor.role !== 'ADMIN' && actor.role !== 'MANAGER') {
      throw apiError('DROP_ARCHIVE_ADMIN_ONLY', HttpStatus.FORBIDDEN)
    }
    // security-review round 2 (authz-hardening) — see createDrop's identical
    // comment above for the full rationale.
    const effectiveActorId = actor.impersonatorId ?? actor.id
    // As in `archive`: refused, he locks nobody, and the answers about the drop's state stay below.
    if (actor.role === 'MANAGER') {
      const target = await loadUserById(this.db.db, dropId)
      if (target?.role === 'DROP' && !target.archivedAt) {
        await assertArchiveCascadeInScope(this.db, actor.id, dropId)
      }
    }
    return withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        // PR #1623 fix round 3: global lock order — the users rows of the actor and the drop before
        // its team and its projects (the actor can be the senior of one of them).
        await lockWriteActor(tx, actor, [[dropId, 'update']], 'DROP_ARCHIVE_ADMIN_ONLY')
        // security-review PR #584 round 2 (MED-4): same row-lock rationale as
        // `archive()` above — prevents two concurrent DELETE /users/drops/:id
        // calls on the same drop from both passing the archivedAt check and
        // both running archiveDropTeam's cascade.
        const user = await tx
          .select()
          .from(users)
          .where(eq(users.id, dropId))
          .for('update')
          .then((rows) => rows[0])
        if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
        if (user.role !== 'DROP') {
          throw apiError('METHOD_DROP_ONLY', HttpStatus.BAD_REQUEST)
        }
        if (user.archivedAt) throw apiError('DROP_ARCHIVED', HttpStatus.BAD_REQUEST)
        if (actor.role === 'MANAGER') {
          await lockArchiveScope(tx, dropId, 'DROP')
          await assertArchiveCascadeInScope({ db: tx }, actor.id, dropId)
        }

        const now = new Date()
        const dropTeamId = await leaveOtherTeamsOfDrop(tx, this.cascadeDeps, {
          id: dropId,
          operatorId: effectiveActorId,
          now,
        })

        let result = { archivedProjects: 0 }
        if (dropTeamId) {
          result = await this.teamsService.archiveDropTeam(
            dropTeamId,
            tx,
            dropId,
            actor,
            effectiveActorId,
          )
        } else {
          await this.seniorShare.cancelShareProposalsInTx(tx, dropId, effectiveActorId)
        }

        await tx.update(users).set({ archivedAt: now, updatedAt: now }).where(eq(users.id, dropId))

        await this.auditLogService.record(
          {
            actorId: effectiveActorId,
            targetId: dropId,
            action: 'user_archived',
            changes: { archivedAt: { before: null, after: now.toISOString() } },
          },
          tx,
        )

        return result
      }),
    )
  }
}
