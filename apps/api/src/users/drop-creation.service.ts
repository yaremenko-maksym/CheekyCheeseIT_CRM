import { HttpStatus } from '@nestjs/common'
import type { Locale, SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import { userEmails, users, type User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import type { TeamAuditLogService } from '../teams/team-audit-log.service'
import type { TeamsService } from '../teams/teams.service'
import type { AuditLogService } from './audit-log.service'
import { assertHrsExclusivelyMine } from './manager-create.util'
import { lockWriteActor } from './manager-user-writes'
import { buildDropInsertValues } from './user-insert.util'
import { lockTiesOf } from './archive-scope-lock.util'

export interface CreateDropInput {
  email: string
  displayName: string
  telegram?: string | null
  phone?: string | null
  avatarUrl?: string | null
  techStack?: string[] | null
  dropSharePercent?: number
  paymentMethod?: 'USDT_ERC20' | 'BANK_UAH_FOP'
  walletUsdtErc20?: string | null
  walletUsdtLabel?: string | null
  bankUahRecipient?: string | null
  bankUahIban?: string | null
  bankUahRnokpp?: string | null
  bankUahBankName?: string | null
  /**
   * Legal full name (Cyrillic ФИО) for the drop's MSA contract. Required
   * at the schema/UI boundary; persisted here so it isn't lost.
   */
  legalFullName?: string | null
  /** Ukrainian registration address (ФОП) — optional; persisted when set. */
  registrationAddress?: string | null
  /** Interface language; the column default (`uk`) when omitted. */
  locale?: Locale
  hrIds: string[]
}

/**
 * Email helpers SHARED with `UsersService.createUser`. They stay implemented
 * once on the facade and are passed in as bound callbacks, so both writers
 * keep using the single implementation.
 */
export interface DropCreationEmailHelpers {
  assertEmailAvailable(
    db: DatabaseService['db'] | DrizzleTx,
    email: string,
    excludeUserId?: string,
  ): Promise<void>
  writeUserEmailOrConflict<T>(write: () => Promise<T>): Promise<T>
  findByEmail(email: string): Promise<User | undefined>
}

/**
 * DROP-user creation, extracted from UsersService (behavior-preserving move).
 * WRITES `users` and `user_emails`. Reached through UsersService's lazy
 * `dropCreation` getter so prototype-built spec factories keep working; not a
 * Nest provider (its last constructor argument is a plain callback bag).
 */
export class DropCreationService {
  constructor(
    private db: DatabaseService,
    private auditLogService: AuditLogService,
    private teamAuditLogService: TeamAuditLogService,
    private teamsService: TeamsService,
    private emailHelpers: DropCreationEmailHelpers,
  ) {}

  /**
   * Create a DROP user atomically with its mandatory drop-team.
   * RBAC: ADMIN, or a MANAGER (manager-role plan PR 3, design §5) whose every HR is exclusively
   * his; the role is enforced in the controller layer too (defensive guard here). A MANAGER's drop
   * records him as `createdById` and its team as his (`teams.managerId`); the controller strips the
   * payout requisites from his payload.
   *
   * Returns the created user + the team id so the UI can navigate to it.
   */
  async createDrop(
    data: CreateDropInput,
    actor: SessionUser,
  ): Promise<{ user: User; teamId: string }> {
    if (actor.role !== 'ADMIN' && actor.role !== 'MANAGER') {
      throw apiError('DROP_CREATE_ADMIN_ONLY', HttpStatus.FORBIDDEN)
    }
    const managerId = actor.role === 'MANAGER' ? actor.id : null
    // security-review round 2 (authz-hardening): attribute audit rows below
    // to the REAL operator under impersonation, not the impersonated
    // target — see sessionUserSchema.impersonatorId's doc for the full
    // rationale. This endpoint is @Roles('ADMIN'), so in practice
    // `impersonatorId` can only be set here if impersonation semantics
    // ever change to allow it (RolesGuard checks the TARGET's role during
    // impersonation, currently blocking this route) — kept in sync
    // defensively rather than left to silently drift.
    const effectiveActorId = actor.impersonatorId ?? actor.id
    if (data.hrIds.length < 1) {
      throw apiError('HR_REQUIRED_MINIMUM_ONE', HttpStatus.BAD_REQUEST)
    }
    // Before the email lookup, so a 409 cannot answer ahead of the scope 403.
    if (managerId) await assertHrsExclusivelyMine(this.db, managerId, data.hrIds)
    const existing = await this.emailHelpers.findByEmail(data.email)
    if (existing) throw apiError('USER_EMAIL_EXISTS', HttpStatus.CONFLICT)
    // §4.4 — see createUser's identical check for the full rationale.
    await this.emailHelpers.assertEmailAvailable(this.db.db, data.email)

    const createRows = async (tx: DrizzleTx): Promise<{ user: User; teamId: string }> => {
      // The actor and the HRs before the first write, then the HRs' ties again: `createDropTeam`
      // checks the HRs' role and archive state, not whose they are.
      // A join holds `share` on the HR: a MANAGER's exclusivity check needs a lock that waits for it.
      const hrLock = managerId ? 'no key update' : 'share'
      const hrLocks = data.hrIds.map((id) => [id, hrLock] as const)
      await lockWriteActor(tx, actor, hrLocks, 'DROP_CREATE_ADMIN_ONLY')
      if (managerId) {
        // No team or project of an HR changes its manager, or returns, before the commit.
        await lockTiesOf(tx, data.hrIds)
        await assertHrsExclusivelyMine({ db: tx }, managerId, data.hrIds)
      }

      const insertValues = buildDropInsertValues(data)
      if (managerId) insertValues.createdById = managerId

      const rows = await this.emailHelpers.writeUserEmailOrConflict(() =>
        tx.insert(users).values(insertValues).returning(),
      )
      const created = rows[0]
      if (!created) throw new Error('Failed to create drop user')

      // §4.4 — see createUser's identical insert for the full rationale.
      // writeUserEmailOrConflict: SR-M-2 — same 23505-to-409 conversion as
      // every other user_emails write.
      await this.emailHelpers.writeUserEmailOrConflict(() =>
        tx.insert(userEmails).values({
          userId: created.id,
          email: created.email,
          kind: 'WORK',
          canLogin: true,
          verifiedAt: new Date(),
        }),
      )

      await this.auditLogService.record(
        {
          actorId: effectiveActorId,
          targetId: created.id,
          action: 'profile_created',
          changes: {
            displayName: { before: null, after: created.displayName },
            role: { before: null, after: created.role },
          },
        },
        tx,
      )

      const team = await this.teamsService.createDropTeam(created.id, data.hrIds, tx, managerId)
      await this.teamAuditLogService.record(
        {
          actorId: effectiveActorId,
          targetId: team.id,
          action: 'team_created',
          changes: { name: { before: null, after: team.name } },
        },
        tx,
      )

      return { user: created, teamId: team.id }
    }
    return withDeadlockRetry(() => this.db.db.transaction(createRows))
  }
}
