import { NOTIFICATION_TITLES } from '@crm/shared'
import type { SessionUser } from '@crm/shared'
import { TEAMMATE_ROLES } from '../common/hr-access.service'
import type { CreateNotificationInput } from '../notifications/notifications.service'
import { teamMemberNameFor, type TeamWithMembers } from './team-mapping.util'

/**
 * Кому уходит событие «в команде прибыло» — и кому НЕ уходит.
 *
 * Правило раскрытия здесь не про деньги, а про личность, и оно уже
 * зафиксировано в `mapTeam` (team-mapping.util): SENIOR не видит джунов вовсе, а JUNIOR
 * видит среди джунов только себя. Уведомление обязано подчиняться тому же
 * контуру — иначе колокольчик рассказывал бы то, что экран прячет, и это был
 * бы обход маскировки, а не её частный случай.
 *
 * Автору действия не пишем: своё подтверждает тост, а не колокольчик (§8.1).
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
  const out: CreateNotificationInput[] = []

  // CR3-M-1: an added MANAGER is refused the team screen (`findOne` 403, `findAll` omits it), so the
  // bell must not name or link that team for him. His teammates are still told: the roster lists him.
  if (input.addedUserId !== actorId && TEAMMATE_ROLES.has(input.addedUserRole)) {
    out.push({
      userId: input.addedUserId,
      type: 'TEAM_MEMBER_ADDED',
      title: NOTIFICATION_TITLES.TEAM_MEMBER_ADDED,
      subjectType: 'TEAM',
      subjectId: input.teamId,
      data: { teamName: input.teamName },
    })
  }

  for (const member of input.members) {
    if (member.leftAt !== null) continue
    if (member.userId === input.addedUserId) continue
    if (member.userId === actorId) continue
    // SR-M-1 (security-review круг 1): роль НЕИЗВЕСТНА — значит самая
    // ограниченная, а не «никакая». `?? null` открывал рассылку в
    // непроверяемую сторону: строка членства без подтянутого профиля не
    // попадала ни под одно условие и получала имя джуна.
    //
    // `mapTeam` / `mapDropTeam` (team-mapping.util) после #541 идут именно так
    // («a dangling identity is treated as the MOST restricted role, not the
    // least»), и производитель обязан повторять их контур: колокольчик не
    // имеет права рассказывать то, что прячет экран.
    const memberRole = member.user?.role ?? 'JUNIOR'
    // A MANAGER member row lists him on the team card only (owner decision 2026-11-29): he is
    // refused the team itself, so the bell must not tell him who joined it.
    if (!TEAMMATE_ROLES.has(memberRole)) continue
    // Backlog 177: the screen's own contour (`teamMemberNameFor`, team-mapping.util) decides whose
    // name this recipient may read: a SENIOR no junior or drop, a JUNIOR no other junior, a DROP no
    // junior. A name it hides is no notification at all, not one with a blank name.
    const memberName = teamMemberNameFor(
      { id: member.userId, role: memberRole },
      { userId: input.addedUserId, role: input.addedUserRole, displayName: input.addedUserName },
    )
    if (memberName === null) continue
    out.push({
      userId: member.userId,
      type: 'TEAM_NEW_MEMBER',
      title: NOTIFICATION_TITLES.TEAM_NEW_MEMBER,
      subjectType: 'TEAM',
      subjectId: input.teamId,
      secondaryId: input.addedUserId,
      data: { teamName: input.teamName, memberName },
    })
  }

  return out
}
