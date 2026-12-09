import type { SessionUser } from '@crm/shared'

/**
 * route-access — single source of truth для role-based видимости CRM-роутов.
 *
 * Используется и боковой навигацией (NAV_ITEMS строит свои `roles` отсюда),
 * и declarative route-guard'ом в CrmLayout (`isRouteAllowed`). Карта одна —
 * не дублируется между компонентом меню и guard'ом (task §4).
 *
 * Защита по роли здесь — defense-in-depth ПОВЕРХ backend RBAC: фронт-guard
 * редиректит, чтобы JUNIOR по прямому URL не открывал чужие страницы; backend
 * по-прежнему обязан возвращать 403/404 на data-вызовах (НЕ ослаблять).
 */

export type Role = SessionUser['role']

// MANAGER (manager-role plan PR 2) is default-deny: he is listed only where ALL_ROLES is used, i.e.
// his self routes /profile, /onboarding and /pending. Each later grant adds him to its own entry:
// PR 3 opens /team and /projects (his teams and projects, scoped by the API) and /routing; PR 3b
// opens /interviews, /vacancies, /job-queue and /documents (API scope: #1580, #1579, #1581).
const ALL_ROLES: readonly Role[] = ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER']

/**
 * Роли, видящие nav-пункт «Дашборд» (ведёт на корень `/`).
 *
 * Это НЕ запись route-access: сам `/` — fail-open (доступен всем, см. ROUTE_ACCESS),
 * а вот пункт меню скрыт для JUNIOR (у них свой хаб «Мой проект»). Набор повторяет
 * роли удалённого роута `/dashboard`. Источник истины для NAV_ITEMS «Дашборд».
 */
export const DASHBOARD_NAV_ROLES: readonly Role[] = ['ADMIN', 'SENIOR', 'HR', 'DROP']

/**
 * Per-page `useRoleGuard` lists (defense-in-depth under ROUTE_ACCESS). They must admit every role
 * the route map admits, or a role the map opened is bounced by the page (manager-role plan PR 3).
 * JUNIOR is listed on top of the map: the layout guard redirects him before the page renders.
 */
export const TEAM_PAGE_ROLES: readonly Role[] = [
  'ADMIN',
  'SENIOR',
  'JUNIOR',
  'HR',
  'DROP',
  'MANAGER',
]
export const PROJECTS_PAGE_ROLES: readonly Role[] = ['ADMIN', 'SENIOR', 'HR', 'JUNIOR', 'MANAGER']

/** Who creates and manages projects on /projects (design §5: a MANAGER creates his own). */
export function canManageProjects(role: Role | undefined): boolean {
  return role === 'ADMIN' || role === 'HR' || role === 'MANAGER'
}

/**
 * Карта: префикс CRM-роута → роли, которым доступен этот раздел.
 *
 * Порядок важен: `resolveRouteAccess` берёт САМЫЙ ДЛИННЫЙ совпавший префикс
 * (longest-prefix match), чтобы под-роут мог сузить/переопределить родителя
 * при необходимости. Под-роуты (`/projects/$id`, `/team/$id`)
 * наследуют доступ родителя через prefix-match — отдельно перечислять не нужно.
 *
 * Источник истины ролей синхронизирован с боковой навигацией: NAV_ITEMS
 * импортирует `navRolesFor()` отсюда (см. nav-sidebar.tsx).
 */
export const ROUTE_ACCESS: ReadonlyArray<{ prefix: string; roles: readonly Role[] }> = [
  // JUNIOR hub + легенда — только JUNIOR.
  { prefix: '/project', roles: ['JUNIOR'] },
  { prefix: '/legend', roles: ['JUNIOR'] },

  // Deprecated DROP hub URL: the route only redirects to `/`, which sends each role to its home and
  // makes no API call. MANAGER (manager-role plan PR 3) is granted it per the RBAC audit.
  { prefix: '/routing', roles: ['DROP', 'MANAGER'] },

  // Дашборд консолидирован на корень `/` (index.tsx): он рендерит роль-зависимый
  // контент (DROP → платёжный хаб, HR → рекрутинг-хаб, ADMIN/
  // SENIOR → дженерик). `/` НЕ заводится записью в карте намеренно: корень — это
  // fail-open служебный путь (как /login), доступен ВСЕМ аутентифицированным
  // ролям включая DROP (AC5). JUNIOR на `/` редиректится index.tsx → /project.
  // Видимость nav-пункта «Дашборд» задаётся отдельной константой DASHBOARD_NAV_ROLES
  // (роли != route-access: nav скрыт для JUNIOR, но сам / для JUNIOR не 403).
  // Отдельного роута `/dashboard` больше нет — запись удалена.

  // Пользователи — только ADMIN.
  { prefix: '/users', roles: ['ADMIN'] },
  // Stats — ADMIN (whole company); MANAGER sees only the manager's own partner account (manager-role plan PR 9).
  { prefix: '/stats', roles: ['ADMIN', 'MANAGER'] },

  // Команда — ADMIN/SENIOR/HR/DROP (DROP видит свою команду).
  { prefix: '/team', roles: ['ADMIN', 'SENIOR', 'HR', 'DROP', 'MANAGER'] },

  // Проекты (список + деталь $projectId) — без JUNIOR/DROP.
  { prefix: '/projects', roles: ['ADMIN', 'SENIOR', 'HR', 'MANAGER'] },

  // Собеседования — ADMIN/SENIOR/HR.
  { prefix: '/interviews', roles: ['ADMIN', 'SENIOR', 'HR', 'MANAGER'] },
  // The unmatched-recordings inbox is ADMIN only (its page guard and the recorder API).
  { prefix: '/interviews/unmatched', roles: ['ADMIN'] },

  // Финансы — все роли. (Счёт компании теперь карточка на этой странице для
  // ADMIN, отдельного роута нет — Phase 8 v2.)
  { prefix: '/finance', roles: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] },

  // Документы — все роли включая DROP (DROP видит свою страницу документов, не профиль-таб).
  { prefix: '/documents', roles: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] },

  // Вакансии (task-crm-vacancies-ui) — публичный канал найма новых SENIOR'ов,
  // управляют ADMIN/HR (backend RolesGuard уже гейтит /api/vacancies так же).
  { prefix: '/vacancies', roles: ['ADMIN', 'HR', 'MANAGER'] },

  // r5 Task 7.2 — external vacancy queue: HR works it, ADMIN supervises
  // (backend `/api/job-queue` RolesGuard gates the same two roles).
  { prefix: '/job-queue', roles: ['ADMIN', 'HR', 'MANAGER'] },

  // Профиль (свой + чужой $userId) — все роли (RBAC видимости решается на backend).
  { prefix: '/profile', roles: ALL_ROLES },

  // /payments: removed — no route file exists under routes/_authenticated/payments/**
  // (dead entry; was used for payment initiation which was merged into /finance).
  // Keeping it would silently allow any future /payments/* route for all roles.

  // Админ-шаблоны (контракты / ToS) — только ADMIN.
  { prefix: '/admin', roles: ['ADMIN'] },

  // Онбординг — доступен всем аутентифицированным (гейт по статусу отдельно).
  { prefix: '/onboarding', roles: ALL_ROLES },

  // «Ждут решения» (task-pending-screen, позиция 7c) — доступен всем ролям:
  // у каждой есть хотя бы контракт на подпись (JUNIOR/HR), проект
  // или доля (SENIOR/DROP), либо раздел «Ждут решения других» (ADMIN).
  { prefix: '/pending', roles: ALL_ROLES },
]

