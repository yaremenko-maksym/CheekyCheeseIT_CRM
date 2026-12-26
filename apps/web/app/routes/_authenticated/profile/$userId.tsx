import { createFileRoute } from '@tanstack/react-router'
import { useEffect } from 'react'
import { z } from 'zod'
import { useAuth } from '@/context/auth'
import { UserProfileShell } from '@/components/user-profile/UserProfileShell'
// Security note: the synchronous guard below (before <UserProfileShell>) is a
// client-side defence-in-depth layer. The backend MUST enforce its own RBAC:
// any GET /api/users/:id or profile data endpoint must return 403 for JUNIOR
// accessing another user's data — the frontend guard is UX-only, not the real
// security boundary.

const searchSchema = z.object({
  tab: z
    .enum([
      'overview',
      'finance',
      'projects',
      'team',
      'interviews',
      'requisites',
      'documents',
      'contract',
      // task-resume-base — deep-linkable so HR can share a link to a senior's resume.
      'resume',
      // SR-L-3 (security-review, fix-round 2, PR #675): 'notifications' must
      // be a VALID search value here even though this route never renders
      // that tab — without it, `?tab=notifications` on a foreign profile
      // failed `validateSearch` outright (TanStack Router's search-parse
      // error boundary, not the app's own fallback-to-Overview logic AC1
      // describes for every other unavailable tab). Adding it here just
      // lets the value parse; `UserProfileShell`'s existing
      // `visibleTabs.includes(tab) ? tab : visibleTabs[0]` fallback (already
      // exercised for any other tab `view` mode doesn't have) does the
      // actual "→ Обзор" redirect — no new logic needed on this side.
      'notifications',
    ])
    .default('overview')
    // an unknown tab opens the overview, not the error page
    .catch('overview'),
})

export const Route = createFileRoute('/_authenticated/profile/$userId')({
  validateSearch: searchSchema,
  component: UserDetailPage,
})

function UserDetailPage() {
  const { userId } = Route.useParams()
  const { tab } = Route.useSearch()
  const navigate = Route.useNavigate()
  const { user } = useAuth()

  // JUNIOR may only view his own profile. Any attempt to navigate to a foreign profile (e.g. via a
  // link in ProjectRow or TeamTab) silently redirects back to /profile (own data).
  // MANAGER (manager-role plan PR 3) opens foreign profiles: the API scopes them and an
  // out-of-scope user renders the shell's forbidden / not-found state.
  const selfOnly = user?.role === 'JUNIOR'
  useEffect(() => {
    if (selfOnly && userId !== user.id) {
      void navigate({ to: '/profile', replace: true })
    }
  }, [selfOnly, user, userId, navigate])

  // While the redirect fires (or if user is not loaded yet) render nothing
  // to avoid a flash of foreign profile data.
  if (selfOnly && userId !== user.id) return null

  return (
    <UserProfileShell
      mode="view"
      userId={userId}
      tab={tab}
      onTabChange={(t) => navigate({ search: { tab: t as typeof tab } })}
    />
  )
}
