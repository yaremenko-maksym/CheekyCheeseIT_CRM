import { createFileRoute, Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { ChevronLeft } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useAuth } from '@/context/auth'
import { useDeviceClass } from '@/hooks/use-device-class'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { toast } from 'sonner'
import { useRoleLabel } from '@/components/ui/role-select'
import { AdminStrip } from './components/AdminStrip'
import { ADMIN_SECTIONS } from './components/sections'

export const Route = createFileRoute('/_authenticated/admin')({
  component: AdminLayout,
})

function AdminLayout() {
  const { user, isLoading } = useAuth()
  const navigate = useNavigate()
  const { t } = useLingui()
  const roleLabel = useRoleLabel('ADMIN')

  // RBAC: non-ADMIN → redirect to dashboard (/) + toast
  useEffect(() => {
    if (isLoading) return
    if (!user) {
      void navigate({ to: '/login' })
      return
    }
    if (user.role !== 'ADMIN') {
      toast.error(t`Розділ доступний лише для ролі «${roleLabel}»`)
      void navigate({ to: '/' })
    }
    // `t`/`roleLabel` deliberately omitted from deps — both read the CURRENT
    // locale on every call (`i18n` is one object, changed in place); including them would just re-run this redirect
    // check on every locale switch for no behavioral difference.
  }, [user, isLoading, navigate])

  if (isLoading) {
    return (
      <div data-testid="admin-loading" className="space-y-4 px-4 pt-4 pb-6 sm:px-6">
        <Skeleton className="h-8 w-64 max-w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  if (!user || user.role !== 'ADMIN') return null

  return <AdminSections />
}

function AdminSections() {
  const { i18n } = useLingui()
  const phone = useDeviceClass() === 'mobile'
  const root = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const shownPath = useRouterState({ select: (s) => s.resolvedLocation?.pathname })
  const hub = pathname === '/admin'
  const section = ADMIN_SECTIONS.find(({ value }) => pathname === `/admin/${value}`)

  // A new section is drawn: the focus goes to its heading, or to the page name while it loads.
  const focusedFor = useRef(shownPath)
  useEffect(() => {
    const from = focusedFor.current
    focusedFor.current = shownPath
    if (from === shownPath || !from?.startsWith('/admin')) return
    // One scroll box holds every section: the next one starts at its top.
    content.current!.scrollTop = 0
    const heading = (content.current!.querySelector('h1, h2') ??
      root.current!.querySelector('h1')) as HTMLElement
    heading.tabIndex = -1
    heading.focus({ preventScroll: true })
  }, [shownPath])

  return (
    <div ref={root} className="flex h-full flex-col">
      {phone && hub ? null : (
        <h1 className="sr-only">
          <Trans>Адмін</Trans>
        </h1>
      )}
      {phone ? null : <AdminStrip />}
      {phone && section ? (
        <Link
          to="/admin"
          data-testid="admin-back"
          className="inline-flex min-h-11 shrink-0 items-center gap-1 self-start rounded-md pr-3 pl-2 text-[15px] text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <ChevronLeft aria-hidden className="h-5 w-5" />
          <Trans>Усі розділи</Trans>
        </Link>
      ) : null}
      {/* One outlet for every width: crossing a breakpoint must not load the section again. */}
      <div
        ref={content}
        data-testid="admin-content"
        className={cn(
          'min-h-0 flex-1 overflow-y-auto [&_h2]:outline-none',
          !(phone && hub) && 'px-4 pt-2 pb-6 sm:px-6 sm:pt-4',
        )}
      >
        {section && !section.namesItself ? (
          <h2 className="mb-4 text-lg font-semibold">{i18n._(section.name ?? section.label)}</h2>
        ) : null}
        <Outlet />
      </div>
    </div>
  )
}
