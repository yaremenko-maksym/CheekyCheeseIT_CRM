import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { RestartTransaction } from '../database/pg-errors'
import { projectMembers, projects, teamMembers, teams } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import type { ProjectAuditLogService } from '../projects/project-audit-log.service'
import type { TeamAuditLogService } from '../teams/team-audit-log.service'
import { assertArchiveCascadeInScope, type WriteActor } from './manager-user-writes'
import type { SeniorShareChangeService } from './senior-share-change.service'
import { dropTeamIdOf, seniorRegularTeamId } from './team-lookup.util'

// The teams, projects and memberships that the archive of a person changes, by role. Every function
// runs in the transaction of `UserArchiveService`, which holds the person's `users` row FOR UPDATE
// and has checked the actor's access.

export interface ArchiveCascadeDeps {
  teamAudit: TeamAuditLogService
  projectAudit: ProjectAuditLogService
  seniorShare: SeniorShareChangeService
}

export interface ArchiveCascade {
  id: string
  actor: WriteActor
  /** Whom the records name: the real operator, also under impersonation. */
  operatorId: string | null
  now: Date
}

export async function archiveSeniorPair(
  tx: DrizzleTx,
  { teamAudit, projectAudit, seniorShare }: ArchiveCascadeDeps,
  { id, actor, operatorId, now }: ArchiveCascade,
): Promise<void> {
  // Pair-archive: senior's team + projects. SENIOR's own team_member row is NOT touched.
  //
  // task-archive-pending-modal (AC7/AC9, owner decision 2026-08-19):
  // archiving the team/projects here must NOT touch anyone ELSE's
  // membership — HR on the team, JUNIOR on the projects stay
  // exactly as they were. `archivedAt` on a TEAM/PROJECT is not the same
  // thing as `archivedAt` on a PERSON: the salary cron
  // (`SalaryAccrualService.createMonthlySalaries`) decides whether to
  // accrue a JUNIOR/HR their next PENDING salary by reading
  // ONLY their own `users.archivedAt` — never `projects.archivedAt` or
  // `teams.archivedAt`, and never the membership either. An open
  // membership only decides which project the salary is booked on, so
  // leaving `leftAt` untouched is not an oversight. An earlier revision
  // of this cascade DID set `leftAt` on both (see git history) — that
  // was a deliberate removal, not a regression.
  // Review round 3 on PR #1559 (SO-R2-3): his live regular team, never a drop team he is on.
  const teamId = await seniorRegularTeamId(tx, id, false)
  const liveProjects = () =>
    tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.seniorId, id), isNull(projects.archivedAt)))
  const lockedIds = (await liveProjects()).map((p) => p.id)
  // Locks the team, then these projects by ascending id.
  await seniorShare.cancelShareProposalsInTx(
    tx,
    id,
    operatorId,
    teamId ? { id: teamId, strength: 'no key update' } : undefined,
    lockedIds,
  )
  // The scope again, on the locked rows: a team or a project can change its manager while this
  // waits. Before the writes below, because an archived row is out of scope.
  if (actor.role === 'MANAGER') {
    // Without projects the call above leaves the team unlocked.
    if (teamId) {
      await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId)).for('no key update')
    }
    await assertArchiveCascadeInScope({ db: tx }, actor.id, id)
  }
  const ownedProjects = await liveProjects()
  // The projects of the senior changed while this waited.
  const locked = new Set(lockedIds)
  if (ownedProjects.length !== locked.size || ownedProjects.some((p) => !locked.has(p.id))) {
    throw new RestartTransaction()
  }
  if (teamId) {
    await tx.update(teams).set({ archivedAt: now, updatedAt: now }).where(eq(teams.id, teamId))
    await teamAudit.record(
      {
        actorId: operatorId,
        targetId: teamId,
        action: 'team_archived',
        changes: { archivedAt: { before: null, after: now.toISOString() } },
      },
      tx,
    )
  }

  // Archive all of senior's active projects. JUNIOR project_members are
  // left untouched — see the AC9 note above.
  for (const p of ownedProjects) {
    await tx.update(projects).set({ archivedAt: now, updatedAt: now }).where(eq(projects.id, p.id))
    await projectAudit.record(
      {
        actorId: operatorId,
        targetId: p.id,
        action: 'project_archived',
        changes: { archivedAt: { before: null, after: now.toISOString() } },
      },
      tx,
    )
  }
}

