import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { and, eq, isNull, ne } from 'drizzle-orm'
import type { Role, SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { asLockedUser } from '../common/as-locked-user'
import { lockUserRowsFirst } from '../common/lock-order'
import { lockSessionActor } from '../common/lock-session-actor'
import { RestartTransaction, withDeadlockRetry } from '../database/pg-errors'
import { projectMembers, teamMembers, teams, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import type { NotificationsService } from '../notifications/notifications.service'
import { isExclusivelyMine } from '../common/manager-scope'
import { lockTiesOf } from '../users/archive-scope-lock.util'
import { MEMBER_ROLES, assertManagerOwnsTeam, isHrOfTeam } from './team-access.util'
import type { TeamAuditLogService } from './team-audit-log.service'
import {
  addTeamMembers,
  assertCanJoinTeam,
  lockJoinedTeam,
  lockJoiningUsers,
  reactivateTeamMember,
} from './team-members-write.util'
import type { TeamsDb } from './team-membership-read.util'
import type { TeamWithMembers } from './team-mapping.util'
import { buildTeamMemberAddedNotifications } from './team-notifications.util'

/**
 * Collaborators the membership-mutation pair needs from `TeamsService`.
 * Passed per call so this util never injects anything and the Users<->Teams
 * forwardRef cycle is untouched.
 */
export interface TeamMembershipDeps {
  db: TeamsDb
  teamAuditLogService: Pick<TeamAuditLogService, 'record'>
  notifications: Pick<NotificationsService, 'emitInTx' | 'createManyInTx'>
}

/**
 * Who may be added as a member: every role membership grants access to, plus MANAGER (owner decision
 * 2026-11-29: ADMIN may add a MANAGER to a team; his row grants him no access, see `assertAccess`).
 * Derived, so the two sets cannot drift apart alone.
 */
export const MEMBER_TARGET_ROLES: ReadonlySet<string> = new Set<string>([
  ...MEMBER_ROLES,
  'MANAGER' satisfies Role,
])

export async function addTeamMember(
  deps: TeamMembershipDeps,
  teamId: string,
  rawUserId: string,
  currentUser: SessionUser,
) {
  // Backlog 501, SO-R9-M1: the request accepts an uppercase uuid, Postgres returns them lowercase.
  const userId = rawUserId.toLowerCase()
  const team = await loadWritableTeam(deps.db, teamId, currentUser)

  const user = await deps.db.query.users.findFirst({ where: eq(users.id, userId) })
  if (!user) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
  if (user.role === 'ADMIN') throw apiError('TEAM_ADMIN_CANNOT_BE_MEMBER', HttpStatus.BAD_REQUEST)
  // Allowlist: a role no set names (a retired one) is never added.
  if (!MEMBER_TARGET_ROLES.has(user.role))
    throw apiError('TEAM_ROLE_CANNOT_BE_MEMBER', HttpStatus.BAD_REQUEST)

  // SEC-02 (HIGH) addMember vector: HR adding an arbitrary SENIOR via
  // POST /teams/:id/members is the same BOLA class as the create() vector —
  // HR gains getHrScope-based scope over a senior they had no prior
  // relationship with. The legitimate way to assign a SENIOR to a team is
  // via POST /api/teams (create) or rotateSenior, both closed to an HR. So
  // an HR adds no SENIOR here either; HR may still add
  // JUNIOR / HR members (their established recruiting workflow).
  // A MANAGER may (design §5 "Add a user to a team"): the target must be exclusively his, below,
  // and on no other active team (`assertSeniorOnNoActiveTeam`, every caller).
  if (user.role === 'SENIOR' && currentUser.role !== 'ADMIN' && currentUser.role !== 'MANAGER') {
    throw apiError('TEAM_ADD_SENIOR_ADMIN_ONLY', HttpStatus.FORBIDDEN)
  }
  // Same BOLA class for a DROP: HR scope covers projects whose drop is an active
  // member of the HR's team (getHrScope), so a DROP added here would hand that HR
  // the drop's projects. Drop-teams are built by createDropTeam (ADMIN user flow).
  // A MANAGER may (owner 2026-12-01, OQ-7): only a drop exclusively his, checked below; no
  // one-active-team rule for a DROP, as for the ADMIN.
  if (user.role === 'DROP' && currentUser.role !== 'ADMIN' && currentUser.role !== 'MANAGER') {
    throw apiError('TEAM_ADD_DROP_ADMIN_ONLY', HttpStatus.FORBIDDEN)
  }
  // Owner decision 2026-11-29: only ADMIN adds a MANAGER to a team. His row grants him no access,
  // but who sits on a roster is still an ADMIN call, not an HR one.
  if (user.role === 'MANAGER' && currentUser.role !== 'ADMIN') {
    throw apiError('TEAM_ADD_MANAGER_ADMIN_ONLY', HttpStatus.FORBIDDEN)
  }
  // Design §5: a MANAGER adds only a user he created or who is already exclusively his.
  if (
    currentUser.role === 'MANAGER' &&
    !(await isExclusivelyMine({ db: deps.db }, currentUser.id, userId))
  ) {
    throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
  }
  // Backlog 503(b): after the 403 scope refusals, so an out-of-scope caller learns nothing about the
  // target's archived state. Covers the insert and the reactivation branch below; `guardAdd`
  // repeats it on the locked user row in both.
  assertCanJoinTeam(user)

  // Prevent adding a second SENIOR
  // MED-2 (security-review round 2, informational — consistency, not a
  // security fix): `leftAt === null` — without it a rotated-out senior's
  // stale row permanently blocks ever adding a new senior to this team
  // (conservative failure, not an access bug), even though the team is
  // legitimately senior-less after rotation. Brought in line with every
  // other SENIOR lookup in this file.
  if (user.role === 'SENIOR') {
    const senior = team.members.find((m) => m.user?.role === 'SENIOR' && m.leftAt === null)
    if (senior) throw seniorSeatTaken(senior.userId, userId)
    // Security review on PR 3 p2a: one regular team per SENIOR, for every actor. A senior who
    // leads his own team may also sit on a DROP team (main's behaviour of this path, used by the
    // drop-lifecycle flows), so a DROP target team and DROP memberships are not counted here.
    if (team.type !== 'DROP') {
      await assertSeniorOnNoActiveTeam(deps.db, userId, { regularTeamsOnly: true })
    }
  }

  // Prevent adding a JUNIOR who has an active project
  // Backlog 406: one bounded lookup, not a load of every project with its members.
  if (user.role === 'JUNIOR') await assertJuniorHasNoActiveProject(deps.db, userId)

  // Re-add semantics after the soft-delete change to removeMember: a removed
  // member leaves a soft-deleted row (leftAt != null). Reject only ACTIVE
  // duplicates; reactivate a soft-deleted row instead of inserting a second
  // one (mirrors UsersService.upsertTeamMemberTx). Without this, re-adding a
  // previously removed member would 400 ("User is already a member").
  //
  // HIGH-1: reactivating a soft-deleted row is intentionally gated by the
  // SAME guard as the rest of this method (:611-613 role check + :619-621
  // isHrOfTeam, now leftAt-filtered) — only ADMIN or an ACTIVE HR of THIS
  // team can ever reach this line. A removed HR calling addMember on
  // themselves (the attack chain this fix closes) is rejected by the
  // isHrOfTeam check above and never gets here.
  const existing = await deps.db.query.teamMembers.findFirst({
    where: and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)),
  })
  // task-notification-types-producers (позиция 6). Членство и уведомления о
  // нём — ОДНА транзакция: «уведомление о несостоявшемся событии
  // недопустимо», и здесь это не дисциплина, а свойство — откатилось
  // членство, откатились и записи.
  //
  // Обе ветки ниже — свежая вставка и возврат ранее удалённого участника —
  // одинаковы с точки зрения человека: его добавили в команду. Раньше ветка
  // реактивации отличалась только `return`, и уведомление, дописанное лишь в
  // конец метода, тихо пропустило бы половину случаев.
  const notifyInput = {
    teamId,
    teamName: team.name,
    addedUserId: userId,
    addedUserRole: user.role,
    addedUserName: user.displayName,
    currentUser,
  }

  // SR-H-2 (security-review круг 2): путь производителя целиком — во
  // ВЛОЖЕННОЙ транзакции (SAVEPOINT), включая отбор получателей. Отбор
  // переехал ВНУТРЬ по той же причине: пока он стоял до транзакции, его
  // падение отменяло само членство — то есть уведомление имело вето над
  // событием ещё до того, как событие случилось.
  // Review round 3 on PR #1559 (SO-R2-1/2, SR-L-3): the drop guard runs first in either write.
  // Round 6 (SO-R5-1/2): so do the MANAGER checks, on every add of his, under the same two locks.
  // SR-R11-M-1: on a DROP team the notification insert takes KEY SHARE on the team's DROP user row,
  // which drop archive locks first, then the team row. So every other add to a DROP team locks
  // that drop row up front, before the team row and the membership insert. A DROP joining a DROP team
  // locks itself in `assertDropTeamSlot`.
  // Round 12 (SO-R12-F-1), reworded for R13-SR-L-1: the ADMIN/HR DROP-team add takes no FOR UPDATE
  // on the team row, only `lockJoinedTeam` (PR #1690 SR-L-5), on both branches, to repeat the
  // archived-team refusal and, for a SENIOR, the one-senior refusal. On a DROP team
  // the add serialises on the drop's user row, which the archive locks first too.
  // PR #1690 (SR-L-1): every path locks the added user's row first and repeats the archived refusal
  // under that lock: the first two guards on their own FOR UPDATE read, the rest `lockJoiningUsers`.
  // The guards below lock users one by one, so one ascending pass takes them all first, each in the
  // strength its guard uses, together with the session user, whose role is decided there.
  // An HR or a MANAGER holds the team row in a lock that the archive of the team's senior waits for,
  // and that archive holds the senior's row, which the notification insert needs. So these adds take
  // the senior here too, in the strength of that insert.
  const onDropTeam = team.type === 'DROP'
  const dropIds = team.members
    .filter((m) => onDropTeam && m.leftAt === null && m.user?.role === 'DROP')
    .map((m) => m.userId)
  const seniorIds = team.members
    .filter((m) => currentUser.role !== 'ADMIN' && m.leftAt === null && m.user?.role === 'SENIOR')
    .map((m) => m.userId)
  const joinLock =
    currentUser.role === 'MANAGER' || (user.role === 'DROP' && onDropTeam)
      ? 'update'
      : user.role === 'SENIOR'
        ? 'no key update'
        : 'share'
  /** Returns the active members as the transaction sees them under the team lock. */
  const guardAdd = async (tx: DrizzleTx): Promise<TeamWithMembers['members']> => {
    await lockSessionActor(
      tx,
      currentUser,
      [
        ...dropIds.map((id) => [id, 'update'] as const),
        ...seniorIds.map((id) => [id, 'key share'] as const),
        [userId, joinLock],
      ],
      ['ADMIN', 'HR', 'MANAGER'],
    )
    if (user.role === 'DROP' && onDropTeam) {
      await assertDropTeamSlot(tx, teamId, userId, currentUser)
    } else if (currentUser.role === 'MANAGER') {
      await assertManagerAddUnderLock(tx, teamId, userId, user.role, currentUser, onDropTeam)
    } else {
      await lockJoiningUsers(tx, { [user.role]: [userId] })
      if (onDropTeam) await lockDropOfTeam(tx, teamId)
      if (user.role === 'SENIOR') {
        await lockJoinedTeam(tx, teamId, 'no key update')
        await assertTeamHasNoActiveSenior(tx, teamId, userId)
        // SR-H-2: the check made above, binding here under the senior's row lock.
        if (!onDropTeam) await assertSeniorOnNoActiveTeam(tx, userId, { regularTeamsOnly: true })
      } else {
        await lockJoinedTeam(tx, teamId, currentUser.role === 'HR' ? 'share' : 'key share')
      }
      // The check made above, repeated under the junior's row lock, as a MANAGER add does.
      if (user.role === 'JUNIOR') await assertJuniorHasNoActiveProject(tx, userId)
    }
    // SR-H-1 and CR-L-1 of #1716: read after the team lock, which an edit of the HR list and a
    // removal hold until they commit. An HR removed while this add waited or before its retry is
    // refused as in `loadWritableTeam`, and nobody who left is told.
    const members = await tx.query.teamMembers.findMany({
      where: and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt)),
      with: { user: true },
    })
    if (currentUser.role === 'HR' && !isHrOfTeam({ members }, currentUser.id)) {
      throw new ForbiddenException()
    }
    return members
  }
  const notify = async (tx: DrizzleTx, members: TeamWithMembers['members']): Promise<void> => {
    await deps.notifications.emitInTx(tx, async (sp) => {
      const rows = buildTeamMemberAddedNotifications({ ...notifyInput, members })
      await deps.notifications.createManyInTx(sp, rows)
    })
  }

  if (existing?.leftAt === null) {
    throw apiError('TEAM_USER_ALREADY_MEMBER', HttpStatus.BAD_REQUEST)
  }

  // SR-L-2 / SR-L-3 of #1710: the notification insert locks each recipient's user row after the team
  // row, the edit and the archive of a recipient lock them the other way round.
  await withDeadlockRetry(() =>
    deps.db.transaction(async (tx) => {
      const members = await guardAdd(tx)
      if (!existing) {
        await addTeamMembers(tx, [{ teamId, userId }])
      } else if (!(await reactivateTeamMember(tx, existing.id))) {
        // Another add brought him back since `existing` was read, and that one told everyone.
        throw apiError('TEAM_USER_ALREADY_MEMBER', HttpStatus.BAD_REQUEST)
      }
      // SR-R10-M-1: the advisory lock (dirty mark) after the notification insert, which locks each
      // recipient's user row. Rows first, then the lock, as `enqueueDerivedDirty` documents.
      await notify(tx, members)
      await markSeniorDirty(tx, userId, 'senior.team')
    }),
  )
}

