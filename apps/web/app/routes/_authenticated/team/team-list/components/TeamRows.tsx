import { useRef } from 'react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { Link, useNavigate } from '@tanstack/react-router'
import type { TeamDto } from '@crm/shared'
import { Badge } from '@/components/ui/badge'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { FOCUS_RING } from '../../../users/components/UsersTouchRow'
import { useElementWidth } from '../../../users/use-desk-layout'
import { TEAM_TRACK, teamColumns, teamLead, teamProjects, type TeamColumn } from '../teams-search'

const SKELETON_ROWS = 6

const MEMBERS = msg`{n, plural, one {# учасник} few {# учасники} many {# учасників} other {# учасника}}`

function ArchivedPill() {
  return (
    <Badge
      variant="outline"
      data-testid="team-archived-badge"
      // Stryker disable next-line StringLiteral: colours only, the word says it
      className="border-amber-500/30 bg-amber-500/10 text-amber-500"
    >
      <Trans>В архіві</Trans>
    </Badge>
  )
}

/** `restored`: brought back on this screen, its row in the archive stays and says so. */
export function TeamStatusPill({ archived, restored }: { archived: boolean; restored?: boolean }) {
  if (restored)
    return (
      <Badge variant="status-active">
        <Trans>Відновлено</Trans>
      </Badge>
    )
  return archived ? (
    <ArchivedPill />
  ) : (
    <Badge variant="status-active">
      <Trans>Активна</Trans>
    </Badge>
  )
}

export function NoLead({ of }: { of: TeamDto['type'] }) {
  return of === 'DROP' ? <Trans>Дропа не призначено</Trans> : <Trans>Сеньйора не призначено</Trans>
}

const hrNames = (team: TeamDto): string =>
  team.members
    .filter(({ role }) => role === 'HR')
    .map(({ displayName }) => displayName)
    .join(', ')

/** The first two letters of the name: a team is one name, not a first and a last one. */
export const teamInitials = (name: string): string =>
  Array.from(name.trim()).slice(0, 2).join('').toUpperCase()

/** The one selection cue of a list beside its record; the link in the row says `aria-current`. */
const SELECTED =
  // Stryker disable next-line StringLiteral: colours only, the link says `aria-current`
  'data-[selected=true]:bg-accent data-[selected=true]:shadow-[inset_2px_0_0_var(--primary)]'

interface RowProps {
  team: TeamDto
  selected: boolean
  restored: boolean
}

function TouchRow({ team, selected, restored }: RowProps) {
  const { i18n } = useLingui()
  const lead = teamLead(team)?.displayName
  const hrs = hrNames(team)
  const archived = team.archivedAt !== null && !restored
  const badge =
    archived || restored ? (
      <TeamStatusPill archived restored={restored} />
    ) : team.type === 'DROP' ? (
      <Badge variant="outline">{i18n._(ROLE_LABEL_MESSAGES.DROP)}</Badge>
    ) : null
  return (
    <li
      data-testid={`team-card-${team.id}`}
      data-archived={archived}
      data-selected={selected}
      className={cn(
        SELECTED,
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        'group relative [&+li]:before:absolute [&+li]:before:left-15 [&+li]:before:right-0 [&+li]:before:top-0 [&+li]:before:h-px [&+li]:before:bg-border',
      )}
    >
      <Link
        to="/team/$teamId"
        params={{ teamId: team.id }}
        search
        aria-current={selected ? 'page' : undefined}
        className={cn(
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          'grid min-h-[88px] grid-cols-[36px_minmax(0,1fr)_minmax(88px,auto)] content-start gap-x-2 rounded-2xl px-4 py-3 text-[13px] leading-5 text-muted-foreground active:bg-accent focus-visible:ring-inset',
          FOCUS_RING,
        )}
      >
        <span
          aria-hidden
          className="row-span-3 flex size-9 items-center justify-center rounded-[10px] bg-primary/15 text-[13px] font-bold text-primary group-data-[archived=true]:bg-muted group-data-[archived=true]:text-muted-foreground"
        >
          {teamInitials(team.name)}
        </span>
        <span
          data-testid="team-name"
          className={cn(
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            'text-base leading-6 font-semibold text-foreground [overflow-wrap:anywhere] group-data-[archived=true]:text-muted-foreground',
            // Stryker disable next-line ConditionalExpression,LogicalOperator,EqualityOperator,StringLiteral: layout only; happy-dom computes no layout
            badge === null && 'col-span-2',
          )}
        >
          {team.name}
        </span>
        {badge && (
          <span data-testid="team-badge" className="justify-self-end">
            {badge}
          </span>
        )}
        <span className="[overflow-wrap:anywhere]">
          {lead === undefined ? (
            <NoLead of={team.type} />
          ) : team.type === 'DROP' ? (
            <Trans>Дроп: {lead}</Trans>
          ) : (
            <Trans>Сеньйор: {lead}</Trans>
          )}
        </span>
        <span className="justify-self-end whitespace-nowrap tabular-nums">
          {i18n._(MEMBERS.id, { n: team.members.length })}
        </span>
        <span className="col-span-2 col-start-2 [overflow-wrap:anywhere]">
          {hrs ? <Trans>HR: {hrs}</Trans> : <Trans>HR не призначено</Trans>}
        </span>
      </Link>
    </li>
  )
}

// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const CARD = 'overflow-hidden rounded-2xl border border-border bg-card'

/** Phone and tablet: one card of rows, each a link to its team. */
export function TeamsTouchList({
  teams,
  busy,
  selectedId,
  restored,
}: {
  /** `null`: the skeleton. */
  teams: readonly TeamDto[] | null
  busy: boolean
  /** The team shown beside the list. */
  selectedId?: string | undefined
  /** Brought back on this screen: their rows stay and say so. */
  restored: ReadonlySet<string>
}) {
  if (!teams) {
    return (
      <div aria-hidden className={CARD}>
        {Array.from({ length: SKELETON_ROWS }, (_, at) => (
          <div
            key={at}
            className="grid h-[88px] grid-cols-[36px_1fr] content-start gap-x-2 border-b border-border px-4 py-3 last:border-b-0"
          >
            <Skeleton className="row-span-3 size-9 rounded-[10px]" />
            <Skeleton className="my-1 h-4 w-2/5" />
            <Skeleton className="my-1 h-3 w-3/5" />
            <Skeleton className="my-1 h-3 w-1/2" />
          </div>
        ))}
      </div>
    )
  }
  return (
    <ul data-testid="teams-list" aria-busy={busy || undefined} className={CARD}>
      {teams.map((team) => (
        <TouchRow
          key={team.id}
          team={team}
          selected={team.id === selectedId}
          restored={restored.has(team.id)}
        />
      ))}
    </ul>
  )
}

const HEAD: Record<TeamColumn, MessageDescriptor> = {
  lead: msg`Сеньйор або дроп`,
  hr: msg`HR`,
  members: msg`Учасники`,
  projects: msg`Проєкти`,
  status: msg`Статус`,
}
/** Numbers stand right, under a head that does the same. */
// Stryker disable next-line ArrowFunction: layout only; happy-dom computes no layout
const numeric = (key: TeamColumn) =>
  // Stryker disable next-line all: layout only; happy-dom computes no layout
  (key === 'members' || key === 'projects') && 'text-right tabular-nums'
const TD =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'h-[52px] px-2 py-2 align-top text-sm leading-5 [overflow-wrap:anywhere] first:pl-4 last:pr-4'

