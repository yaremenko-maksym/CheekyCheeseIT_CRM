import { useState, type ReactNode } from 'react'
import { useMatches, useRouterState } from '@tanstack/react-router'
import type { SessionUser } from '@crm/shared'
import { useRoutePending } from '@/hooks/use-route-pending'
import { ByDevice, useDeviceClass } from '@/hooks/use-device-class'
import { useStandalone } from '@/hooks/use-standalone'
import { NavSidebar } from '@/components/crm/nav-sidebar'
import { MobileTabBar } from './MobileTabBar'
import { PageSkeleton } from './ShellLoading'
import { TabletRail } from './TabletRail'
import { TopBar, type TopBarSlots } from './TopBar'
import { SHELL_CONTENT_CLASS, SHELL_CONTENT_ID, readCollapsed, writeCollapsed } from './shell-ids'
import { useEdgeSwipeBack } from './use-edge-swipe-back'

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    /** Opts the page out of the shell's `max-w-6xl` cap (full-width tables with a docked panel). */
    fullWidth?: boolean
  }
}

interface AppShellProps {
  user: SessionUser
  /** False while onboarding is incomplete: gates the bell and the avatar thumbnail queries. */
  onboardingComplete: boolean
  banners?: ReactNode
  slots?: TopBarSlots
  /** The route Outlet. */
  children: ReactNode
}

/**
 * App shell v2. `ByDevice` picks the chrome only (sidebar, rail, top bar, tab bar); they are
 * siblings of ONE content container that is the same element on every class, so crossing a
 * breakpoint never remounts the route content (the Outlet is never inside a `ByDevice` branch).
 */
export function AppShell({
  user,
  onboardingComplete,
  banners,
  slots = {},
  children,
}: AppShellProps) {
  const device = useDeviceClass()
  const standalone = useStandalone()
  useEdgeSwipeBack(standalone && device === 'mobile')
  const [collapsed, setCollapsed] = useState(readCollapsed)
  // A page change waiting on the router (session check, loaders) keeps the old match rendered
  // while the top bar already names the new page: past the pending delay the content area shows
  // the generic skeleton instead. Search-only changes keep their page.
  const changingPage = useRouterState({
    select: (s) =>
      s.location.pathname !== s.resolvedLocation?.pathname &&
      // Stryker disable next-line ConditionalExpression: outside 'pending' the router has already set resolvedLocation to location (one batch on resolve), so the pathnames only differ while pending
      s.status === 'pending',
  })
  const { showSkeleton } = useRoutePending(changingPage)
  const fullWidth = useMatches({ select: (ms) => ms.some((m) => m.staticData.fullWidth === true) })

  const toggleCollapsed = () =>
    setCollapsed((prev) => {
      writeCollapsed(!prev)
      return !prev
    })

  const topBar = (variant: 'mobile' | 'tablet' | 'desktop') => (
    <TopBar variant={variant} slots={slots} bellEnabled={onboardingComplete} banners={banners} />
  )

  return (
    <div className="flex h-dvh bg-background text-foreground">
      <ByDevice
        mobile={null}
        tablet={
          <TabletRail user={user} quickAdd={slots.quickAdd} avatarEnabled={onboardingComplete} />
        }
        desktop={
          <NavSidebar
            user={user}
            collapsed={collapsed}
            onToggle={toggleCollapsed}
            palette={slots.palette}
            avatarEnabled={onboardingComplete}
          />
        }
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <ByDevice
          mobile={topBar('mobile')}
          // Stryker disable next-line StringLiteral: TopBar treats every variant other than 'mobile' and 'desktop' exactly like 'tablet', so '' renders the same bar.
          tablet={topBar('tablet')}
          desktop={topBar('desktop')}
        />
        <main
          id={SHELL_CONTENT_ID}
          data-testid="app-content"
          // Programmatic focus target (a dismissed toast returns focus here), never a Tab stop.
          tabIndex={-1}
          aria-busy={changingPage || undefined}
          className={SHELL_CONTENT_CLASS}
          style={{ scrollbarGutter: 'stable' }}
        >
          {showSkeleton ? <PageSkeleton data-testid="route-pending-skeleton" /> : null}
          {/* Hidden, not unmounted: a cancelled navigation returns to the page as it was. */}
          <div
            hidden={showSkeleton}
            // Stryker disable next-line StringLiteral: the full-width suffix only adds layout classes; jsdom computes no layout (the capped width is pinned by tests)
            className={`mx-auto flex h-full w-full min-w-0 flex-col${fullWidth ? '' : ' max-w-6xl'}`}
            data-testid="app-page"
          >
            {children}
          </div>
        </main>
      </div>
      <ByDevice
        mobile={
          <MobileTabBar
            user={user}
            quickAdd={slots.quickAdd}
            uploads={slots.uploads}
            avatarEnabled={onboardingComplete}
          />
        }
        desktop={null}
      />
    </div>
  )
}