/**
 * Review round 2 on PR #1559 (SO-1), narrowed in round 3 (SO-R2-1/2, SR-L-3). A DROP team holds one
 * active drop: its archive cascade resolves "the" drop of the team, so a second one would be archived
 * with the first, out of the archiving actor's scope. A drop sits on one live DROP team. A regular
 * team (his manager's, owner OQ-7) takes any number of drops. Runs inside the write's transaction
 * after a row lock on the drop's user row, then on the team (round 4, CR4-L-1 / SR-R4-L-1): two
 * concurrent adds of one drop, to one team or two, serialise, and so does a role change of the drop
 * (its gate locks the same user row). Every path that takes both locks takes them user row first,
 * then team row: `archive` / `archiveDrop`, and the DROP branch of `TeamsService.archive`
 * (`archiveDropTeam`, round 5, SO-R4-3 / SR-R5-L-1). A second row of the same drop counts too: a
 * concurrent duplicate add is refused, not inserted twice.
 *
 * Round 5 (SO-R4-2, SR-R5-L-2): the checks made before the transaction are re-made on the rows read
 * under the locks: the user is still a DROP and not archived, the team is not archived, and a
 * MANAGER still owns it and the drop is still exclusively his (round 6, SO-R5-1).
 */
async function assertDropTeamSlot(
  tx: DrizzleTx,
  teamId: string,
  dropId: string,
  currentUser: SessionUser,
): Promise<void> {
  const [locked] = await tx
    .select({ role: users.role, archivedAt: users.archivedAt })
    .from(users)
    .where(eq(users.id, dropId))
    .for('update')
  if (locked?.role !== 'DROP') throw apiError('USER_NOT_DROP', HttpStatus.BAD_REQUEST)
  if (locked.archivedAt) throw apiError('DROP_ARCHIVED', HttpStatus.BAD_REQUEST)
  const [lockedTeam] = await tx
    .select({ archivedAt: teams.archivedAt, managerId: teams.managerId })
    .from(teams)
    .where(eq(teams.id, teamId))
    .for('update')
  if (!lockedTeam) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)
  if (lockedTeam.archivedAt) throw apiError('TEAM_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)
  if (currentUser.role === 'MANAGER') await lockTiesOf(tx, [dropId])
  await assertManagerStillMayAdd(tx, lockedTeam, dropId, currentUser)
  const [drop] = await tx
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt), eq(users.role, 'DROP')))
    .limit(1)
  if (drop) throw apiError('TEAM_ALREADY_HAS_DROP', HttpStatus.BAD_REQUEST)
  const [otherTeam] = await tx
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(
      and(
        eq(teamMembers.userId, dropId),
        isNull(teamMembers.leftAt),
        eq(teams.type, 'DROP'),
        isNull(teams.archivedAt),
        ne(teamMembers.teamId, teamId),
      ),
    )
    .limit(1)
  if (otherTeam) throw apiError('TEAM_DROP_ON_OTHER_DROP_TEAM', HttpStatus.BAD_REQUEST)
}

