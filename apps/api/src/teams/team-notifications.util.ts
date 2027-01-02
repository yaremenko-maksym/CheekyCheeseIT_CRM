import { NOTIFICATION_TITLES } from '@crm/shared'
import type { SessionUser } from '@crm/shared'
import { TEAMMATE_ROLES } from '../common/hr-access.service'
import type { CreateNotificationInput } from '../notifications/notifications.service'
import { teamMemberNameFor, type TeamWithMembers } from './team-mapping.util'

/**
 * Who receives the "someone joined the team" event, and who does NOT.
 *
 * The disclosure rule here is about identity, not money, and it is already
 * fixed in `mapTeam` (team-mapping.util): a SENIOR sees no juniors at all (nor
 * does a DROP), and a JUNIOR sees no junior but themselves. The
 * notification must obey the same perimeter; otherwise the bell would tell what
 * the screen hides, and that would be a bypass of the masking, not a case of it.
 *
 * The author gets no notification: a toast confirms your own action, not the bell (§8.1).
 */
export function buildTeamMemberAddedNotifications(input: {
  teamId: string
  teamName: string
  addedUserId: string
  addedUserRole: string
  addedUserName: string
  members: TeamWithMembers['members']
  currentUser: SessionUser
}): CreateNotificationInput[] {
  const actorId = input.currentUser.impersonatorId ?? input.currentUser.id
  // A uuid typed in upper case is the same person; the ids it is compared with come from Postgres.
  const addedUserId = input.addedUserId.toLowerCase()
  const out: CreateNotificationInput[] = []

  // CR3-M-1: an added MANAGER is refused the team screen (`findOne` 403, `findAll` omits it), so the
  // bell must not name or link that team for him. His teammates are still told: the roster lists him.
  if (addedUserId !== actorId && TEAMMATE_ROLES.has(input.addedUserRole)) {
    out.push({
      userId: addedUserId,
      type: 'TEAM_MEMBER_ADDED',
      title: NOTIFICATION_TITLES.TEAM_MEMBER_ADDED,
      subjectType: 'TEAM',
      subjectId: input.teamId,
      data: { teamName: input.teamName },
    })
  }

  for (const member of input.members) {
    if (member.leftAt !== null) continue
    if (member.userId === addedUserId) continue
    if (member.userId === actorId) continue
    // SR-M-1 (security-review round 1): an UNKNOWN role counts as the most
    // restricted one, not as "none". `?? null` opened the send in the unchecked
    // direction: a membership row without a loaded profile matched none of the
    // conditions and received the junior's name.
    //
    // `mapTeam` / `mapDropTeam` (team-mapping.util) work exactly this way since #541
    // ("a dangling identity is treated as the MOST restricted role, not the
    // least"), and the producer must repeat their perimeter: the bell has no
    // right to tell what the screen hides.
    const memberRole = member.user?.role ?? 'JUNIOR'
    // A MANAGER member row lists him on the team card only (owner decision 2026-11-29): he is
    // refused the team itself, so the bell must not tell him who joined it.
    if (!TEAMMATE_ROLES.has(memberRole)) continue
    // Backlog 177: the screen's own contour (`teamMemberNameFor`, team-mapping.util) decides whose
    // name this recipient may read: a SENIOR or a DROP no junior, a JUNIOR no other junior. A name
    // it hides is no notification at all, not one with a blank name.
    const memberName = teamMemberNameFor(
      { id: member.userId, role: memberRole },
      { userId: addedUserId, role: input.addedUserRole, displayName: input.addedUserName },
    )
    if (memberName === null) continue
    out.push({
      userId: member.userId,
      type: 'TEAM_NEW_MEMBER',
      title: NOTIFICATION_TITLES.TEAM_NEW_MEMBER,
      subjectType: 'TEAM',
      subjectId: input.teamId,
      secondaryId: addedUserId,
      data: { teamName: input.teamName, memberName },
    })
  }

  return out
}
