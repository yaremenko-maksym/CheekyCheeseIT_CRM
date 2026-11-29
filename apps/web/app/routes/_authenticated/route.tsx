import { createFileRoute, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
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
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { OnboardingStatusDto } from '@crm/shared'

// Task 7.6c: awaited before the next route renders, so a session that changed under the open page
// (another tab's sign-in) never paints the previous account's cached rows. A hover preload renders
// nothing, so it sends no check (PR #1330 CR-M-1). This layout is already active on a hover inside
// the CRM, so the router passes it `preload: false` (CR-M-2); `context.isNavigation` tells a real
// load from a preload by identity instead (`lib/router-context.ts`), so it covers `preload: true`
// too and no spelling of a real URL can skip the check (SR-M-1, CR-M-3).
const revalidateSession = createSessionRevalidator(queryClient)

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: ({ location, context }) =>
    context.isNavigation(location) ? revalidateSession(location.pathname) : undefined,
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

  // Onboarding gate completeness — gates post-onboarding queries in header.
  const { isComplete: onboardingComplete } = useOnboardingGate()

  // Onboarding gate: fetch status after user is authenticated
  const { data: onboardingStatus } = useQuery<OnboardingStatusDto>({
    queryKey: ['onboarding-status'],
    queryFn: fetchOnboardingStatus,
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
  })

  // Redirect to onboarding if contract or ToS not completed
  useEffect(() => {
    if (!onboardingStatus) return
    const onOnboardingRoute = location.pathname.startsWith('/onboarding')
    if ((onboardingStatus.requiresContract || onboardingStatus.requiresTos) && !onOnboardingRoute) {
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
  useEffect(() => {
    if (isLoading || !user) return
    const path = location.pathname
    if (path.startsWith('/onboarding')) return
    if (!isRouteAllowed(path, user.role)) {
      void navigate({ to: resolveRoleHome(user.role), replace: true })
    }
  }, [user, isLoading, location.pathname, navigate])

  // Backlog 433: an account switch found on a route change purges at once but refetches only here,
  // after the commit that unmounted the page being left, so its queries never ask as the new user.
  const routerIdle = useRouterState({ select: (s) => s.status === 'idle' })
  useEffect(() => {
    if (routerIdle) revalidateSession.settled()
  }, [routerIdle, location.href])

  if (isLoading) {
    return (
      <div className="flex h-screen flex-col bg-background">
        <header className="shrink-0 border-b border-border/60 px-4 py-2.5 sm:px-6">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-7 w-40 rounded-md" />
            <div className="flex items-center gap-1">
              <Skeleton className="h-8 w-8 rounded-full" />
              <Skeleton className="h-8 w-8 rounded-full" />
              <Skeleton className="ml-1 hidden h-8 w-36 rounded-md lg:block" />
              <Skeleton className="h-8 w-8 rounded-full lg:hidden" />
            </div>
          </div>
        </header>
        <div className="flex flex-1 overflow-hidden">
          <div className="hidden w-52 shrink-0 border-r border-border/60 p-2 pt-3 md:block">
            <div className="flex flex-col gap-0.5">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-9 rounded-md" />
              ))}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-4 md:p-6 lg:p-8">
            <div className="space-y-4">
              <Skeleton className="h-8 w-48 rounded-md" />
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-32 rounded-xl" />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (!user) return null

  // AC6: onboarding route renders only the <Outlet /> — no sidebar, no header.
  // Computed here (not inside useEffect) so it is available at render time.
  const onOnboardingRoute = location.pathname.startsWith('/onboarding')
  if (onOnboardingRoute) {
    // Edge case: if the admin is impersonating a user who hasn't completed
    // onboarding, the impersonation banner must still be accessible so the
    // admin can return to their own session without being trapped.
    return (
      <div className="flex flex-col min-h-screen">
        {user.impersonating && <ImpersonationBanner user={user} onStopped={() => {}} />}
        <Outlet />
      </div>
    )
  }

  return (
    <AppShell
      user={user}
      onboardingComplete={onboardingComplete}
      slots={{
        palette: <CommandPalette user={user} />,
        shortcuts: <ShortcutsSheet user={user} />,
      }}
      banners={
        <>
          {/* Banner stack: impersonation is pinned first (shell-v2 §2 «Shell states»). */}
          {user.impersonating && <ImpersonationBanner user={user} onStopped={() => {}} />}
          {onboardingStatus?.tosUpdateAvailable && !onboardingStatus.requiresTos && (
            <TosUpdateBanner />
          )}
        </>
      }
    >
      <Outlet />
    </AppShell>
  )
}