/**
 * Review round 6 on PR #1559 (SO-R5-1/2): a MANAGER add that is not a drop on a DROP team takes the
 * same two locks as `assertDropTeamSlot`, in the same order (user row, then team row), and re-makes
 * the MANAGER checks on the team row read under the lock.
 *
 * Round 7: the user row read under the lock still has the role every check before the transaction
 * used (`roleBefore`), else 409 and the caller retries (CR7-L-1, as `assertRoleUnchangedUnderLock`).
 * A SENIOR added to a regular team is re-checked for another regular team (SO-R6-E1): two
 * concurrent adds of one senior to two teams serialise on his user row, so the second sees the first.
 * A JUNIOR is re-checked for an active project (SO-R6-F1), the gate made before the transaction.
 *
 * Round 8 (SO-R7-E1, CR8-M-1): the team's active members are re-read under the team lock, so two
 * concurrent adds to one team serialise: a second SENIOR and a second active row of the same user
 * are refused. That FOR UPDATE is taken on an add by two paths only: a MANAGER add (this function, any
 * user role) and a DROP joining a DROP team (`assertDropTeamSlot`, any actor). An ADMIN add of a
 * SENIOR takes NO KEY UPDATE and re-reads the team's active senior under it. An add of any other user
 * takes KEY SHARE by an ADMIN, SHARE by an HR (`lockJoinedTeam`), which two adds share: the members
 * read after it say who is told and whether the acting HR is still on the team, and a second active
 * row of one user is refused by the write itself, by the unique index or by `reactivateTeamMember`. A
 * JUNIOR is re-checked for an active project there too.
 */
