import { useRef, type ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { UserPlus } from 'lucide-react'
import type { ProjectDetailDto, ProjectMemberDto, Role } from '@crm/shared'
import { formatDate } from '@crm/shared'
import { useFocusOnLeave } from '@/hooks/use-focus-on-leave'
import { useChangeGuard } from '@/hooks/use-press-guard'
import { useLocale } from '@/lib/i18n'
import { getInitialsBySpaceSplit } from '@/lib/initials'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { ProfileNameLink } from '@/components/users/ProfileNameLink'
import { TEAM_HEADING_ID } from '../constants'
import { projectTeam, type TeamPerson } from '../project-team'
import { BlockFailure } from '@/components/projects/BlockFailure'
import { Section } from './Section'

// Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
const HEAD_BUTTON = 'h-11 px-3 lg:pointer-fine:h-8'
// Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
const ROW_BUTTON = '-mr-2.5 h-11 px-2.5 text-destructive hover:text-destructive lg:pointer-fine:h-8'

/** The handles the E2E specs know these rows by. */
const ROW_TEST_ID = {
  SENIOR: 'effective-team-senior',
  DROP: 'effective-team-drop',
  HR: 'effective-team-hrs',
  JUNIOR: 'effective-team-juniors',
} satisfies Record<TeamPerson['role'], string>

/** One person: who, in what role (or when they left), and what may be done about it. */
function PersonRow({
  name,
  avatarUrl,
  userId,
  viewerRole,
  note,
  testId,
  action,
}: {
  name: string
  avatarUrl: string | null
  userId: string | undefined
  viewerRole: Role | undefined
  note: ReactNode
  testId?: string
  action?: ReactNode
}) {
  // «Прибрати» got its focus back from the question; the row leaves with it.
  const row = useRef<HTMLLIElement>(null)
  useFocusOnLeave(row, TEAM_HEADING_ID)
  return (
    <li
      ref={row}
      data-team-row
      data-testid={testId}
      className="grid min-h-14 grid-cols-[36px_minmax(0,1fr)_max-content] items-center gap-x-3 border-t border-border/60 py-1.5"
    >
      <Avatar className="size-9">
        {avatarUrl ? <AvatarImage src={avatarUrl} alt="" /> : null}
        <AvatarFallback aria-hidden className="text-xs font-semibold">
          {getInitialsBySpaceSplit(name)}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <ProfileNameLink
          // Stryker disable next-line StringLiteral: without an id there is no link to put it in
          userId={userId ?? ''}
          nonNavigable={!userId}
          // Stryker disable next-line StringLiteral: only DROP and SENIOR read differently
          viewerRole={viewerRole ?? 'JUNIOR'}
          className="block text-[15px] leading-5 wrap-anywhere [a&]:rounded-sm [a&]:hover:underline [a&]:focus-visible:outline-none [a&]:focus-visible:ring-2 [a&]:focus-visible:ring-ring"
        >
          {name}
        </ProfileNameLink>
        <span className="text-[13px] leading-[18px] text-muted-foreground">{note}</span>
      </div>
      <div className="flex justify-end">{action}</div>
    </li>
  )
}

/** A line in place of a person who is not there yet. */
function Missing({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <p
      data-testid={testId}
      className="border-t border-border/60 py-3 text-[15px] leading-5 text-muted-foreground"
    >
      {children}
    </p>
  )
}

/** A button that has nobody to offer stays in its place; `NobodyToOffer` says why in words. */
function OfferButton({
  label,
  noneId,
  count,
  testId,
  onClick,
}: {
  label: string
  noneId: string
  /** `null`: not known yet. */
  count: number | null
  testId: string
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      className={HEAD_BUTTON}
      disabled={!count}
      aria-describedby={count === 0 ? noneId : undefined}
      data-testid={testId}
      onClick={onClick}
    >
      <UserPlus aria-hidden className="size-4" />
      {label}
    </Button>
  )
}

/** On a line of its own: beside the button it pushed the heading out of a phone. */
function NobodyToOffer({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="pb-2 text-[13px] leading-[18px] text-muted-foreground">
      {children}
    </p>
  )
}

/** The list the page offers people from. Until it arrives nothing is said about how many there are. */
export interface PeopleState {
  ready: boolean
  failed: boolean
  busy: boolean
  onRetry: () => void
}

export interface ProjectTeamProps {
  project: ProjectDetailDto
  viewerRole: Role | undefined
  /** RBAC flags computed by the page (`useProjectPermissions`), passed through unchanged. */
  canAddMembers: boolean
  canRemoveMembers: boolean
  canManageDrop: boolean
  people: PeopleState
  availableToAddCount: number
  dropCandidatesCount: number
  /** One of the two lists of people lies over the team. */
  listOpen: boolean
  onAddMember: () => void
  onRemoveMember: (member: ProjectMemberDto) => void
  onAttachDrop: () => void
  onDetachDrop: () => void
}

/** The team tab, and the right column of the overview on a wide screen. */
export function ProjectTeam({
  project,
  viewerRole,
  canAddMembers,
  canRemoveMembers,
  canManageDrop,
  people,
  availableToAddCount,
  dropCandidatesCount,
  listOpen,
  onAddMember,
  onRemoveMember,
  onAttachDrop,
  onDetachDrop,
}: ProjectTeamProps) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const { current, hasTeamHr, hasSenior, hasJunior, left } = projectTeam(project, viewerRole)
  // Nobody joins an archived project.
  const open = !project.archivedAt
  const canAttachDrop = open && canManageDrop && project.dropId === null
  const canAdd = open && canAddMembers
  // A list that closes, or a person who comes or goes, puts another row under the finger.
  const guard = useChangeGuard(`${listOpen} ${current.map((p) => p.key).join()}`)

  return (
    <>
      <Section
        testId="effective-team-card"
        title={<Trans>Поточний склад</Trans>}
        titleId={TEAM_HEADING_ID}
        action={
          canAdd ? (
            <OfferButton
              label={t`Додати до складу`}
              noneId="project-nobody-to-add"
              count={people.ready ? availableToAddCount : null}
              testId="add-member-btn"
              onClick={onAddMember}
            />
          ) : null
        }
      >
        {canAdd && people.ready && availableToAddCount === 0 ? (
          <NobodyToOffer id="project-nobody-to-add">
            <Trans>Немає кого додати</Trans>
          </NobodyToOffer>
        ) : null}
        {hasSenior ? null : (
          <Missing testId="effective-team-senior">
            <Trans>Сеньйор не призначений</Trans>
          </Missing>
        )}
        <ul {...guard}>
          {current.map((p) => (
            <PersonRow
              key={p.key}
              testId={ROW_TEST_ID[p.role]}
              name={p.displayName}
              avatarUrl={p.avatarUrl}
              userId={p.userId}
              viewerRole={viewerRole}
              note={i18n._(ROLE_LABEL_MESSAGES[p.role])}
              action={
                p.role === 'DROP' && open && canManageDrop ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={ROW_BUTTON}
                    aria-label={t`Відв’язати дропа від проєкту`}
                    data-testid="detach-drop-btn"
                    onClick={onDetachDrop}
                  >
                    <Trans>Відв’язати</Trans>
                  </Button>
                ) : p.member && canRemoveMembers ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={ROW_BUTTON}
                    aria-label={t`Прибрати зі складу: ${p.displayName}`}
                    data-testid="remove-member-btn"
                    onClick={() => onRemoveMember(p.member!)}
                  >
                    <Trans>Прибрати</Trans>
                  </Button>
                ) : null
              }
            />
          ))}
        </ul>
        {hasJunior ? null : (
          <Missing testId="effective-team-juniors-empty">
            <Trans>Джуніор не призначений</Trans>
          </Missing>
        )}
        {hasTeamHr ? (
          <p className="border-t border-border/60 py-2.5 text-[13px] leading-[18px] text-muted-foreground">
            <Trans>HR показано з поточної команди сеньйора.</Trans>
          </p>
        ) : null}
        {people.failed ? (
          <BlockFailure testId="project-people-error" busy={people.busy} onRetry={people.onRetry}>
            <Trans>Не вдалося завантажити людей, яких можна додати.</Trans>
          </BlockFailure>
        ) : null}
        {canAttachDrop ? (
          <div className="border-t border-border/60 py-1.5">
            {people.ready && dropCandidatesCount === 0 ? (
              <NobodyToOffer id="project-no-drops">
                <Trans>Немає доступних дропів</Trans>
              </NobodyToOffer>
            ) : null}
            <OfferButton
              label={t`Прив’язати дропа`}
              noneId="project-no-drops"
              count={people.ready ? dropCandidatesCount : null}
              testId="attach-drop-btn"
              onClick={onAttachDrop}
            />
          </div>
        ) : null}
      </Section>

      {left.length > 0 ? (
        <Section testId="project-left-members" title={<Trans>Залишили проєкт</Trans>}>
          <ul>
            {left.map((m) => (
              <PersonRow
                key={m.id}
                name={m.displayName}
                avatarUrl={m.avatarUrl}
                userId={m.userId}
                viewerRole={viewerRole}
                note={
                  <>
                    {i18n._(ROLE_LABEL_MESSAGES[m.role])},{' '}
                    <span className="tabular-nums">
                      <Trans>дата виходу: {formatDate(m.leftAt!, locale)}</Trans>
                    </span>
                  </>
                }
              />
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  )
}