/**
 * Дом роли — куда редиректим, если роль попала на запрещённый роут.
 * JUNIOR → хаб «Мой проект»; ADMIN / SENIOR / HR / DROP → корень `/`, который рендерит
 * роль-зависимый дашборд (консолидация роутинга). MANAGER → `/profile` (manager-role plan PR 2:
 * no dashboard of his own yet). `Record<Role, …>` so a new role fails typecheck until it is placed.
 */
const ROLE_HOME: Record<Role, string> = {
  ADMIN: '/',
  SENIOR: '/',
  HR: '/',
  DROP: '/',
  JUNIOR: '/project',
  MANAGER: '/profile',
}

/** A role outside the map (a stale session of a retired role) goes to its own profile, never `/`. */
export function resolveRoleHome(role: Role): string {
  return ROLE_HOME[role] ?? '/profile'
}

/**
 * Найти роли, которым доступен путь, по longest-prefix match.
 * Возвращает `null`, если путь не покрыт картой (тогда guard его не трогает —
 * fail-open для незакартированных служебных путей; новые разделы добавлять сюда).
 *
 * Экспортируется для coverage-инварианта (route-access.spec.ts): тест проверяет,
 * что каждый файл-роут под routes/_authenticated/** имеет запись в ROUTE_ACCESS, иначе
 * забытая запись = тихий fail-open (LOW-7). `null` в тесте = красный, а не зелёный.
 */
export function resolveRouteAccess(pathname: string): readonly Role[] | null {
  let best: { prefix: string; roles: readonly Role[] } | null = null
  for (const entry of ROUTE_ACCESS) {
    const matches = pathname === entry.prefix || pathname.startsWith(`${entry.prefix}/`)
    if (matches && (best === null || entry.prefix.length > best.prefix.length)) {
      best = entry
    }
  }
  return best?.roles ?? null
}

/**
 * Service-level paths that live OUTSIDE the `/_authenticated/` layout and are
 * intentionally fail-open. The root `/` is the role-dispatch dashboard (all
 * authenticated roles land here; per-role content rendered in component) and is
 * not a ROUTE_ACCESS entry by design — see the comment block above.
 * `/login` and `/` are the only unauthenticated/service-level paths the guard
 * ever sees; everything else that lacks a ROUTE_ACCESS entry is a missing mapping
 * and should be treated as denied (fail-closed).
 */
const OPEN_SERVICE_PATHS = new Set(['/', '/login'])

/**
 * Разрешён ли роль доступ к данному CRM-пути.
 *
 * Security: fail-closed for unmapped paths.
 * - Explicitly exempted service paths (/ root index, /login) → `true` (fail-open).
 * - Path in the map → role membership check.
 * - Path NOT in the map and NOT a service path → `false` (fail-closed).
 *   Any new CRM section that forgets an entry in ROUTE_ACCESS is denied by
 *   default, not silently opened. Add the entry to ROUTE_ACCESS to fix.
 */
export function isRouteAllowed(pathname: string, role: Role): boolean {
  const allowed = resolveRouteAccess(pathname)
  if (allowed === null) return OPEN_SERVICE_PATHS.has(pathname)
  return allowed.includes(role)
}

/**
 * Роли для конкретного nav-роута — источник для NAV_ITEMS.roles.
 * Бросает, если роут не найден в карте (защита от рассинхрона: новый nav-пункт
 * без записи в ROUTE_ACCESS обвалит сборку через тест, а не молча покажет пункт).
 */
export function navRolesFor(navTo: string): readonly Role[] {
  const entry = ROUTE_ACCESS.find((e) => e.prefix === navTo)
  if (!entry) {
    throw new Error(`route-access: no access entry for nav route "${navTo}"`)
  }
  return entry.roles
}