async function assertManagerAddUnderLock(
  tx: DrizzleTx,
  teamId: string,
  userId: string,
  roleBefore: string,
  currentUser: SessionUser,
  onDropTeam: boolean,
): Promise<void> {
  const [locked] = await tx
    .select({ role: users.role, archivedAt: users.archivedAt })
    .from(users)
    .where(eq(users.id, userId))
    .for('update')
  if (!locked) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
  if (locked.role !== roleBefore) {
    throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.CONFLICT)
  }
  // Backlog 503(b): the archived refusal repeated on the locked row.
  assertCanJoinTeam(locked)
  // SR-R11-M-1: the added user's row, then the team's drop row, then the team row.
  if (onDropTeam) await lockDropOfTeam(tx, teamId)
  const [lockedTeam] = await tx
    .select({ archivedAt: teams.archivedAt, managerId: teams.managerId, type: teams.type })
    .from(teams)
    .where(eq(teams.id, teamId))
    .for('update')
  if (!lockedTeam) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)
  await lockTiesOf(tx, [userId])
  await assertManagerStillMayAdd(tx, lockedTeam, userId, currentUser)
  const active = await tx
    .select({ userId: teamMembers.userId, role: users.role })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt)))
  if (active.some((m) => m.userId === userId)) {
    throw apiError('TEAM_USER_ALREADY_MEMBER', HttpStatus.BAD_REQUEST)
  }
  if (locked.role === 'SENIOR' && active.some((m) => m.role === 'SENIOR')) {
    throw apiError('TEAM_ALREADY_HAS_SENIOR', HttpStatus.BAD_REQUEST)
  }
  if (locked.role === 'SENIOR' && lockedTeam.type !== 'DROP') {
    await assertSeniorOnNoActiveTeam(tx, userId, { regularTeamsOnly: true })
  }
  if (locked.role === 'JUNIOR') await assertJuniorHasNoActiveProject(tx, userId)
}

