import { createFileRoute, Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { AuthProvider, createSessionRevalidator } from '@/context/auth'
import { queryClient } from '@/lib/query-client'
import { NotificationsProvider } from '@/context/notifications'
import { fetchOnboardingStatus, useOnboardingGate } from '@/context/onboarding'
import { LogOut, Menu, UserCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAuth } from '@/context/auth'
import { useLogout } from '@/lib/use-logout'
import { NavSidebar } from '@/components/crm/nav-sidebar'
import { isRouteAllowed, resolveRoleHome } from '@/lib/route-access'
import { BrandMark } from '@/components/brand-mark'
import { NotificationsBell } from '@/components/layout/notifications-bell'
import { UserAvatar } from '@/components/users/UserAvatar'
import { TosUpdateBanner } from '@/components/onboarding/TosUpdateBanner'
import { ImpersonationBanner } from '@/components/layout/ImpersonationBanner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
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
  const handleLogout = useLogout()
  const { t } = useLingui()
  // The RENDERED location, not the one still loading: `beforeLoad` awaits the session check, and a
  // branch swap (onboarding vs full layout) on a pending path remounts the page still shown, whose
  // own redirect then cancels that load, over and over (PR #1330 QA-HIGH-1, React #185).
  const location = useRouterState({ select: (s) => s.resolvedLocation ?? s.location })
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false
    return localStorage.getItem('sidebar-collapsed') === 'true'
  })
  const [mobileOpen, setMobileOpen] = useState(false)

  // Onboarding gate completeness — gates post-onboarding queries in header.
  const { isComplete: onboardingComplete, isError: onboardingError } = useOnboardingGate()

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
  //
  // Manual QA round 4 QA-L-1: the onboarding gate wins. The guard waits for the onboarding status and
  // leaves a not-onboarded user to the onboarding redirect above, so he never mounts his role home
  // first (its queries would be refused, 403). A failed status still sends him to his role home.
  // Round 6: a failed refetch keeps the last data, so a known "onboarding required" still waits.
  const onboardingRequired = !!onboardingStatus?.requiresContract || !!onboardingStatus?.requiresTos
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

  const handleToggle = () => {
    setCollapsed((prev) => {
      const next = !prev
      localStorage.setItem('sidebar-collapsed', String(next))
      return next
    })
  }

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
    <div className="relative flex h-screen flex-col bg-background text-foreground">
      {/* Ambient depth — three faint static blobs provide visual depth without
          any animation cost. Static divs: zero rAF schedule, zero GPU repaint
          per frame, zero main-thread blur recomputation. Position/size/colour
          preserved exactly; only the motion keyframe loops are removed.
          perf/bundle-animation: replaced motion.div + infinite scale/translate
          keyframes (caused continuous GPU blur repaints on every screen). */}
      <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-[10%] top-[10%] h-[520px] w-[520px] rounded-full bg-primary/[0.04] blur-[120px]" />
        <div className="absolute -right-[8%] bottom-[8%] h-[420px] w-[420px] rounded-full bg-amber-500/[0.03] blur-[110px]" />
        <div className="absolute left-1/3 top-1/2 h-[340px] w-[340px] rounded-full bg-primary/[0.025] blur-[100px]" />
      </div>

      <header className="shrink-0 sticky top-0 z-40 border-b border-border/60 bg-background/80 px-4 py-2.5 backdrop-blur-md sm:px-6">
        <div className="flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 shrink-0 cursor-pointer md:hidden"
              aria-label={t`Відкрити меню`}
              onClick={() => setMobileOpen(true)}
            >
              <Menu />
            </Button>
            <Link
              to="/"
              className="flex min-w-0 items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <BrandMark className="h-7 w-7 shrink-0 text-primary" />
              <span className="truncate font-semibold tracking-tight">CheekyCheeseIT</span>
            </Link>
            <Badge
              variant="outline"
              className="hidden shrink-0 border-border/70 text-[10px] font-medium uppercase tracking-wider text-muted-foreground sm:flex"
            >
              CRM
            </Badge>
          </div>

          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
            <NotificationsBell enabled={onboardingComplete} />

            {/* Identity block (name + email) — visible only on desktop ≥lg,
                faithful to design.png (text right-aligned, to the left of the
                avatar). Hidden on mobile/tablet to keep the header compact;
                the same displayName + email remain reachable inside the
                user-menu dropdown below (so identity is never unreachable).
                NOTE: this renders email a SECOND time in the DOM (the first
                is the dropdown label) — owner-approved per app-shell.md /
                design.png. The ui-invariants-pr56 E1 spec asserts a single
                email node and is expected to be updated by AutoTest. */}
            <div
              data-testid="header-user-identity"
              className="ml-1 hidden min-w-0 flex-col items-end leading-tight lg:flex"
            >
              <span className="truncate text-sm font-medium text-foreground">
                {user.displayName}
              </span>
              <span className="truncate text-xs text-muted-foreground">{user.email}</span>
            </div>

            <DropdownMenu>
              {/* `asChild` forwards the trigger's ref and onClick into the
                  child. UserAvatar is a function component without a
                  forwardRef wrapper, so we can't use it directly here —
                  Radix would lose the ref and the click would not toggle
                  the dropdown. A native <button> trivially handles refs +
                  keyboard a11y, and we render UserAvatar inside it for the
                  visual. */}
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t`Меню користувача`}
                  data-testid="header-user-menu-trigger"
                  className="ml-1 inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:h-8 sm:w-8"
                >
                  {/* Avatar trigger. displayName + email also appear in the
                      desktop identity block above (≥lg) and always in the
                      dropdown label (revealed on open). */}
                  <UserAvatar
                    // Suppress the thumbnail query while onboarding is
                    // incomplete: /api/documents/:id/thumbnail is blocked by
                    // OnboardingGuard for pre-onboarding non-ADMIN users and
                    // would produce a 403 console error.
                    avatarDocumentId={onboardingComplete ? (user.avatarDocumentId ?? null) : null}
                    avatarUrl={user.avatarUrl}
                    displayName={user.displayName}
                    className="h-8 w-8 shrink-0 ring-1 ring-border/60 [&_[data-slot=avatar-fallback]]:bg-primary/20 [&_[data-slot=avatar-fallback]]:text-xs [&_[data-slot=avatar-fallback]]:font-medium [&_[data-slot=avatar-fallback]]:text-primary"
                  />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel className="font-normal">
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">{user.displayName}</span>
                    <span className="text-xs text-muted-foreground break-all">{user.email}</span>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <div className="pointer-events-none">
                    <Badge
                      variant={
                        user.role.toLowerCase() as
                          'admin' | 'senior' | 'junior' | 'hr' | 'accountant' | 'drop'
                      }
                      data-testid="header-user-menu-role-badge"
                    >
                      {user.role}
                    </Badge>
                  </div>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link
                    to="/profile"
                    className="flex items-center gap-2 text-muted-foreground"
                    data-testid="header-user-menu-profile"
                  >
                    <UserCircle className="h-4 w-4" />
                    <Trans>Профіль</Trans>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <button
                    className="flex w-full items-center gap-2 text-muted-foreground"
                    data-testid="header-user-menu-logout"
                    onClick={handleLogout}
                  >
                    <LogOut className="h-4 w-4" />
                    <Trans>Вийти</Trans>
                  </button>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {/* Soft-notify banner: user accepted an older ToS version, new one available */}
      {onboardingStatus?.tosUpdateAvailable && !onboardingStatus.requiresTos && <TosUpdateBanner />}

      {/* Impersonation banner: shown when ADMIN is acting as another user */}
      {user.impersonating && <ImpersonationBanner user={user} onStopped={() => {}} />}

      <div className="flex flex-1 overflow-hidden">
        <NavSidebar
          user={user}
          collapsed={collapsed}
          onToggle={handleToggle}
          mobileOpen={mobileOpen}
          onMobileClose={() => setMobileOpen(false)}
        />
        <main
          className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background/40"
          style={{ scrollbarGutter: 'stable' }}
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
        </main>
      </div>
    </div>
  )
}