/** HR and MANAGER. */
export async function closeStaffTeamMemberships(
  tx: DrizzleTx,
  { teamAudit }: Pick<ArchiveCascadeDeps, 'teamAudit'>,
  { id, operatorId, now }: ArchiveCascade,
  role: 'HR' | 'MANAGER',
): Promise<void> {
  // Set leftAt across all team memberships (a MANAGER keeps no active row once archived).
  const memberships = await tx
    .select({ id: teamMembers.id, teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, id), isNull(teamMembers.leftAt)))
  if (memberships.length > 0) {
    await tx
      .update(teamMembers)
      .set({ leftAt: now })
      .where(and(eq(teamMembers.userId, id), isNull(teamMembers.leftAt)))
    for (const m of memberships) {
      await teamAudit.record(
        {
          actorId: operatorId,
          targetId: m.teamId,
          action: 'team_member_removed',
          changes: {
            userId: { before: id, after: null },
            role: { before: role, after: null },
          },
        },
        tx,
      )
    }
  }
}

export async function closeJuniorProjectMemberships(
  tx: DrizzleTx,
  { projectAudit }: Pick<ArchiveCascadeDeps, 'projectAudit'>,
  { id, actor, operatorId, now }: ArchiveCascade,
): Promise<void> {
  // Detach JUNIOR from all active project memberships.
  // NB: JUNIOR is never persisted in `team_members` — team membership for
  // JUNIORs is derived state (project membership ⇒ implicit team), see
  // CLAUDE.md §Teams. So we deliberately do NOT update team_members here.
  //
  // #1626 lock order: projects before project_members, on both paths. Project archive
  // (`ProjectArchiveService.archive`) locks the project FOR UPDATE, then closes its junior
  // rows; the audit insert below takes FK KEY SHARE on each project. Taking that KEY SHARE
  // here first, in ascending id order, before any project_members row lock, makes this
  // transaction wait for a concurrent project archive instead of deadlocking with it (40P01).
  const memberProjectIds = await tx
    .select({ projectId: projectMembers.projectId })
    .from(projectMembers)
    .where(and(eq(projectMembers.userId, id), isNull(projectMembers.leftAt)))
  if (memberProjectIds.length > 0) {
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(inArray(projects.id, [...new Set(memberProjectIds.map((m) => m.projectId))]))
      .orderBy(asc(projects.id))
      // A MANAGER takes FOR SHARE, which also stops a change of the project's manager.
      .for(actor.role === 'MANAGER' ? 'share' : 'key share')
    // The scope again, on the locked rows, while his memberships are still open.
    if (actor.role === 'MANAGER') {
      await assertArchiveCascadeInScope({ db: tx }, actor.id, id)
    }
  }
  // Re-read under the locks: a project archive that committed while this waited has closed
  // its rows already, and they get no second `project_member_removed` audit row. No new
  // membership appears meanwhile: its insert's FK KEY SHARE on this junior's users row waits
  // for the FOR UPDATE the caller holds.
  const projectMemberships = await tx
    .select({ id: projectMembers.id, projectId: projectMembers.projectId })
    .from(projectMembers)
    .where(and(eq(projectMembers.userId, id), isNull(projectMembers.leftAt)))
  if (projectMemberships.length > 0) {
    await tx
      .update(projectMembers)
      .set({ leftAt: now })
      .where(and(eq(projectMembers.userId, id), isNull(projectMembers.leftAt)))
    for (const pm of projectMemberships) {
      await projectAudit.record(
        {
          actorId: operatorId,
          targetId: pm.projectId,
          action: 'project_member_removed',
          changes: { userId: { before: id, after: null } },
        },
        tx,
      )
    }
  }
}

/**
 * Review round 2 on PR #1559 (SO-2): a DROP can sit on a regular team (his manager's, OQ-7) as
 * well as on his own drop team. Returns the drop team (`dropTeamIdOf`) for the archive cascade,
 * and closes every active membership of the drop on a non-DROP team with an audit row, the way
 * `closeStaffTeamMemberships` does. A drop-team row is never closed, live or archived
 * (round 3, SO-R2-4): `archiveDropTeam` and the pair-unarchive find the pair by it.
 */
export async function leaveOtherTeamsOfDrop(
  tx: DrizzleTx,
  { teamAudit }: Pick<ArchiveCascadeDeps, 'teamAudit'>,
  { id, operatorId, now }: Omit<ArchiveCascade, 'actor'>,
): Promise<string | null> {
  const dropTeamId = await dropTeamIdOf(tx, id)
  const active = and(eq(teamMembers.userId, id), isNull(teamMembers.leftAt))
  const regular = await tx
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(active, ne(teams.type, 'DROP')))
  if (regular.length === 0) return dropTeamId
  const left = await tx
    .update(teamMembers)
    .set({ leftAt: now })
    .where(
      and(
        active,
        inArray(
          teamMembers.teamId,
          regular.map((r) => r.teamId),
        ),
      ),
    )
    .returning({ teamId: teamMembers.teamId })
  for (const m of left) {
    await teamAudit.record(
      {
        actorId: operatorId,
        targetId: m.teamId,
        action: 'team_member_removed',
        changes: {
          userId: { before: id, after: null },
          role: { before: 'DROP', after: null },
        },
      },
      tx,
    )
  }
  return dropTeamId
}
