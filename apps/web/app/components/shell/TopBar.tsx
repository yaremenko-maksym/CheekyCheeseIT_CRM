import type { ReactNode } from 'react'
import { useRouter, useRouterState } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import { cn } from '@/lib/utils'
import { NAV_GROUPS, navItemForPath, parentForPath } from '@/lib/nav-model'
import { useAuth } from '@/context/auth'
import { useStandalone } from '@/hooks/use-standalone'
import type { DeviceClass } from '@/hooks/use-device-class'
import { ADMIN_SECTIONS } from '@/routes/_authenticated/admin/components/sections'
import { NotificationsBell } from '@/components/layout/notifications-bell'
import { TOP_BAR_CLASS } from './shell-ids'

/** Mount points for later Wave 0 tasks; Task 0.9 renders none of them itself. */
// `palette` renders in the tablet bar only (desktop: the sidebar); `shortcuts` on tablet and desktop.
export interface TopBarSlots {
  palette?: ReactNode
  shortcuts?: ReactNode
  quickAdd?: ReactNode
  uploads?: ReactNode
}

interface TopBarProps {
  variant: DeviceClass
  slots?: TopBarSlots
  bellEnabled?: boolean
  /** The banner stack (impersonation first) pinned under the bar. */
  banners?: ReactNode
}

/** A pushed screen: one record (a path param, e.g. /projects/$projectId) or the page for a new one. */
function useIsPushed(): boolean {
  return useRouterState({
    select: (s) => {
      const leaf = s.matches[s.matches.length - 1]
      // Stryker disable next-line ConditionalExpression: a rendered route always has a leaf match; `leaf !== undefined` only narrows the type.
      return leaf !== undefined && (leaf.routeId.includes('/$') || leaf.routeId.endsWith('/new'))
    },
  })
}

/**
 * Top bar (shell-v2 §2 «Top bar», §3 pane header, §4 «Header»): title or breadcrumb, the
 * notifications bell, a back button, the later tasks' slots and the banner stack under it.
 */
// The title is not a heading: every legacy screen still renders its own <h1>, and two would
// compete for the page outline. The per-screen waves move the h1 into the bar.
export function TopBar({ variant, slots = {}, bellEnabled = true, banners }: TopBarProps) {
  const { t, i18n } = useLingui()
  const router = useRouter()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const pushed = useIsPushed()
  const standalone = useStandalone()
  const { user } = useAuth()
  const item = navItemForPath(pathname)
  // A phone has no strip of sections: the bar says which one is open and goes back to their list.
  const section =
    variant === 'mobile'
      ? ADMIN_SECTIONS.find(({ value }) => `${pathname}/`.startsWith(`/admin/${value}/`))
      : undefined
  const label = section ? (section.name ?? section.label) : item?.label
  const title = label ? i18n._(label) : ''
  const group = item?.group ? NAV_GROUPS.find((g) => g.id === item.group) : undefined

  // A pushed screen always has its back chevron. A tab root has none in the browser (Safari
  // draws its own); in the standalone PWA it gets one only when there is history to go back to.
  const canGoBack = router.history.canGoBack()
  // From 640 px a pushed page of the admin has a link back of its own.
  const ownBack = pushed && variant !== 'mobile' && item?.id === 'admin'
  const showBack = !ownBack && (section !== undefined || pushed || (standalone && canGoBack))
  const goBack = () => {
    const parent = parentForPath(pathname, user?.role)
    // The history may hold the page that was opened from this section, or its editor.
    if (section && !pushed) void router.navigate({ to: '/admin', replace: true })
    else if (canGoBack) router.history.back()
    else if (parent) void router.navigate({ to: parent })
  }

  const back = showBack ? (
    <button
      type="button"
      onClick={goBack}
      aria-label={t`Назад`}
      data-testid="topbar-back"
      className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChevronLeft className="h-6 w-6" />
    </button>
  ) : null

  const actions = (
    <div className="flex shrink-0 items-center gap-1">
      {variant !== 'mobile' ? (
        <>
          {slots.uploads}
          {/* Desktop mounts the palette in the sidebar; mounting it twice would bind ⌘K twice. */}
          {variant === 'tablet' ? slots.palette : null}
          {slots.shortcuts}
        </>
      ) : null}
      <NotificationsBell enabled={bellEnabled} />
      {variant !== 'mobile' ? slots.quickAdd : null}
    </div>
  )

  return (
    <div className="shrink-0" data-testid="top-bar">
      <header className={variant === 'mobile' ? TOP_BAR_CLASS.mobile : TOP_BAR_CLASS.wide}>
        {back}
        {variant === 'mobile' ? (
          // Centred on the bar, not on the space left over (iOS): inset by the wider side.
          <p
            data-testid="topbar-title"
            className="pointer-events-none absolute inset-x-14 bottom-0 flex h-11 items-center justify-center truncate text-[17px] leading-[22px] font-semibold"
          >
            <span className="truncate">{title}</span>
          </p>
        ) : variant === 'desktop' && group ? (
          <nav aria-label={t`Шлях`} className="min-w-0 flex-1">
            <ol className="flex items-center gap-2 text-sm">
              <li className="text-muted-foreground">{i18n._(group.label)}</li>
              <li aria-hidden>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </li>
              <li aria-current="page" className="truncate font-semibold">
                {title}
              </li>
            </ol>
          </nav>
        ) : (
          <p data-testid="topbar-title" className="min-w-0 flex-1 truncate text-lg font-semibold">
            {title}
          </p>
        )}
        <div
          // Stryker disable next-line ConditionalExpression,LogicalOperator,EqualityOperator,StringLiteral: right-aligns the actions on the phone bar; layout only.
          className={cn(variant === 'mobile' && 'ml-auto')}
        >
          {actions}
        </div>
      </header>
      {banners}
    </div>
  )
}
