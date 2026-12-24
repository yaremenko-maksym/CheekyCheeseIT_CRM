import { useEffect } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { TeamsPage } from './team-list/TeamsPage'
import { parseTeamsSearch, patchTeamsSearch } from './team-list/teams-search'

export const Route = createFileRoute('/_authenticated/team/')({
  validateSearch: parseTeamsSearch,
  component: TeamsRoute,
})

function TeamsRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()

  // An old `?archived=true` is already read as `status=archived`; the address follows, without a
  // history entry. The raw address is asked: the validated search has no `archived` any more.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('archived')) {
      void navigate({ search: (prev) => prev, replace: true })
    }
    // Stryker disable next-line ArrayDeclaration: equivalent, the router keeps one navigate for the route
  }, [navigate])

  return (
    <TeamsPage
      search={search}
      onSearchChange={(patch, opts) =>
        // Typing replaces, so there is no history entry for a letter; any other change pushes.
        void navigate({
          search: (prev) => patchTeamsSearch(prev, patch),
          replace: opts?.replace ?? false,
        })
      }
    />
  )
}
