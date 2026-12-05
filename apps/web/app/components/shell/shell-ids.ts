/** The one content container of the shell (holds the route Outlet on every device class). */
export const SHELL_CONTENT_ID = 'app-content'

// Chrome geometry shared by the loaded shell and the session-loading placeholder (`ShellLoading`), so
// the chrome and the content offset are identical before and after the session resolves (OD-4).
export const SHELL_CONTENT_CLASS =
  'outline-none flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-background pr-[var(--safe-right)] pl-[var(--safe-left)] sm:pl-0 pb-[calc(var(--mobile-tab-height)+16px+var(--safe-bottom))] sm:pb-[var(--safe-bottom)]'
export const TOP_BAR_CLASS = {
  mobile:
    'relative flex items-center gap-2 border-b border-border/60 h-[calc(44px+var(--safe-top))] bg-card/95 px-1 pt-[var(--safe-top)] backdrop-blur-[20px] [@media(prefers-reduced-transparency:reduce)]:bg-card',
  wide: 'relative flex items-center gap-2 border-b border-border/60 h-[calc(56px+var(--safe-top))] px-4 pt-[var(--safe-top)] lg:px-6',
} as const
export const TAB_BAR_CLASS =
  'fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 pb-[var(--safe-bottom)] backdrop-blur-[20px] [@media(prefers-reduced-transparency:reduce)]:bg-card'
export const TAB_BAR_ROW_CLASS = 'flex h-[49px] items-stretch'
export const RAIL_CLASS =
  'flex h-full w-20 shrink-0 flex-col items-center border-r border-border bg-background pt-[calc(var(--safe-top)+12px)] pb-[calc(var(--safe-bottom)+12px)] pl-[var(--safe-left)]'
export const sidebarClass = (collapsed: boolean): string =>
  `flex h-full shrink-0 flex-col border-r border-border bg-card pt-[var(--safe-top)] transition-[width] duration-200 ease-out motion-reduce:transition-none ${collapsed ? 'w-16' : 'w-[248px]'}`

const COLLAPSED_KEY = 'sidebar-collapsed'

export function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === 'true'
  } catch {
    return false
  }
}

export function writeCollapsed(value: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, String(value))
  } catch {
    // Storage blocked: the state still toggles for this session.
  }
}
