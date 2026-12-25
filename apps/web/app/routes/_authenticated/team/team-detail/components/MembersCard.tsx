import type { ReactNode } from 'react'
import { MoreHorizontal, UserMinus } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Role, TeamDto } from '@crm/shared'
import {
  EmailText,
  RecordList,
  RecordSection,
  ROW_LINK,
} from '@/components/user-profile/RecordSection'
import { SectionEmpty } from '@/components/user-profile/ProfileStates'
import { ProfileNameLink } from '@/components/users/ProfileNameLink'
import { UserAvatar } from '@/components/users/UserAvatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { cn } from '@/lib/utils'
import { AVATAR_TINT } from '../../../users/components/UsersTouchRow'
import { canRemoveMember, isProfileClosed } from '../roster'
import { MemberFacts } from './MemberFacts'

/** Three lines on one height: the skeleton of the section has the same rows. */
export const TEAM_ROW =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'grid min-h-[84px] min-w-0 flex-1 grid-cols-[36px_minmax(0,1fr)] content-start items-start gap-2 py-3 text-[13px] leading-[18px] text-muted-foreground'

/** The people of the team (RBAC visibility + removal matrix), one row each. */
export function MembersCard({
  members,
  viewerRole,
  viewerId,
  canManage,
  onRemove,
  action,
}: {
  members: TeamDto['members']
  viewerRole: Role | undefined
  viewerId: string | undefined
  canManage: boolean | undefined
  onRemove: (userId: string) => void
  /** «Додати учасника», for those who may. */
  action?: ReactNode
}) {
  const { t, i18n } = useLingui()
  // SENIOR and JUNIOR do not see who the juniors are (RBAC rule #1).
  const visible =
    viewerRole === 'JUNIOR' || viewerRole === 'SENIOR'
      ? members.filter((m) => m.role !== 'JUNIOR')
      : members

  // Their rows lead nowhere, so they do not answer a pointer.

  return (
    <RecordSection title={<Trans>Учасники</Trans>} action={action} testId="team-members">
      {visible.length === 0 ? (
        <SectionEmpty>
          <Trans>Немає учасників</Trans>
        </SectionEmpty>
      ) : (
        <RecordList>
          {visible.map((member) => {
            const closed = isProfileClosed(member, { role: viewerRole, id: viewerId })
            const who = (
              <ProfileNameLink
                userId={member.userId}
                viewerRole={viewerRole ?? 'JUNIOR'}
                nonNavigable={closed}
                className={cn(!closed && ROW_LINK, TEAM_ROW, closed && 'min-h-0 px-4 pb-0')}
              >
                <UserAvatar
                  avatarDocumentId={member.avatarDocumentId}
                  avatarUrl={member.avatarUrl}
                  displayName={member.displayName}
                  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                  className={cn('size-9', AVATAR_TINT)}
                />
                <span className="block min-w-0 [overflow-wrap:anywhere]">
                  <span className="flex items-start gap-2 text-base leading-6 font-medium text-foreground">
                    <span data-testid="member-name" className="min-w-0">
                      {member.displayName}
                    </span>
                    {member.userId === viewerId ? (
                      <span
                        data-testid="member-you"
                        className="mt-0.5 shrink-0 rounded-full border border-primary/40 bg-primary/10 px-2 text-xs leading-[18px] font-medium text-primary"
                      >
                        <Trans>Ви</Trans>
                      </span>
                    ) : null}
                  </span>
                  <span className="block">{i18n._(ROLE_LABEL_MESSAGES[member.role])}</span>
                  {closed ? null : (
                    <span className="block">
                      <EmailText>{member.email}</EmailText>
                    </span>
                  )}
                </span>
              </ProfileNameLink>
            )
            return (
              <li
                key={member.id}
                data-list-row
                data-testid={`team-member-${member.userId}`}
                className="flex"
              >
                {closed ? (
                  <div className="min-w-0 flex-1">
                    {who}
                    <MemberFacts member={member} />
                  </div>
                ) : (
                  who
                )}
                {canManage ? (
                  // Kept on every row, so the names of all of them wrap at one edge.
                  <div
                    data-testid="member-actions"
                    className="flex w-12 shrink-0 justify-center pt-2"
                  >
                    {canRemoveMember(member, members, { role: viewerRole, id: viewerId }) ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-11 lg:pointer-fine:size-9"
                            aria-label={t`Інші дії: ${member.displayName}`}
                          >
                            <MoreHorizontal aria-hidden className="size-5" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            data-testid="team-remove-member"
                            className="min-h-11 text-destructive focus:text-destructive lg:pointer-fine:min-h-9"
                            onClick={() => onRemove(member.userId)}
                          >
                            <UserMinus aria-hidden className="mr-2 size-4" />
                            {member.userId === viewerId ? (
                              <Trans>Вийти з команди</Trans>
                            ) : (
                              <Trans>Виключити з команди</Trans>
                            )}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </div>
                ) : null}
              </li>
            )
          })}
        </RecordList>
      )}
    </RecordSection>
  )
}
