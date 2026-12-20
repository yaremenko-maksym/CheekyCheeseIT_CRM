import {
  createFileRoute,
  Outlet,
  redirect,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AuthProvider, createSessionRevalidator } from '@/context/auth'
import { queryClient } from '@/lib/query-client'
import { NotificationsProvider } from '@/context/notifications'
import { fetchOnboardingStatus, useOnboardingGate } from '@/context/onboarding'
import { useEffect } from 'react'
import { useAuth } from '@/context/auth'
import { isRouteAllowed, resolveRoleHome } from '@/lib/route-access'
import { AppShell } from '@/components/shell/AppShell'
import { CommandPalette } from '@/components/shell/CommandPalette'
import { ShortcutsSheet } from '@/components/shell/ShortcutsSheet'
import { TosUpdateBanner } from '@/components/onboarding/TosUpdateBanner'
import { ImpersonationBanner } from '@/components/layout/ImpersonationBanner'
import { ShellLoading } from '@/components/shell/ShellLoading'
import { UploadIndicator } from '@/components/shell/UploadIndicator'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Skeleton } from '@/components/ui/skeleton'
import type { OnboardingStatusDto } from '@crm/shared'

// Task 7.6c: awaited before the next route renders, so a session that changed under the open page
// (another tab's sign-in) never paints the previous account's cached rows. A hover preload renders
// nothing, so it sends no check (PR #1330 CR-M-1). This layout is already active on a hover inside
// the CRM, so the router passes it `preload: false` (CR-M-2); `context.isNavigation` tells a real
// load from a preload by identity instead (`lib/router-context.ts`), so it covers `preload: true`
// too and no spelling of a real URL can skip the check (SR-M-1, CR-M-3).
const revalidateSession = createSessionRevalidator(queryClient)

const requiresOnboarding = (status: OnboardingStatusDto | undefined) =>
  !!status && (status.requiresContract || status.requiresTos)

// Backlog 194: a user known to need onboarding is turned back before the page he asked for loads.
// Read from the cache only, after the session check has purged a previous account's answer: asking
// here would add a request and a wait to every navigation while the status is failing. A status not
// in yet (first load, account switch) is the layout's to wait for, see `awaitingOnboarding`: the
// first `auth/me` must not be asked before the root restores the persisted cache (SR-M-1).
async function enterCrm(pathname: string) {
  await revalidateSession(pathname)
  if (pathname.startsWith('/onboarding')) return
  // An answer marked out of date does not turn him back: when the refetch after the last wizard step
  // fails, the old "required" would keep him on a wizard that never asks again (PR #1730 CR-M-1).
  // The layout still holds the page on it and sends him to a wizard that mounts anew and asks.
  const status = queryClient.getQueryState<OnboardingStatusDto>(['onboarding-status'])
  if (!status?.isInvalidated && requiresOnboarding(status?.data)) {
    throw redirect({ to: '/onboarding' })
  }
}

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: ({ location, context }) =>
    context.isNavigation(location) ? enterCrm(location.pathname) : undefined,
  component: CrmRoot,
})

function CrmRoot() {
  return (
    <AuthProvider>
      <NotificationsProvider>
        <TooltipProvider delayDuration={150}>
          <CrmLayout />
        </TooltipProvider>
      </NotificationsProvider>
    </AuthProvider>
  )
}

