import type { ComponentProps, ReactNode } from 'react'
import { ByDevice } from '@/hooks/use-device-class'
import { Skeleton } from '@/components/ui/skeleton'
import {
  RAIL_CLASS,
  SHELL_CONTENT_CLASS,
  TAB_BAR_CLASS,
  TAB_BAR_ROW_CLASS,
  TOP_BAR_CLASS,
  readCollapsed,
  sidebarClass,
} from './shell-ids'

const TABS = 5
const RAIL_ROWS = 6
const SIDEBAR_ROWS = 8

/** The generic page placeholder of the content area: the session load and a slow route change. */
export function PageSkeleton(props: ComponentProps<'div'>) {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 p-4 md:p-6 lg:p-8" {...props}>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-64 rounded-2xl" />
    </div>
  )
}

/**
 * Drawn while the session loads (OD-4, shell-v2 «Shell states»): the v2 chrome of the device class
 * with the loaded shell's exact geometry (shared classes from `shell-ids`), so nothing moves when the
 * session resolves and `AppShell` takes over. The user is not known yet, so the chrome holds skeletons.
 * The onboarding gate draws it for a known user too: `banners` stand where `TopBar` pins them.
 */
export function ShellLoading({ banners }: { banners?: ReactNode }) {
  const collapsed = readCollapsed()
  const topBar = (variant: 'mobile' | 'wide') => (
    <div className="shrink-0">
      <div data-testid="loading-top-bar" className={TOP_BAR_CLASS[variant]}>
        <Skeleton className="ml-auto h-8 w-8 rounded-full" />
      </div>
      {banners}
    </div>
  )

  return (
    <div className="flex h-dvh bg-background text-foreground" aria-busy="true">
      <ByDevice
        mobile={null}
        tablet={
          <div data-testid="loading-rail" className={RAIL_CLASS}>
            <Skeleton className="mb-3 h-8 w-8 shrink-0" />
            <div className="flex flex-col items-center gap-4 pt-2">
              {Array.from({ length: RAIL_ROWS }, (_, i) => (
                <Skeleton
                  key={i}
                  data-testid="loading-rail-item"
                  className="h-10 w-10 rounded-xl"
                />
              ))}
            </div>
          </div>
        }
        desktop={
          <div data-testid="loading-sidebar" className={sidebarClass(collapsed)}>
            <div className="flex flex-col gap-1 p-3">
              {Array.from({ length: SIDEBAR_ROWS }, (_, i) => (
                <Skeleton key={i} data-testid="loading-sidebar-item" className="h-9" />
              ))}
            </div>
          </div>
        }
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <ByDevice mobile={topBar('mobile')} desktop={topBar('wide')} />
        <div data-testid="loading-content" className={SHELL_CONTENT_CLASS}>
          <PageSkeleton />
        </div>
      </div>
      <ByDevice
        mobile={
          <div data-testid="loading-tab-bar" className={TAB_BAR_CLASS}>
            <div data-testid="loading-tab-row" className={TAB_BAR_ROW_CLASS}>
              {Array.from({ length: TABS }, (_, i) => (
                <div
                  key={i}
                  data-testid="loading-tab"
                  className="flex flex-1 flex-col items-center justify-center gap-1"
                >
                  <Skeleton className="h-6 w-6 rounded-full" />
                  <Skeleton className="h-2.5 w-10" />
                </div>
              ))}
            </div>
          </div>
        }
        desktop={null}
      />
    </div>
  )
}