/** A JUNIOR sits on one project: refused when any `project_members` row of his is active. */
async function assertJuniorHasNoActiveProject(
  handle: TeamsDb | DrizzleTx,
  userId: string,
): Promise<void> {
  const [project] = await handle
    .select({ id: projectMembers.id })
    .from(projectMembers)
    .where(and(eq(projectMembers.userId, userId), isNull(projectMembers.leftAt)))
    .limit(1)
  if (project) throw apiError('JUNIOR_ALREADY_ON_ANOTHER_PROJECT', HttpStatus.BAD_REQUEST)
}

/**
 * Review round 11 on PR #1559 (SR-R11-M-1): lock the active DROP user row of a DROP team, the row
 * drop archive (`UserArchiveService.archive` / `archiveDrop`, then `archiveDropTeam`) locks before
 * the team row. Same order here: user rows, then the team row.
 */
async function lockDropOfTeam(tx: DrizzleTx, teamId: string): Promise<void> {
  await tx
    .select({ id: users.id })
    .from(users)
    .innerJoin(teamMembers, eq(teamMembers.userId, users.id))
    .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt), eq(users.role, 'DROP')))
    // Legacy data can hold two drops on one team: two adds lock them in one order.
    .orderBy(users.id)
    .for('update', { of: users })
}