function CrmLayout() {
  const { user, isLoading } = useAuth()
  const navigate = useNavigate()
  // The RENDERED location, not the one still loading: `beforeLoad` awaits the session check, and a
  // branch swap (onboarding vs full layout) on a pending path remounts the page still shown, whose
  // own redirect then cancels that load, over and over (PR #1330 QA-HIGH-1, React #185).
  const location = useRouterState({ select: (s) => s.resolvedLocation ?? s.location })
  // The page the router has committed. Also makes this layout render with every commit, so the gate
  // below decides before that page mounts: after an account switch the purged status only notifies
  // a task later, and the page would mount on the old account's answer (backlog 194).
  const committedPage = useRouterState({ select: (s) => s.matches.at(-1)?.id })

  // Onboarding gate completeness — gates post-onboarding queries in header.
  const { isComplete: onboardingComplete, isError: onboardingError } = useOnboardingGate()

  // Onboarding gate: fetch status after user is authenticated
  const { data: onboardingStatus, isFetched: onboardingAnswered } = useQuery<OnboardingStatusDto>({
    queryKey: ['onboarding-status'],
    queryFn: fetchOnboardingStatus,
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
  })

  // Redirect to onboarding if contract or ToS not completed
  useEffect(() => {
    if (requiresOnboarding(onboardingStatus) && !location.pathname.startsWith('/onboarding')) {
      void navigate({ to: '/onboarding' })
    }
  }, [onboardingStatus, location.pathname, navigate])

  useEffect(() => {
    if (!isLoading && !user) {
      void navigate({ to: '/login' })
    }
  }, [user, isLoading, navigate])

  // Declarative role route-guard (task §4, security: front-only gating fix).
  // Defense-in-depth ПОВЕРХ backend RBAC: если роль попала по прямому URL на
  // запрещённый раздел — редиректим на её дом. Источник истины ролей —
  // lib/route-access (та же карта, что NAV_ITEMS). Onboarding-роуты исключены:
  // их гейтит отдельный onboarding-flow выше. Backend RBAC НЕ ослаблен.
  //
  // Manual QA round 4 QA-L-1: the onboarding gate wins. The guard waits for the onboarding status and
  // leaves a not-onboarded user to the onboarding redirect above, so he never mounts his role home
  // first (its queries would be refused, 403). A failed status still sends him to his role home.
  // Round 6: a failed refetch keeps the last data, so a known "onboarding required" still waits.
  const onboardingRequired = requiresOnboarding(onboardingStatus)
  useEffect(() => {
    if (isLoading || !user) return
    const path = location.pathname
    if (path.startsWith('/onboarding')) return
    if (onboardingRequired) return
    if (!onboardingComplete && !onboardingError) return
    if (!isRouteAllowed(path, user.role)) {
      void navigate({ to: resolveRoleHome(user.role), replace: true })
    }
  }, [
    user,
    isLoading,
    location.pathname,
    navigate,
    onboardingComplete,
    onboardingError,
    onboardingRequired,
  ])

  // Backlog 433: an account switch found on a route change purges at once but refetches only here,
  // after the commit that unmounted the page being left, so its queries never ask as the new user.
  const routerIdle = useRouterState({ select: (s) => s.status === 'idle' })
  useEffect(() => {
    if (routerIdle) revalidateSession.settled()
  }, [routerIdle, location.href])

  // OD-4: the v2 chrome with the loaded shell's geometry, so nothing moves when the session resolves.
  if (isLoading) return <ShellLoading />

  if (!user) return null

  // Shown in every branch below, so an admin acting as another user can always return to his own
  // session, also while the onboarding gate holds the page (PR #1730 SR-L-1).
  const impersonationBanner = user.impersonating && (
    <ImpersonationBanner user={user} onStopped={() => {}} />
  )

  // AC6: onboarding route renders only the <Outlet /> — no sidebar, no header.
  // Computed here (not inside useEffect) so it is available at render time.
  const onOnboardingRoute = location.pathname.startsWith('/onboarding')
  if (onOnboardingRoute) {
    // The router commits the next page before it resolves the location: a page entered from the
    // wizard must not mount in this ungated branch (backlog 194).
    // Stryker disable next-line OptionalChaining: this layout is itself a match, so the list is never empty; `?.` only satisfies the type of `at(-1)`
    if (!committedPage?.startsWith('/_authenticated/onboarding'))
      return <ShellLoading banners={impersonationBanner} />
    return (
      <div className="flex flex-col min-h-dvh">
        {impersonationBanner}
        <Outlet />
      </div>
    )
  }

  // Backlog 194: no page and no header widget mounts until the status has answered, and none at all
  // for a user on his way to /onboarding: the API refuses their queries (403). `isFetched`, not
  // `isPending`: a retry puts a failed query back to pending, which would unmount a page already let
  // in, over and over. A failed status lets the page in. The API never gates an ADMIN.
  const awaitingOnboarding = user.role !== 'ADMIN' && !onboardingAnswered
  if (awaitingOnboarding || onboardingRequired)
    return <ShellLoading banners={impersonationBanner} />

  return (
    <AppShell
      user={user}
      onboardingComplete={onboardingComplete}
      slots={{
        uploads: <UploadIndicator />,
        palette: <CommandPalette user={user} />,
        shortcuts: <ShortcutsSheet user={user} />,
      }}
      banners={
        <>
          {/* Banner stack: impersonation is pinned first (shell-v2 §2 «Shell states»). */}
          {impersonationBanner}
          {onboardingStatus?.tosUpdateAvailable && !onboardingStatus.requiresTos && (
            <TosUpdateBanner />
          )}
        </>
      }
    >
      {/* a route outside the role's map never mounts (its queries would be refused) while the
          guard above decides where he goes */}
      {isRouteAllowed(location.pathname, user.role) ? (
        <Outlet />
      ) : (
        <div data-testid="route-guard-pending" aria-busy="true" className="flex-1 px-6 py-4">
          <Skeleton className="h-28 w-full rounded-lg" />
        </div>
      )}
    </AppShell>
  )
}
