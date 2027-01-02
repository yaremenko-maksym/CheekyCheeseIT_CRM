import type { ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import { formatDate, type Role, type TeamDto } from '@crm/shared'
import { RecordField, RecordFields, RecordSection } from '@/components/user-profile/RecordSection'
import { ProfileNameLink } from '@/components/users/ProfileNameLink'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { NoLead, TeamStatusPill } from '../../team-list/components/TeamRows'
import { activeMember, opensNoProfile, type TeamMember } from '../roster'

/** «Про команду»: who leads it, who hires for it, since when. */
export function AboutTeam({
  team,
  viewerRole,
  showNotes,
  action,
}: {
  team: TeamDto
  viewerRole: Role | undefined
  /** The notes are shown to those who can edit the team. */
  showNotes: boolean
  /** «Редагувати», for those who may. */
  action?: ReactNode
}) {
  const locale = useLocale()
  const hrs = team.members.filter((m) => m.role === 'HR')
  const plain = opensNoProfile(viewerRole)
  const person = ({ id, userId, displayName }: TeamMember) => (
    <ProfileNameLink
      key={id}
      userId={userId}
      viewerRole={viewerRole ?? 'JUNIOR'}
      className={cn(
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        'block w-fit max-w-full',
        // Stryker disable next-line BooleanLiteral,ConditionalExpression,LogicalOperator: look only, `ProfileNameLink` decides who gets a link
        !plain &&
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          'rounded-sm text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:-my-[11px] pointer-coarse:py-[11px]',
      )}
    >
      {displayName}
    </ProfileNameLink>
  )
  const lead = (role: 'DROP' | 'SENIOR') => {
    const found = activeMember(team, role)
    return found ? (
      person(found)
    ) : (
      <span className="text-amber-300">
        <NoLead of={role} />
      </span>
    )
  }

  return (
    <RecordSection title={<Trans>Про команду</Trans>} action={action} testId="team-about">
      <RecordFields>
        {team.type === 'DROP' ? (
          <RecordField label={<Trans>Дроп</Trans>} testId="team-lead-drop">
            {lead('DROP')}
          </RecordField>
        ) : null}
        <RecordField label={<Trans>Сеньйор</Trans>} testId="team-lead-senior">
          {lead('SENIOR')}
        </RecordField>
        <RecordField label={<Trans>HR</Trans>} testId="team-hrs">
          {hrs.length > 0 ? (
            // On touch the 22 px between two names are the halves of their targets.
            <div className="grid gap-1 pointer-coarse:gap-[22px]">{hrs.map(person)}</div>
          ) : (
            <span className="text-muted-foreground">
              <Trans>HR не призначено</Trans>
            </span>
          )}
        </RecordField>
        <RecordField label={<Trans>Статус</Trans>} testId="team-status">
          <TeamStatusPill archived={team.archivedAt !== null} />
        </RecordField>
        <RecordField label={<Trans>Створено</Trans>}>
          {formatDate(team.createdAt, locale, 'long')}
        </RecordField>
        {showNotes && team.notes ? (
          <RecordField label={<Trans>Нотатки</Trans>} testId="team-notes">
            <span className="whitespace-pre-wrap">{team.notes}</span>
          </RecordField>
        ) : null}
      </RecordFields>
    </RecordSection>
  )
}