/**
 * The MANAGER checks made before the transaction, made again under the locks: the team is a live one
 * of his, and the added user is still exclusively his (a tie to another senior or manager may have
 * appeared since; the caller holds those rows by `lockTiesOf`). No-op for every other actor. Also the
 * MANAGER gate of `TeamsService.rotateSenior` (#1615 group 4), on the team row it locks.
 */
export async function assertManagerStillMayAdd(
  tx: DrizzleTx,
  lockedTeam: { archivedAt: Date | null; managerId: string | null },
  userId: string,
  currentUser: SessionUser,
): Promise<void> {
  assertManagerOwnsTeam(lockedTeam, currentUser)
  if (
    currentUser.role === 'MANAGER' &&
    !(await isExclusivelyMine({ db: tx }, currentUser.id, userId))
  ) {
    throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
  }
}

export async function removeTeamMember(
  deps: TeamMembershipDeps,
  teamId: string,
  rawUserId: string,
  currentUser: SessionUser,
) {
  const userId = rawUserId.toLowerCase() // as in `addTeamMember`
  const actorId = currentUser.impersonatorId ?? currentUser.id
  const now = new Date()
  const assertMayRemove = async (tx: DrizzleTx, user: SessionUser, lock?: 'no key update') => {
    const team = await loadWritableTeam(tx, teamId, user, lock)

    // The `members` relation returns ALL rows including soft-deleted ones
    // (leftAt != null). Since removeMember now soft-deletes, every check below
    // must consider only ACTIVE members — otherwise a previously-removed row
    // would (a) be re-"found" as removable, and (b) inflate the HR
    // minimum-count guards.
    const activeMembers = team.members.filter((m) => m.leftAt === null)

    const memberToRemove = activeMembers.find((m) => m.userId === userId)
    if (!memberToRemove) throw apiError('TEAM_MEMBER_NOT_FOUND', HttpStatus.NOT_FOUND)

    const removedRole = memberToRemove.user?.role
    if (removedRole === 'SENIOR') {
      throw apiError('TEAM_CANNOT_REMOVE_SENIOR', HttpStatus.BAD_REQUEST)
    }

    // Owner decision 2026-11-29 (SR-M-1 / CR3-M-2): who sits on a roster as MANAGER is an ADMIN
    // call both ways — the mirror of the add gate (`TEAM_ADD_MANAGER_ADMIN_ONLY`), refused before
    // any write.
    if (removedRole === 'MANAGER' && user.role !== 'ADMIN') {
      throw apiError('TEAM_REMOVE_MANAGER_ADMIN_ONLY', HttpStatus.FORBIDDEN)
    }
    return { removedRole, hrs: activeMembers.filter((m) => m.user?.role === 'HR') }
  }
  // No lock until the request is known to be allowed (as in `rotateSenior`). Then the users (global
  // lock order), under `share`: the roles stay as read until the commit. They are the session user,
  // whose locked role decides from here on, the audit actor, the member, and the HRs of the team, whom
  // the minimum below counts. Then the team, which every change of its roster or its manager waits
  // for, and every check again.
  await withDeadlockRetry(() =>
    deps.db.transaction(async (tx) => {
      const seen = await assertMayRemove(tx, currentUser)
      const hrIds = seen.hrs.map((m) => m.userId)
      const lockedUsers = await lockUserRowsFirst(
        tx,
        [currentUser.id, actorId, userId, ...hrIds].map((id) => [id, 'share'] as const),
      )
      const operator = asLockedUser(currentUser, lockedUsers)
      const { removedRole, hrs } = await assertMayRemove(tx, operator, 'no key update')

      if (removedRole === 'HR') {
        // A user row is never locked after a team: an HR who came since the read above needs a new start.
        if (!hrs.every((m) => hrIds.includes(m.userId))) {
          throw new RestartTransaction('the HRs of the team changed while the removal waited')
        }
        if (hrs.length <= 1) {
          throw apiError('HR_REQUIRED_MINIMUM_ONE', HttpStatus.BAD_REQUEST)
        }
      }

      // Soft-delete the membership (set leftAt=now) instead of a physical DELETE,
      // so the row survives for audit/history — consistent with every other exit
      // path (archiveDropTeam, rotateSenior). A physical delete erased the
      // membership entirely and skipped the audit trail (pre-deploy MEDIUM).
      // The audit insert is part of the same transaction: a rollback discards both.
      const closed = await tx
        .update(teamMembers)
        .set({ leftAt: now })
        .where(
          and(
            eq(teamMembers.teamId, teamId),
            eq(teamMembers.userId, userId),
            isNull(teamMembers.leftAt),
          ),
        )
        .returning({ id: teamMembers.id })
      // Never an audit row without a closed membership.
      if (closed.length === 0) throw apiError('TEAM_MEMBER_NOT_FOUND', HttpStatus.NOT_FOUND)
      // security-review round 2 (authz-hardening): attribute to the real
      // operator under impersonation — see sessionUserSchema.impersonatorId's
      // doc for the full rationale.
      // No `markSeniorDirty`: a SENIOR is refused above, on a role that cannot change before the commit.
      await deps.teamAuditLogService.record(
        {
          actorId,
          targetId: teamId,
          action: 'team_member_removed',
          changes: {
            userId: { before: userId, after: null },
            role: { before: removedRole ?? null, after: null },
          },
        },
        tx,
      )
    }),
  )
}

