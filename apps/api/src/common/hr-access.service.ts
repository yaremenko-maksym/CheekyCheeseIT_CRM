import { Injectable } from '@nestjs/common'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { Role } from '@crm/shared'
import { DatabaseService } from '../database/database.service'
import { teamMembers, users } from '../database/schema'
import type { ScopeDb } from './manager-scope'

export type HrScope = { seniorIds: string[]; dropIds: string[] }

/**
 * Whose active team row makes him a teammate: every role but MANAGER. Owner decision 2026-11-29:
 * ADMIN may add a MANAGER to a team, and that row lists him on the team card only; it never puts
 * him in, or his rows into, anyone's teammate scope. An allow-list naming today's roles, so a role
 * added later is no teammate until someone decides it is.
 */
export const TEAMMATE_ROLES: ReadonlySet<string> = new Set<Role>([
  'ADMIN',
  'SENIOR',
  'JUNIOR',
  'HR',
  'DROP',
])

/**
 * The HR project scope as id sets: SENIOR and DROP users that are active members
 * (leftAt IS NULL) of the HR's active teams. A project is in scope when its
 * `seniorId` is in `seniorIds` OR its `dropId` is in `dropIds`. A free function
 * (db argument, no DI edge) so services outside CommonModule's consumers, and
 * those built by hand in specs, share the one query.
 */
export async function getHrScope(db: ScopeDb, hrId: string): Promise<HrScope> {
  const hrTeams = await db.db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, hrId), isNull(teamMembers.leftAt)))
  if (!hrTeams.length) return { seniorIds: [], dropIds: [] }
  const rows = await db.db
    .select({ userId: teamMembers.userId, role: users.role, archivedAt: users.archivedAt })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(
      and(
        inArray(
          teamMembers.teamId,
          hrTeams.map((r) => r.teamId),
        ),
        inArray(users.role, ['SENIOR', 'DROP']),
        isNull(teamMembers.leftAt),
      ),
    )
  return {
    seniorIds: rows.filter((r) => r.role === 'SENIOR').map((r) => r.userId),
    // archiveDropTeam keeps the DROP's own membership row, so an archived drop is
    // dropped here or its projects stay in HR scope. SENIOR rows keep the
    // senior-only rule's behaviour (no archived filter).
    dropIds: rows.filter((r) => r.role === 'DROP' && !r.archivedAt).map((r) => r.userId),
  }
}

/** True when the project's senior OR drop is in the HR scope. */
export function hrScopeCoversProject(
  scope: HrScope,
  project: { seniorId: string | null; dropId: string | null },
): boolean {
  return (
    scope.seniorIds.some((id) => id === project.seniorId) ||
    scope.dropIds.some((id) => id === project.dropId)
  )
}

/**
 * Single source of truth for "does this HR share an active team with a user?".
 *
 * Consolidates the previously duplicated private copies that lived in:
 *   - legends.service.ts   (private hrCanAccess)
 *   - projects.service.ts  (private hrCanAccessProject → getHrSeniorIds boolean path)
 *
 * Relationship-based access: an HR can act on resources tied to a user (a senior,
 * typically) only while BOTH of them are active members (leftAt IS NULL) of at
 * least one common team. An HR who has left the team loses access; a user who
 * left the team is no longer reachable by that HR.
 *
 * Provided by a @Global() CommonModule so legends / projects / credentials all
 * inject the same instance without cross-module import cycles.
 */
