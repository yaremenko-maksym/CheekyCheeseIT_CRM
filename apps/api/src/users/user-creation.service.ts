import { HttpStatus, Logger } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import { isMonthlySalaryMissing, type Locale } from '@crm/shared'
import { apiError } from '../common/api-error'
import { errorName } from '../common/error-name'
import { assertAssignableManager, isAssignableManager } from '../common/manager-assign'
import type { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import { teamMembers, teams, userEmails, users, type User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import { addTeamMembers, lockJoinedTeam, lockJoiningUsers } from '../teams/team-members-write.util'
import type { TeamsService } from '../teams/teams.service'
import type { AuditLogService } from './audit-log.service'
import type { PersonalEmailInviteMailerService } from './personal-email-invite-mailer.service'
import { assertSeniorOnlyRoles, assertSeniorRoleFloor } from './role-guards.util'
import { joinJuniorProject } from './junior-project.util'
import { assertManagerMayCreate } from './manager-create.util'
import { lockWriteActor } from './manager-user-writes'
import { assertTeamStaffRoles } from './team-staff.util'
import { buildCreateUserInsertValues } from './user-insert.util'
import { lockTiesOf } from './archive-scope-lock.util'

type AppRole = 'ADMIN' | 'SENIOR' | 'JUNIOR' | 'HR' | 'DROP' | 'MANAGER'

export interface CreateUserInput {
  email: string
  /** §4.4 — optional personal address, ADMIN-entered at creation only. */
  personalEmail?: string | null
  displayName: string
  role: AppRole
  telegram?: string | null
  phone?: string | null
  avatarUrl?: string | null
  techStack?: string[] | null
  /** Senior roles PR 2: optional, SENIOR only. */
  technicalRoles?: string[] | undefined
  seniorSharePercent?: number
  /** Owner 2026-12-09: a MANAGER's share of net profit, 1-100; required for MANAGER, refused otherwise. */
  managerSharePercent?: number | undefined
  monthlySalary?: number | null
  salaryCurrency?: 'USDT' | 'USD' | 'EUR' | 'UAH'
  hrIds?: string[]
  projectId?: string | null
  paymentMethod?: 'USDT_ERC20' | 'BANK_UAH_FOP'
  walletUsdtErc20?: string | null
  walletUsdtLabel?: string | null
  bankUahRecipient?: string | null
  bankUahIban?: string | null
  bankUahRnokpp?: string | null
  bankUahBankName?: string | null
  /**
   * Legal full name (Cyrillic, order: Surname First Patronymic).
   * Used in MSA contract instead of displayName. Optional at creation time.
   */
  legalFullName?: string
  /** Ukrainian registration address (ФОП); the ADMIN and the MANAGER create path set it. */
  registrationAddress?: string | null
  /**
   * task-i18n-stage2 (Task 3) — interface language selected in the create
   * wizard's "Данные" step. Defaults to 'uk' below when omitted (matches
   * the DB column default).
   */
  locale?: Locale
  /**
   * Drop role - phase 1: senior-only opt-in. `CREATE_NEW` (default)
   * preserves the legacy auto-team flow. `JOIN_DROP_TEAM` skips auto-team
   * and attaches the new senior to an existing drop-team.
   */
  teamMode?: 'CREATE_NEW' | 'JOIN_DROP_TEAM'
  /** Required when `teamMode='JOIN_DROP_TEAM'`. */
  dropTeamId?: string
  /**
   * Manager-role design §5: the manager HR picks for the senior's new team (`CREATE_NEW` only;
   * an attached drop team keeps its own). Must name an active MANAGER.
   */
  teamManagerId?: string
  /**
   * MED-3 (security-review round 2, authz-hardening): identity of the
   * caller, used to scope `teamMode='JOIN_DROP_TEAM'` for an HR actor to a
   * drop-team they actually belong to (see the check below).
   *
   * LOW (security-review round 3, follow-up to #436): REQUIRED, not
   * optional. The scope check below only fires `if (data.actorRole ===
   * 'HR')` — an optional field that silently defaults to `undefined` lets
   * a *future* caller (a new controller endpoint, a script, a refactor
   * that drops the two lines) skip the check by simply forgetting to pass
   * it, with no signal anywhere that protection was lost. Making both
   * fields mandatory means a forgetful caller fails `tsc`, not authz.
   * Every current caller already supplies both (`UsersController.createUser`
   * from `CurrentUser()`; tests pass an explicit `actorRole: 'ADMIN'` stub).
   */
  actorRole: AppRole
  actorId: string
  /** The ADMIN behind an impersonated session; the key is required for the reason above. */
  impersonatorId: string | undefined
}

/**
 * Helpers SHARED with other `UsersService` writers (`createDrop`, `adminUpdateUser`) or owned by
 * sibling collaborators. They stay implemented once on the facade and are passed in as bound
 * callbacks.
 */
export interface UserCreationHelpers {
  issuePersonalEmailInviteTx(tx: DrizzleTx, userEmailId: string): Promise<string>
  assertEmailAvailable(
    db: DatabaseService['db'] | DrizzleTx,
    email: string,
    excludeUserId?: string,
  ): Promise<void>
  writeUserEmailOrConflict<T>(write: () => Promise<T>): Promise<T>
  findByEmail(email: string): Promise<User | undefined>
}

/**
 * Regular (non-DROP) user creation, extracted from UsersService (behavior-preserving move).
 * WRITES `users`, `user_emails`, `teams`, `team_members`, `project_members`. Reached through
 * UsersService's lazy `userCreation` getter so prototype-built spec factories keep working; not a
 * Nest provider (its last constructor argument is a plain callback bag).
 */
/**
 * Owner 2026-12-09: a MANAGER is created with a share of net profit (1-100) and no salary; no other
 * role carries the share. `createUserSchema` refuses the same at the controller; this repeats it for
 * any caller that reaches the service without that parse (a NULL percent reads as "unknown" in finance).
 */
function assertManagerShareOnCreate(data: CreateUserInput): void {
  const share = data.managerSharePercent
  if (data.role !== 'MANAGER') {
    if (share !== undefined) throw apiError('MANAGER_SHARE_MANAGER_ONLY', HttpStatus.BAD_REQUEST)
    return
  }
  const pct = share ?? Number.NaN
  if (!Number.isInteger(pct) || pct < 1 || pct > 100)
    throw apiError('MANAGER_SHARE_REQUIRED', HttpStatus.BAD_REQUEST)
  if (data.monthlySalary != null) throw apiError('MANAGER_NO_SALARY', HttpStatus.BAD_REQUEST)
}

export class UserCreationService {
  private readonly logger = new Logger(UserCreationService.name)

  constructor(
    private db: DatabaseService,
    private teamsService: TeamsService,
    private auditLogService: AuditLogService,
    private inviteMailer: PersonalEmailInviteMailerService,
    private helpers: UserCreationHelpers,
  ) {}

  async createUser(data: CreateUserInput): Promise<User> {
    // ut-12: ADMIN creation is reserved to the seed pool — block here as a
    // defense-in-depth measure even if the controller / Roles guard let it slip.
    if (data.role === 'ADMIN') {
      throw apiError('ADMIN_CREATION_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
    // Drop role - phase 1: DROP must be created via `createDrop` (mandatory
    // team section). Reject here defensively in case a malformed request
    // reaches the legacy endpoint.
    if (data.role === 'DROP') {
      throw apiError('DROP_CREATE_VIA_DEDICATED_ENDPOINT', HttpStatus.BAD_REQUEST)
    }
    // Owner decision: every JUNIOR / HR has a monthly salary. The create schemas refuse it first;
    // this repeats it for any caller that reaches the service without that parse.
    if (isMonthlySalaryMissing(data.role, data.monthlySalary)) {
      throw apiError('MONTHLY_SALARY_REQUIRED', HttpStatus.BAD_REQUEST)
    }
    assertManagerShareOnCreate(data)
    // Allowlist on the ACTOR: the HR and MANAGER branches below narrow those actors, and any other
    // actor would be treated like ADMIN; a role this check does not name creates nobody.
    if (data.actorRole !== 'ADMIN' && data.actorRole !== 'HR' && data.actorRole !== 'MANAGER') {
      throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
    }
    // Manager-role plan PR 3 (design §5): before any read by email or write.
    if (data.actorRole === 'MANAGER') await assertManagerMayCreate(this.db, data.actorId, data)
    if (data.teamManagerId !== undefined) await assertAssignableManager(this.db, data.teamManagerId)
    if (data.teamMode === 'JOIN_DROP_TEAM') {
      if (data.role !== 'SENIOR') {
        throw apiError('JOIN_DROP_TEAM_SENIOR_ONLY', HttpStatus.BAD_REQUEST)
      }
      if (!data.dropTeamId) {
        throw apiError('DROP_TEAM_ID_REQUIRED', HttpStatus.BAD_REQUEST)
      }
      // MED-3 (security-review round 2): `TeamsService.addSeniorToDropTeam`
      // explicitly delegates RBAC to its caller (see that method's own
      // docblock) — without this check, an HR actor could attach the SENIOR
      // they are provisioning to ANY drop-team with a free senior slot, not
      // just their own, reaching into another team's payment routing. ADMIN
      // is exempt (full control, as everywhere else in this method).
      if (data.actorRole === 'HR') {
        // LOW (security-review round 3, follow-up to #436): `actorId` is a
        // required field now (see its docblock) — the `?? ''` fallback here
        // was dead code protecting against an `undefined` that can no
        // longer occur, and (worse) would have silently passed an empty
        // string to `isActiveMemberOfTeam` instead of failing loudly.
        const isMember = await this.teamsService.isActiveMemberOfTeam(data.dropTeamId, data.actorId)
        if (!isMember) {
          throw apiError('HR_JOIN_OWN_DROP_TEAM_ONLY', HttpStatus.FORBIDDEN)
        }
      }
    }
    assertSeniorRoleFloor(data.role, data.technicalRoles ?? null)
    assertSeniorOnlyRoles(data.role, data.technicalRoles)
    // SR-M-1 (security-review #990): the CREATE_NEW team's HR members are
    // validated BEFORE anything is written, so a rejection never leaves a
    // half-created senior behind.
    if (data.role === 'SENIOR' && data.teamMode !== 'JOIN_DROP_TEAM') {
      await this.assertTeamStaff(data)
    }
    const existing = await this.helpers.findByEmail(data.email)
    if (existing) throw apiError('USER_EMAIL_EXISTS', HttpStatus.CONFLICT)
    // §4.4: `users.email` uniqueness alone cannot see a PERSONAL row on
    // another user — check the whole `user_emails` table too, for both the
    // work address AND the optional personal one, BEFORE creating anything.
    await this.helpers.assertEmailAvailable(this.db.db, data.email)
    if (data.personalEmail) {
      await this.helpers.assertEmailAvailable(this.db.db, data.personalEmail)
    }

    // Build insert payload — only include payment columns when relevant so we
    // keep "no requisites" rows clean (null in DB rather than empty string).
    // Single source for the invitee's locale: the SAME const feeds the `users.locale`
    // column and the invite mail, so they cannot diverge by construction.
    const locale: Locale = data.locale ?? 'uk'
    // Design §5: the creator, from the session actor (never the payload) — "exclusively mine"
    // reads it for a user with no ties.
    const insertValues = { ...buildCreateUserInsertValues(data, locale), createdById: data.actorId }

    // security-review PR #623 (SR-M-1, MED): these three writes used to be
    // three separate statements with no transaction — a personalEmail long
    // enough to pass Zod's `.email()` (unbounded) but too long for the
    // column (255, same bound as `email`) died on the DB constraint AFTER
    // the `users` row already existed, leaving a half-created account an
    // admin could never attach a personal address to again (the field is
    // create-only). Wrapping in one transaction makes any write failure —
    // this one, a 23505 from `writeUserEmailOrConflict`, anything else —
    // roll back the whole creation instead of leaving a partial row.
    // task-user-emails-invite: set inside the transaction below when
    // `data.personalEmail` is present — read afterwards to send the invite
    // email OUTSIDE the transaction (a network call has no business holding
    // a DB transaction open, same reasoning `ContactService`'s send-after-
    // validate ordering already follows).
    let personalInviteToken: string | undefined

    const ownTeam = data.role === 'SENIOR' && data.teamMode !== 'JOIN_DROP_TEAM'
    const hrIds = ownTeam ? enrolledHrIds(data) : []
    const teamManagerId = ownTeam ? data.teamManagerId?.toLowerCase() : undefined

    const createRows = async (tx: DrizzleTx): Promise<User> => {
      // The actor, the chosen manager and the HRs in one id order, then the access checks again. The
      // project of a new junior is checked once more on its locked row by `joinJuniorProject`.
      // A join holds `share` on the HR: a MANAGER's exclusivity check needs a lock that waits for it.
      const hrLock = data.actorRole === 'MANAGER' ? 'no key update' : 'share'
      const staffLocks = [
        ...(teamManagerId ? [[teamManagerId, 'share'] as const] : []),
        ...hrIds.map((id) => [id, hrLock] as const),
      ]
      const staff = await lockWriteActor(
        tx,
        { id: data.actorId, role: data.actorRole, impersonatorId: data.impersonatorId },
        staffLocks,
      )
      if (data.teamMode === 'JOIN_DROP_TEAM' && data.dropTeamId) {
        await this.lockDropTeamToJoin(tx, data.dropTeamId, data)
      }
      if (data.actorRole === 'MANAGER') {
        // No team or project of an HR changes its manager, or returns, before the commit.
        await lockTiesOf(tx, data.hrIds ?? [])
        await assertManagerMayCreate({ db: tx }, data.actorId, data)
      }
      if (teamManagerId && !isAssignableManager(staff.find((user) => user.id === teamManagerId))) {
        throw apiError('MANAGER_ASSIGN_NOT_A_MANAGER', HttpStatus.BAD_REQUEST)
      }
      // PR #1690 (SR-L-3): the HRs `assertTeamStaff` read unlocked, re-checked under their row locks.
      // Archived meanwhile: refused before the first write.
      await lockJoiningUsers(tx, { HR: hrIds })
      // The checks above read before this transaction: of two creations with one email the second
      // fails on the unique index here.
      const [createdUser] = await this.helpers.writeUserEmailOrConflict(() =>
        tx.insert(users).values(insertValues).returning(),
      )
      if (!createdUser) throw new Error('Failed to create user')

      // §4.4: the WORK row is what login now actually reads (see
      // findLoginableUserByEmail) — without it this user could never sign in.
      // Already verified/loginable, mirroring the trust `users.email` carries
      // today.
      await this.helpers.writeUserEmailOrConflict(() =>
        tx.insert(userEmails).values({
          userId: createdUser.id,
          email: createdUser.email,
          kind: 'WORK',
          canLogin: true,
          verifiedAt: new Date(),
        }),
      )
      if (data.personalEmail) {
        // canLogin defaults false (column default) — a personal address is
        // NOT a login method until the invite-accept flow below issues a
        // token AND the holder actually accepts it
        // (UsersService.acceptPersonalEmailInvite).
        const personalRows = await this.helpers.writeUserEmailOrConflict(() =>
          tx
            .insert(userEmails)
            .values({ userId: createdUser.id, email: data.personalEmail!, kind: 'PERSONAL' })
            .returning(),
        )
        const personalRow = personalRows[0]
        if (personalRow) {
          personalInviteToken = await this.helpers.issuePersonalEmailInviteTx(tx, personalRow.id)
        }
      }
      // SR-L-3: the senior and his team commit together, so a refused team leaves no senior behind.
      if (data.role === 'SENIOR') await this.joinSeniorTeam(tx, createdUser.id, data, hrIds)
      // Likewise the junior and his project: a refused membership leaves no junior behind.
      if (data.role === 'JUNIOR' && data.projectId) {
        const actor = { id: data.actorId, role: data.actorRole }
        await joinJuniorProject(tx, createdUser.id, data.projectId, actor)
      }
      // The first audit record commits with the user, as in `DropCreationService.createDrop`. It always
      // has changes, so record() won't skip it.
      await this.auditLogService.record(
        {
          actorId: data.impersonatorId ?? data.actorId,
          targetId: createdUser.id,
          action: 'profile_created',
          changes: {
            displayName: { before: null, after: createdUser.displayName },
            role: { before: null, after: createdUser.role },
            // A MANAGER's share is set at creation, so the first trail entry carries it.
            ...(createdUser.role === 'MANAGER' && {
              managerSharePercent: { before: null, after: createdUser.managerSharePercent },
            }),
          },
        },
        tx,
      )
      return createdUser
    }
    const created = await withDeadlockRetry(() => this.db.db.transaction(createRows))

    // task-user-emails-invite: best-effort, AFTER the transaction has
    // committed — see PersonalEmailInviteMailerService's doc for why a
    // delivery failure here must never fail user creation (the row + token
    // already exist; "resend invite" is the recovery path).
    if (data.personalEmail && personalInviteToken) {
      try {
        await this.inviteMailer.sendInvite({
          to: data.personalEmail,
          displayName: data.displayName,
          rawToken: personalInviteToken,
          // The INVITEE's locale — the same const as the inserted `users.locale` column; never the admin's.
          locale,
        })
      } catch (err) {
        this.logger.error(`invite mail of user ${created.id} failed: ${errorName(err)}`)
      }
    }

    return created
  }

  /**
   * The drop team a new SENIOR joins, in the strength `addSeniorToDropTeam` takes on it, so its
   * manager and its members hold until the commit. An HR actor must still be one of them.
   */
  private async lockDropTeamToJoin(
    tx: DrizzleTx,
    teamId: string,
    actor: Pick<CreateUserInput, 'actorId' | 'actorRole'>,
  ): Promise<void> {
    await lockJoinedTeam(tx, teamId, 'no key update')
    if (actor.actorRole !== 'HR') return
    const [membership] = await tx
      .select()
      .from(teamMembers)
      .where(
        and(
          eq(teamMembers.teamId, teamId),
          eq(teamMembers.userId, actor.actorId),
          isNull(teamMembers.leftAt),
        ),
      )
      .for('share')
    if (!membership) throw apiError('HR_JOIN_OWN_DROP_TEAM_ONLY', HttpStatus.FORBIDDEN)
  }

  /** The new SENIOR's team, in the transaction that creates him: the drop team asked for, or his own. */
  private async joinSeniorTeam(
    tx: DrizzleTx,
    seniorId: string,
    data: CreateUserInput,
    hrIds: readonly string[],
  ): Promise<void> {
    if (data.teamMode === 'JOIN_DROP_TEAM' && data.dropTeamId) {
      // Drop role - phase 1: skip auto-team creation. Attach the new
      // SENIOR to the requested drop-team. `addSeniorToDropTeam` enforces
      // type+empty-slot+other-team checks; surfaces clear 400 on conflict.
      await this.teamsService.addSeniorToDropTeam(data.dropTeamId, seniorId, tx)
      return
    }
    // Default `CREATE_NEW` path.
    const [team] = await tx
      .insert(teams)
      // Design §5: a team created with a senior by a MANAGER is his; HR may pick any manager.
      .values({
        name: `Команда ${data.displayName}`,
        managerId: data.actorRole === 'MANAGER' ? data.actorId : (data.teamManagerId ?? null),
      })
      .returning()
    if (!team) return
    await addTeamMembers(
      tx,
      [seniorId, ...hrIds].map((userId) => ({ teamId: team.id, userId })),
    )
    // r5 4.6 S5: the memberships and the senior's roster dirty row commit together.
    await markSeniorDirty(tx, seniorId, 'senior.team')
  }

  /**
   * SR-M-1: who may be enrolled into a NEW senior's team.
   * - Every enrolled HR (see `enrolledHrIds`) must be an existing user with role HR.
   *   Universal: ADMIN and HR alike.
   * - HR actor only: `hrIds` may contain nobody but the acting HR (403 HR_TEAM_SELF_ONLY).
   *   ADMIN keeps free choice among valid-role users.
   */
  private async assertTeamStaff(data: CreateUserInput): Promise<void> {
    // The request accepts an uppercase uuid; the session id is lowercase.
    if (
      data.actorRole === 'HR' &&
      (data.hrIds ?? []).some((id) => id.toLowerCase() !== data.actorId)
    ) {
      throw apiError('HR_TEAM_SELF_ONLY', HttpStatus.FORBIDDEN)
    }
    await assertTeamStaffRoles(this.db.db, enrolledHrIds(data))
  }
}

/**
 * SR-M-1: the HR members a new senior's team is created with. An HR actor always
 * enrols exactly themselves (whatever `hrIds` said — `assertTeamStaff` has already
 * rejected anyone else); anyone else gets the requested list, de-duplicated.
 */
function enrolledHrIds(data: CreateUserInput): string[] {
  return data.actorRole === 'HR'
    ? [data.actorId]
    : [...new Set((data.hrIds ?? []).map((id) => id.toLowerCase()))]
}