/**
 * The actor gate shared by the membership pair and `TeamsService.update`: ADMIN; an active HR of the
 * team; or (manager-role plan PR 3, design §5) a MANAGER on a live team he manages. Loads the team
 * with its members. With `lock` the team row is locked first, so the answer holds until the commit:
 * the caller is in a transaction and has locked its `users` rows.
 */
export async function loadWritableTeam(
  handle: TeamsDb | DrizzleTx,
  teamId: string,
  currentUser: SessionUser,
  lock?: 'no key update',
) {
  if (currentUser.role !== 'ADMIN' && currentUser.role !== 'HR' && currentUser.role !== 'MANAGER') {
    throw new ForbiddenException()
  }

  if (lock) {
    await handle.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId)).for(lock)
  }
  const team = await handle.query.teams.findFirst({
    where: eq(teams.id, teamId),
    with: { members: { with: { user: true } } },
  })
  if (!team) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)

  if (currentUser.role === 'HR' && !isHrOfTeam(team, currentUser.id)) {
    throw new ForbiddenException()
  }
  assertManagerOwnsTeam(team, currentUser)
  return team
}

/**
 * The refusal of `joiningId` on a team whose active SENIOR is `seatedId`: the same person is told he
 * is already in the team (backlog 568).
 */
function seniorSeatTaken(seatedId: string, joiningId: string) {
  return apiError(
    seatedId === joiningId ? 'TEAM_USER_ALREADY_MEMBER' : 'TEAM_ALREADY_HAS_SENIOR',
    HttpStatus.BAD_REQUEST,
  )
}