@Injectable()
export class HrAccessService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Returns true if `hrId` and `userId` are both active members of at least one
   * common team. Both memberships must have leftAt IS NULL.
   *
   * The target must hold a role in `TEAMMATE_ROLES`: a MANAGER member row is no
   * shared team, so the target side joins `users` for the role. Beyond that it does
   * not narrow the target role — callers that need a SENIOR specifically already
   * know that from context (e.g. project.seniorId).
   */
  async hrSharesActiveTeamWith(hrId: string, userId: string): Promise<boolean> {
    const hrTeams = await this.db.db
      .select({ teamId: teamMembers.teamId })
      .from(teamMembers)
      .where(and(eq(teamMembers.userId, hrId), isNull(teamMembers.leftAt)))
      // BIZ-21: raised from 50 → 200 to avoid silent truncation for HR with
      // many teams (50 was an arbitrary cap that could exclude valid teams at
      // the tail, making assertHrCanManageProject return false-negative 403s).
      .limit(200)

    if (hrTeams.length === 0) return false

    const teamIds = hrTeams.map((t) => t.teamId)

    const shared = await this.db.db
      .select({ id: teamMembers.id })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(
        and(
          eq(teamMembers.userId, userId),
          inArray(teamMembers.teamId, teamIds),
          isNull(teamMembers.leftAt),
          // a MANAGER member row is no shared team (TEAMMATE_ROLES)
          inArray(users.role, [...TEAMMATE_ROLES] as Role[]),
        ),
      )
      .limit(1)

    return shared.length > 0
  }

  /**
   * The HR project scope: a project is in an HR's scope when its SENIOR **or** its
   * DROP is an active member of one of the HR's active teams. A drop-team owns its
   * projects through `projects.dropId`, and its senior can be rotated out of every
   * team, so a senior-only check hid drop-projects from the HR of the drop-team.
   */
  async hrCoversProject(
    hrId: string,
    project: { seniorId: string | null; dropId: string | null },
  ): Promise<boolean> {
    return hrScopeCoversProject(await getHrScope(this.db, hrId), project)
  }

  /**
   * Returns every OTHER user (id + role) that is an active (leftAt IS NULL)
   * member of at least one team `actorId` is also an active member of.
   * The actor role is not checked — a SENIOR calling this gets their own team
   * peers, not just the HR case `hrSharesActiveTeamWith` was originally
   * written for. A peer is returned only when his role is in `TEAMMATE_ROLES`
   * (a MANAGER member row is no teammate). `actorId` itself is never included.
   *
   * task-file-storage-hardening (security-review round 1, LOW-1 + HIGH-1):
   * bulk/list-returning sibling of `hrSharesActiveTeamWith` (which only
   * answers a per-target boolean) — added so callers that need the FULL set
   * (e.g. building a SQL `inArray` visibility clause) share this single
   * query instead of re-implementing the same `team_members` self-join a
   * third/fourth time. Does NOT cover JUNIOR targets: a JUNIOR is never a
   * `team_members` row by system design (`UsersService.createUser` inserts
   * a JUNIOR into `project_members` only; `TeamsService.addMember` rejects
   * a JUNIOR who has an active project) — callers that need JUNIOR coverage
   * must additionally resolve it via the project graph (see
   * `DocumentsService.getTeammateIds` / `UsersAccessService.isHrInTargetTeam`'s
   * JUNIOR branch for the established pattern).
   */
  async getActiveTeamPeers(actorId: string): Promise<{ userId: string; role: Role }[]> {
    const myTeams = await this.db.db
      .select({ teamId: teamMembers.teamId })
      .from(teamMembers)
      .where(and(eq(teamMembers.userId, actorId), isNull(teamMembers.leftAt)))
    if (myTeams.length === 0) return []
    const teamIds = myTeams.map((t) => t.teamId)

    const peers = await this.db.db
      .select({ userId: teamMembers.userId, role: users.role })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(and(inArray(teamMembers.teamId, teamIds), isNull(teamMembers.leftAt)))

    // De-dupe (a peer can share multiple teams with the actor).
    const seen = new Map<string, { userId: string; role: Role }>()
    for (const p of peers) {
      if (p.userId === actorId || !TEAMMATE_ROLES.has(p.role)) continue
      seen.set(p.userId, { userId: p.userId, role: p.role as Role })
    }
    return [...seen.values()]
  }
}
