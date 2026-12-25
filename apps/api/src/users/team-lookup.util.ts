import { and, asc, desc, eq, isNotNull, isNull, ne, type SQL } from 'drizzle-orm'
import type { ScopeDb } from '../common/manager-scope'
import { teamMembers, teams, type users } from '../database/schema'

/**
 * Review round 3 on PR #1559 (SO-R2-3..6): a SENIOR or a DROP can hold an active row on a regular
 * team and on a drop team at once, so an unordered "first membership" names no team in particular.
 * Each lookup below says which team its caller means, and is ordered so the answer is stable.
 */
type Db = ScopeDb['db']

async function firstTeamOf(
  db: Db,
  userId: string,
  where: SQL | undefined,
  order: SQL[],
): Promise<string | null> {
  const rows = await db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.userId, userId), isNull(teamMembers.leftAt), where))
    .orderBy(...order, asc(teams.id))
    .limit(1)
  return rows[0]?.teamId ?? null
}

/**
 * The regular (non-DROP) team the SENIOR pair-archive acts on: the live one for the archive and
 * its preview, the one archived last for the pair-unarchive. A drop-team-only senior has none: his
 * drop team belongs to the drop's cascade.
 */
export function seniorRegularTeamId(
  db: Db,
  seniorId: string,
  archived: boolean,
): Promise<string | null> {
  const state = archived ? isNotNull(teams.archivedAt) : isNull(teams.archivedAt)
  return firstTeamOf(db, seniorId, and(ne(teams.type, 'DROP'), state), [desc(teams.archivedAt)])
}

/**
 * The team a SENIOR edit writes to (HR reconcile): his regular team before a drop
 * team, then a live team before an archived one (round 5, SO-R4-1: a senior with any regular team,
 * even an archived one, never falls to a drop team, so an ADMIN `hrIds` edit never rewrites the HRs
 * of a drop team). The MANAGER scope check on the write keeps an archived team out of his reach
 * (SR-R4-M-1). A drop-team-only senior gets his drop team, as on main, so the write is never
 * dropped silently (SO-R2-5).
 */
export function seniorEditTeamId(db: Db, seniorId: string): Promise<string | null> {
  return firstTeamOf(db, seniorId, undefined, [
    asc(eq(teams.type, 'DROP')),
    asc(isNotNull(teams.archivedAt)),
  ])
}

/**
 * The drop team of a DROP for the archive cascade, its preview and the pair-unarchive: a live one
 * first (Postgres sorts its null date first), else the one archived last. A drop restored without
 * his team (before the pair-unarchive covered drops) meets the archived team on a re-archive and is
 * refused by `archiveDropTeam` (TEAM_ALREADY_ARCHIVED) until the pair is restored (SO-R2-4/6).
 */
export function dropTeamIdOf(db: Db, dropId: string): Promise<string | null> {
  return firstTeamOf(db, dropId, eq(teams.type, 'DROP'), [desc(teams.archivedAt)])
}

/**
 * The team the pair-unarchive (`UserArchiveService.unarchivePairTx`) acts on: the archived regular
 * team of a SENIOR, the drop team of a DROP; nobody else has one. The project restore asks here too
 * before it names a team, so its question, its scope check and the restore mean the same team.
 */
export async function pairRestoreTeam(
  db: Db,
  user: Pick<typeof users.$inferSelect, 'id' | 'role'>,
): Promise<typeof teams.$inferSelect | undefined> {
  const teamId =
    user.role === 'SENIOR'
      ? await seniorRegularTeamId(db, user.id, true)
      : user.role === 'DROP'
        ? await dropTeamIdOf(db, user.id)
        : null
  if (!teamId) return undefined
  return db
    .select()
    .from(teams)
    .where(eq(teams.id, teamId))
    .then((rows) => rows[0])
}