/**
 * A team has at most one active SENIOR: 400 `seniorSeatTaken` otherwise. Binding only when the
 * caller holds the team row under `lockJoinedTeam(…, 'no key update')`.
 */
export async function assertTeamHasNoActiveSenior(
  tx: DrizzleTx,
  teamId: string,
  joiningId: string,
): Promise<void> {
  const [senior] = await tx
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(
      and(eq(teamMembers.teamId, teamId), eq(users.role, 'SENIOR'), isNull(teamMembers.leftAt)),
    )
  if (senior) throw seniorSeatTaken(senior.userId, joiningId)
}

/**
 * SR-M-3 (security review of PR #1690): closes every active SENIOR membership of a team, one audit
 * row each, and returns the user ids; the user rows stay untouched. A team can hold two: an HR of it
 * whose role was changed to SENIOR. The caller holds the team row lock and marks the ids dirty after
 * its last row write.
 *
 * MED-1 (security-review round 4, follow-up to #436): `role: 'SENIOR'` in the audit row is the
 * positive evidence `TeamsService.wasFormerMemberOfTeam` requires (see its docblock).
 */
export async function detachActiveSeniors(
  handle: TeamsDb | DrizzleTx,
  audit: Pick<TeamAuditLogService, 'record'>,
  teamId: string,
  actorId: string | null,
  leftAt: Date,
): Promise<string[]> {
  const seniors = await handle
    .select({ id: teamMembers.id, userId: teamMembers.userId })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(
      and(eq(teamMembers.teamId, teamId), eq(users.role, 'SENIOR'), isNull(teamMembers.leftAt)),
    )
  for (const senior of seniors) {
    await handle.update(teamMembers).set({ leftAt }).where(eq(teamMembers.id, senior.id))
    await audit.record(
      {
        actorId,
        targetId: teamId,
        action: 'team_member_removed',
        changes: {
          userId: { before: senior.userId, after: null },
          role: { before: 'SENIOR', after: null },
        },
      },
      handle as DrizzleTx,
    )
  }
  return seniors.map((s) => s.userId)
}

/**
 * A SENIOR sits on at most one active team (`leftAt IS NULL`): 400
 * `TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM` otherwise. The one check behind `create`, `rotateSenior`,
 * `addSeniorToDropTeam` and `addTeamMember`; the last counts regular (non-DROP) teams only. Binding
 * only when the caller holds the senior's `users` row (`lockJoiningUsers`, or `FOR UPDATE`).
 */
export async function assertSeniorOnNoActiveTeam(
  handle: Pick<TeamsDb, 'select'>,
  seniorId: string,
  opts: { regularTeamsOnly?: boolean } = {},
): Promise<void> {
  const active = and(eq(teamMembers.userId, seniorId), isNull(teamMembers.leftAt))
  const activeRow = opts.regularTeamsOnly
    ? await handle
        .select()
        .from(teamMembers)
        .innerJoin(teams, eq(teams.id, teamMembers.teamId))
        .where(and(active, ne(teams.type, 'DROP')))
        .then((rows) => rows[0])
    : await handle
        .select()
        .from(teamMembers)
        .where(active)
        .then((rows) => rows[0])
  if (activeRow) throw apiError('TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM', HttpStatus.BAD_REQUEST)
}

/**
 * Owner decision 2026-12-19: a user on more than one regular team is not made a SENIOR. An HR may be
 * on many; DROP teams are not counted. An archived team is, as in `assertSeniorOnNoActiveTeam`: its
 * memberships stay open, so the unarchive of its senior would make a second live team. Binding only
 * when the caller holds the `users` row, see `lockJoiningUsers`.
 */
export async function assertOnAtMostOneRegularTeam(
  handle: Pick<TeamsDb, 'select'>,
  userId: string,
): Promise<void> {
  const regular = await handle
    .select()
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.userId, userId), isNull(teamMembers.leftAt), ne(teams.type, 'DROP')))
  if (regular.length > 1) {
    throw apiError('TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM', HttpStatus.BAD_REQUEST)
  }
}
