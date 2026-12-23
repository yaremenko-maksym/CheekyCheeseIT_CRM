import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import type { Role } from '@crm/shared'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/context/auth'
import { hasStashedPrefill, takeStashedPrefill } from '@/lib/external-prefill'
import { useOnboardingGate } from '@/context/onboarding'
import { resolveRoleHome } from '@/lib/route-access'
import { AdminDashboard } from './routing/components/AdminDashboard'
import { DropDashboard } from './routing/components/DropDashboard'
import { HRDashboard } from './routing/components/HRDashboard'
import { SeniorDashboard } from './routing/components/SeniorDashboard'

/**
 * `/` — корневая страница авторизованной CRM. Единая точка входа,
 * рендерит роль-зависимый дашборд (консолидация: бывший /dashboard удалён):
 *   - DROP        → DropDashboard (платёжный хаб)
 *   - HR          → HRDashboard (рекрутинг хаб + KPI собеседований)
 *   - SENIOR      → SeniorDashboard (рабочий хаб: мои проекты + доход + выплаты)
 *   - JUNIOR      → редирект на собственный хаб /project
 *   - ADMIN       → AdminDashboard («центр действий»: 4 KPI + активные транзакции)
 *   - any other role (MANAGER, a stale retired role) → redirect to its role home, never the
 *     admin dashboard (manager-role plan PR 2)
 *
 * `/` — fail-open в route-access (доступен всем аутентифицированным ролям, вкл.
 * DROP); per-role контент дашбордов НЕ меняется здесь — только консолидация роутинга.
 */
export const Route = createFileRoute('/_authenticated/')({
  component: CrmDashboard,
})

/** Roles that get a dashboard on `/`; every other role is redirected to its role home. */
const DASHBOARD_ROLES: ReadonlySet<Role> = new Set<Role>(['ADMIN', 'SENIOR', 'HR', 'DROP'])

function CrmDashboard() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const onboarding = useOnboardingGate()
  // PR #1334 QA-LOW-2: only once the onboarding status is in. A not-onboarded JUNIOR is the
  // layout's to send to /onboarding; leaving earlier raced that redirect and opened the hub, which
  // asked the API for its projects as the not-onboarded account (403). A failed status still leaves.
  const mayLeave = onboarding.isComplete || onboarding.isError
  // Roles without a dashboard here leave for their role home: JUNIOR → /project, MANAGER →
  // /profile, and any role this file does not know (default-deny, manager-role plan PR 2).
  const leaves = user !== null && !DASHBOARD_ROLES.has(user.role)

  useEffect(() => {
    // S1 (PR #1593): a MANAGER with a stashed bookmarklet hand-off goes to the queue (below), not home
    if (user?.role === 'MANAGER' && hasStashedPrefill()) return
    if (user && leaves && mayLeave) {
      void navigate({ to: resolveRoleHome(user.role), replace: true })
    }
  }, [user, leaves, mayLeave, navigate])
  // A bookmarklet hand-off stashed before login lands here; the queue page opens its dialog.
  // Any other role cannot use it, so it is dropped rather than kept for the tab's lifetime.
  useEffect(() => {
    if (!user || !hasStashedPrefill()) return
    if (user.role === 'ADMIN' || user.role === 'HR' || user.role === 'MANAGER')
      void navigate({ to: '/job-queue', replace: true })
    else takeStashedPrefill()
  }, [user, navigate])
  // a pending placeholder, not a blank screen, until the status is in (a hang errors at its timeout)
  if (leaves) {
    return (
      <div
        data-testid={user.role === 'JUNIOR' ? 'junior-hub-pending' : 'role-home-pending'}
        aria-busy="true"
        className="flex-1 px-6 py-4"
      >
        <Skeleton className="h-28 w-full rounded-lg" />
      </div>
    )
  }

  // DROP role: платёжный хаб вместо общего дашборда.
  if (user?.role === 'DROP') {
    return <DropDashboard />
  }

  // HR role: рекрутинг хаб-дашборд с KPI собеседований + статусом зарплаты.
  // Данные KPI отдаёт GET /api/interviews/hr-summary (RBAC HR+ADMIN).
  if (user?.role === 'HR') {
    return <HRDashboard />
  }

  // SENIOR role: рабочий хаб-дашборд (мои проекты + senior-доход + выплаты +
  // статус зарплаты). Данные отдаёт GET /api/finance/senior-summary —
  // СТРОГО self-scoped (RBAC SENIOR+ADMIN; синьор не видит данные другого синьора).
  if (user?.role === 'SENIOR') {
    return <SeniorDashboard />
  }

  // ADMIN role: «центр действий» — рабочий дашборд с реальными данными
  // (GET /api/admin/summary, RBAC ADMIN-only). 4 нейтральных KPI + таблица
  // «Активные транзакции» в стиле страницы Финансы (переиспользует TransactionRow).
  // ADMIN only: no session yet, or a role that slipped past the checks above, renders nothing.
  if (user?.role !== 'ADMIN') return null
  return <AdminDashboard />
}
