// Role navigation model for the v2 shell, derived from apps/web/app/lib/route-access.ts and the
// NAV_ITEMS order in apps/web/app/components/crm/nav-sidebar.tsx (labels = the existing uk catalog strings).
export const DEST = {
  '/': { label: 'Дашборд', icon: 'layout-dashboard' },
  '/project': { label: 'Мій проєкт', icon: 'house' },
  '/legend': { label: 'Легенда', icon: 'book-open' },
  '/pending': { label: 'Чекають рішення', icon: 'clock' },
  '/users': { label: 'Користувачі', icon: 'users' },
  '/admin': { label: 'Адмін', icon: 'settings' },
  '/team': { label: 'Команда', icon: 'users-round' },
  '/projects': { label: 'Проєкти', icon: 'briefcase' },
  '/finance': { label: 'Фінанси', icon: 'dollar-sign' },
  '/stats': { label: 'Статистика', icon: 'chart-column' },
  '/interviews': { label: 'Співбесіди', icon: 'square-kanban' },
  '/documents': { label: 'Документи', icon: 'file-text' },
  '/vacancies': { label: 'Вакансії', icon: 'user-plus' },
  '/job-queue': { label: 'Черга зовнішніх вакансій', icon: 'inbox' },
  '/profile': { label: 'Профіль', icon: 'circle-user' },
}

// Sidebar / More-sheet groups (new group headings — copy-reviewer gate in Wave 0 implementation).
export const GROUPS = [
  { title: 'Огляд', items: ['/', '/project', '/legend', '/pending'] },
  { title: 'Гроші', items: ['/finance', '/stats'] },
  { title: 'Люди', items: ['/users', '/team'] },
  { title: 'Робота', items: ['/projects', '/interviews', '/documents'] },
  { title: 'Найм', items: ['/vacancies', '/job-queue'] },
  { title: 'Система', items: ['/admin'] },
]

// Allowed nav destinations per role (route-access ∩ NAV_ITEMS; `/` hidden for JUNIOR by DASHBOARD_NAV_ROLES).
const ALLOWED = {
  ADMIN: [
    '/',
    '/pending',
    '/users',
    '/admin',
    '/team',
    '/projects',
    '/finance',
    '/stats',
    '/interviews',
    '/documents',
    '/vacancies',
    '/job-queue',
    '/profile',
  ],
  SENIOR: [
    '/',
    '/pending',
    '/team',
    '/projects',
    '/finance',
    '/interviews',
    '/documents',
    '/profile',
  ],
  SENIOR_TEAMLESS: ['/', '/pending', '/team', '/finance', '/documents', '/profile'],
  JUNIOR: ['/project', '/legend', '/pending', '/finance', '/documents', '/profile'],
  HR: [
    '/',
    '/pending',
    '/team',
    '/projects',
    '/finance',
    '/interviews',
    '/documents',
    '/vacancies',
    '/job-queue',
    '/profile',
  ],
  DROP: ['/', '/pending', '/team', '/finance', '/documents', '/profile'],
}

// Tab bars exactly per the Task 0.8 brief table (4 destinations + «Ще»). Teamless SENIOR loses
// /projects → «Документи» takes slot 4 (A1 decision, recorded in shell-v2.md).
export const TABS = {
  // ADMIN slot 4 = «Адмін»: /admin opens /admin/contracts (contract editing, owner daily task 3); «Дашборд» → «Ще».
  ADMIN: ['/finance', '/users', '/stats', '/admin'],
  SENIOR: ['/', '/finance', '/team', '/projects'],
  SENIOR_TEAMLESS: ['/', '/finance', '/team', '/documents'],
  JUNIOR: ['/project', '/finance', '/legend', '/documents'],
  HR: ['/', '/interviews', '/vacancies', '/team'],
  DROP: ['/', '/finance', '/documents', '/team'],
}

// Quick-add actions per role (existing create actions + their existing labels; verified 2026-11-11:
// finance canCreate = ADMIN|SENIOR|DROP (ACCOUNTANT retired on main), interviews canCreate = ADMIN|HR|SENIOR,
// /users = ADMIN, /vacancies = ADMIN|HR). One action → «+» opens it directly; none → no «+».
export const QUICK_ADD = {
  ADMIN: ['txn', 'user', 'interview', 'vacancy'],
  SENIOR: ['txn', 'interview'],
  SENIOR_TEAMLESS: ['txn'],
  JUNIOR: [],
  HR: ['interview', 'vacancy'],
  DROP: ['txn'],
}
export const ACTIONS = {
  txn: { label: 'Нова транзакція', sub: 'Сума, тип і фото чека', icon: 'receipt' },
  user: { label: 'Новий користувач', sub: 'Ім’я, email і роль', icon: 'user-plus' },
  interview: { label: 'Нова співбесіда', sub: 'Ім’я та етап', icon: 'square-kanban' },
  vacancy: { label: 'Нова вакансія', sub: 'Чернетка вакансії', icon: 'briefcase' },
}

// R10-08 (r10, A1): the 80 px rail fits a label on one line (OD-7 controls); a destination whose name does not fit
// gets a short rail label, and the full name stays the accessible name and the tooltip.
export const RAIL_LABEL = { '/pending': 'Рішення', '/job-queue': 'Черга' }
export const railLabel = (d) => RAIL_LABEL[d] || DEST[d].label

export const ROLE_LABEL = {
  ADMIN: 'Адміністратор',
  // Every role renders its own uk identity (the catalog's «Сеньйор», «Джуніор»); «Дроп» is an A1 transliteration.
  SENIOR: 'Сеньйор',
  SENIOR_TEAMLESS: 'Сеньйор без команди',
  JUNIOR: 'Джуніор',
  HR: 'HR',
  DROP: 'Дроп',
}

export function moreItems(role) {
  const tabs = new Set(TABS[role])
  return ALLOWED[role].filter((d) => !tabs.has(d) && d !== '/profile')
}
export const allowed = (role) => ALLOWED[role]

/** The signed-in identity per role, as the shell draws it (invented). Under impersonation it is the impersonated user. */
export const WHO = {
  ADMIN: { ini: 'ВК', name: 'Віктор Кравець' },
  HR: { ini: 'ОБ', name: 'Оксана Бойко' },
  JUNIOR: { ini: 'ІС', name: 'Ігор Сидоренко' },
  SENIOR: { ini: 'ОК', name: 'Олексій Коваленко' },
  SENIOR_TEAMLESS: { ini: 'ОК', name: 'Олексій Коваленко' },
  DROP: { ini: 'ДМ', name: 'Денис Мороз' },
}
// No fallback: a role without its own identity is a generator error, never a silent ADMIN (batch, whoOf).
export const whoOf = (role) => {
  if (!WHO[role]) throw new Error(`whoOf: no identity for ${role}`)
  return WHO[role]
}
