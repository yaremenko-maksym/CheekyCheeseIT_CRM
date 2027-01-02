import { useEffect, useLayoutEffect, useRef } from 'react'
import { createFileRoute, Outlet, useNavigate, useParams } from '@tanstack/react-router'
import { UsersRound } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { cn } from '@/lib/utils'
import { TeamsPage } from './team-list/TeamsPage'
import { parseTeamsSearch, patchTeamsSearch } from './team-list/teams-search'
import { useTeamsCreate } from './team-list/use-teams-create'
import { useTeamFrame } from './use-team-frame'

/** The list and the team are one screen (teams.md, Design), so the list outlives a selection. */
// Stryker disable next-line StringLiteral: the generated route tree sets the path; this literal only types it.
export const Route = createFileRoute('/_authenticated/team')({
  validateSearch: parseTeamsSearch,
  component: TeamsRoute,
})

/**
 * An old `?archived=true` is already read as `status=archived`; the address follows, without a
 * history entry. The raw address is asked: the validated search has no `archived` any more.
 */
function followOldAddress(navigate: ReturnType<typeof useNavigate>) {
  if (new URLSearchParams(window.location.search).has('archived')) {
    // What the updater is given still has `archived` beside what it was read as.
    // Stryker disable next-line StringLiteral: equivalent, the router reads an empty target as the page it is on
    void navigate({ to: '.', search: (prev) => parseTeamsSearch(prev), replace: true })
  }
}

function TeamsRoute() {
  // The router puts the raw address under the checked one: a dropped bad value is still in it.
  const search = parseTeamsSearch({ ...Route.useSearch() })
  const navigate = useNavigate()
  const { teamId } = useParams({ strict: false })
  const kind = useTeamFrame()
  const { button, ask, forms } = useTeamsCreate()
  const listShown = !teamId || kind !== 'page'

  // Stryker disable next-line ArrayDeclaration: equivalent, the router keeps one navigate for the route
  useEffect(() => followOldAddress(navigate), [navigate])

  // A team picked in the list takes the focus: the rest of the table is not between it and a
  // keyboard. The panel closes with the focus in it: it goes to the row it was opened from.
  const last = useRef(teamId)
  useLayoutEffect(() => {
    const before = last.current
    last.current = teamId
    if (teamId === before) return
    // A page that is gone by then has neither of them, and nothing takes the focus.
    requestAnimationFrame(() => {
      if (teamId) {
        document
          .querySelector<HTMLElement>('[data-testid="team-detail-page"]')
          ?.focus({ preventScroll: true })
      } else if (document.activeElement === document.body) {
        document.querySelector<HTMLElement>(`[data-testid="team-card-${before}"] a`)?.focus()
      }
    })
  }, [teamId])

  // One tree for every width, not `TwoPane`: the list and the team keep their places in it, so a
  // rotated tablet mounts neither of them again and asks for nothing.
  return (
    <div className="flex h-full min-h-0 w-full">
      {listShown ? (
        <div
          key="list"
          data-testid="teams-pane"
          className={cn(
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            'h-full min-h-0 min-w-0',
            // Stryker disable next-line StringLiteral,ConditionalExpression,EqualityOperator: layout only; happy-dom computes no layout
            kind === 'pane' ? 'w-[440px] shrink-0 border-r border-border' : 'flex-1',
          )}
        >
          <TeamsPage
            search={search}
            selectedId={teamId}
            createButton={button}
            onCreate={ask}
            onSearchChange={(patch, opts) =>
              // Typing replaces, so there is no history entry for a letter; any other change pushes.
              void navigate({
                // Stryker disable next-line StringLiteral: equivalent, the router reads an empty target as the page it is on
                to: '.',
                search: (prev) => patchTeamsSearch(parseTeamsSearch(prev), patch),
                replace: opts?.replace ?? false,
              })
            }
          />
        </div>
      ) : null}
      {teamId ? (
        <div
          key="team"
          className={cn(
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            'h-full min-h-0 min-w-0',
            // Stryker disable next-line StringLiteral,ConditionalExpression,EqualityOperator: layout only; happy-dom computes no layout
            kind === 'panel' ? 'w-[480px] shrink-0 border-l border-border' : 'flex-1',
            // Drawn in a layer over the page: here it takes no room from the table.
            kind === 'modal' && 'hidden',
          )}
        >
          <Outlet />
        </div>
      ) : kind === 'pane' ? (
        <div
          key="none"
          data-testid="team-pane-empty"
          className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground"
        >
          <UsersRound aria-hidden className="size-7" />
          <h2 className="text-[15px] leading-5">
            <Trans>Оберіть команду зі списку</Trans>
          </h2>
        </div>
      ) : null}
      {forms}
    </div>
  )
}