function DeskRow({
  team,
  columns,
  counts,
  selected,
  restored,
}: RowProps & {
  columns: readonly TeamColumn[]
  counts: ReadonlyMap<string, number> | undefined
}) {
  const { i18n } = useLingui()
  const navigate = useNavigate()
  const lead = teamLead(team)
  const archived = team.archivedAt !== null && !restored
  const cell: Record<TeamColumn, React.ReactNode> = {
    lead: lead ? (
      <>
        <span className="block">{lead.displayName}</span>
        <span className="block text-[13px] text-muted-foreground">
          {i18n._(ROLE_LABEL_MESSAGES[lead.role])}
        </span>
      </>
    ) : (
      <span className="text-muted-foreground">
        <NoLead of={team.type} />
      </span>
    ),
    hr: hrNames(team) || (
      <span className="text-muted-foreground">
        <Trans>HR не призначено</Trans>
      </span>
    ),
    members: team.members.length,
    // Empty until the projects are loaded: a zero would be a claim.
    projects: counts && teamProjects(team, counts),
    status: <TeamStatusPill archived={archived} restored={restored} />,
  }
  return (
    <tr
      data-testid={`team-card-${team.id}`}
      data-archived={archived}
      data-selected={selected}
      // The link in the name is the way in for the keyboard; a mouse may press anywhere in the row.
      onClick={(event) => {
        if ((event.target as Element).closest('a')) return
        void navigate({ to: '/team/$teamId', params: { teamId: team.id }, search: true })
      }}
      className={cn(
        SELECTED,
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        'group cursor-pointer border-b border-border/80 last:border-b-0 hover:bg-accent',
      )}
    >
      <td className={TD}>
        <Link
          to="/team/$teamId"
          params={{ teamId: team.id }}
          search
          aria-current={selected ? 'page' : undefined}
          data-testid="team-name"
          className={cn(
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            'inline-block min-h-6 rounded-sm font-semibold [overflow-wrap:anywhere] hover:underline pointer-coarse:min-h-11 group-data-[archived=true]:text-muted-foreground',
            FOCUS_RING,
          )}
        >
          {team.name}
        </Link>
      </td>
      {columns.map((key) => (
        <td key={key} data-column={key} className={cn(TD, numeric(key))}>
          {cell[key]}
        </td>
      ))}
    </tr>
  )
}

/** Desktop: the dense table; the columns leave from the right when the room is short. */
export function TeamsDeskTable({
  teams,
  counts,
  busy,
  selectedId,
  restored,
}: {
  /** `null`: the skeleton. */
  teams: readonly TeamDto[] | null
  /** Active projects by senior; `undefined` until they are loaded. */
  counts: ReadonlyMap<string, number> | undefined
  busy: boolean
  /** The team shown in the panel beside the table. */
  selectedId?: string | undefined
  /** Brought back on this screen: their rows stay and say so. */
  restored: ReadonlySet<string>
}) {
  const { i18n } = useLingui()
  const card = useRef<HTMLDivElement>(null)
  const columns = teamColumns(useElementWidth(card))
  return (
    <div
      ref={card}
      // The scrollbar keeps its room, so a short and a long list have the same columns.
      className="max-h-full overflow-y-auto rounded-xl border border-border bg-card [scrollbar-gutter:stable]"
    >
      <table
        data-testid="teams-table"
        aria-busy={busy || undefined}
        className="w-full table-fixed border-collapse"
      >
        <colgroup>
          <col />
          {columns.map((key) => (
            // The 16 px between the tracks are the padding of the cells.
            <col key={key} style={{ width: TEAM_TRACK[key] + 16 }} />
          ))}
        </colgroup>
        <thead className="sticky top-0 bg-card text-[13px] text-muted-foreground shadow-[inset_0_-1px_0_var(--border)]">
          <tr>
            <th scope="col" className="h-9 pl-4 pr-2 text-left font-medium">
              <Trans>Команда</Trans>
            </th>
            {columns.map((key) => (
              <th
                key={key}
                scope="col"
                className={cn(
                  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                  'h-9 px-2 text-left font-medium last:pr-4',
                  numeric(key),
                )}
              >
                {i18n._(HEAD[key])}
              </th>
            ))}
          </tr>
        </thead>
        <tbody aria-hidden={teams ? undefined : true}>
          {teams
            ? teams.map((team) => (
                <DeskRow
                  key={team.id}
                  team={team}
                  columns={columns}
                  counts={counts}
                  selected={team.id === selectedId}
                  restored={restored.has(team.id)}
                />
              ))
            : Array.from({ length: SKELETON_ROWS }, (_, at) => (
                <tr key={at} className="border-b border-border/80 last:border-b-0">
                  {[null, ...columns].map((key) => (
                    // Two lines of the lead and the padding: the height of a loaded row.
                    // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                    <td key={key} className={cn(TD, 'h-14')}>
                      <Skeleton className="my-1 h-4 w-3/5" />
                    </td>
                  ))}
                </tr>
              ))}
        </tbody>
      </table>
    </div>
  )
}
