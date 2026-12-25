/**
 * The destinations the app shell offers each role: the shell-v2 §1 table (labels = the uk catalog),
 * MANAGER from the role's own nav set. One list for every spec that walks the menu. It is not
 * derived from `nav-model.ts`: `a11y-pages.spec.ts` compares it with the menu the app really renders
 * (nav-model x route-access), so a nav item missing here fails there.
 */

export interface Dest {
  label: string
  path: string
}

export const D = {
  dashboard: { label: 'Дашборд', path: '/' },
  pending: { label: 'Чекають рішення', path: '/pending' },
  project: { label: 'Мій проєкт', path: '/project' },
  finance: { label: 'Фінанси', path: '/finance' },
  stats: { label: 'Статистика', path: '/stats' },
  users: { label: 'Користувачі', path: '/users' },
  team: { label: 'Команда', path: '/team' },
  projects: { label: 'Проєкти', path: '/projects' },
  interviews: { label: 'Співбесіди', path: '/interviews' },
  documents: { label: 'Документи', path: '/documents' },
  legend: { label: 'Легенда', path: '/legend' },
  vacancies: { label: 'Вакансії', path: '/vacancies' },
  jobQueue: { label: 'Черга зовнішніх вакансій', path: '/job-queue' },
  admin: { label: 'Адмін', path: '/admin' },
  /** The account entry of the shell, not a nav group item. */
  profile: { label: 'Профіль', path: '/profile' },
} satisfies Record<string, Dest>

export type ShellRole = 'ADMIN' | 'SENIOR' | 'JUNIOR' | 'HR' | 'DROP' | 'MANAGER'

/** Phone tabs and «Ще» rows per role, without the profile (every role has it). */
export const SHELL: Record<ShellRole, { tabs: Dest[]; more: Dest[] }> = {
  ADMIN: {
    tabs: [D.finance, D.users, D.stats, D.admin],
    more: [
      D.dashboard,
      D.pending,
      D.team,
      D.projects,
      D.interviews,
      D.documents,
      D.vacancies,
      D.jobQueue,
    ],
  },
  SENIOR: {
    tabs: [D.dashboard, D.finance, D.team, D.projects],
    more: [D.pending, D.interviews, D.documents],
  },
  JUNIOR: {
    tabs: [D.project, D.finance, D.legend, D.documents],
    more: [D.pending],
  },
  HR: {
    tabs: [D.dashboard, D.interviews, D.vacancies, D.team],
    more: [D.finance, D.pending, D.projects, D.documents, D.jobQueue],
  },
  DROP: {
    tabs: [D.dashboard, D.finance, D.documents, D.team],
    more: [D.pending],
  },
  // The MANAGER phone tab set is not designed yet (nav-model.ts TAB_BAR): the profile is the other tab.
  MANAGER: {
    tabs: [D.pending],
    more: [
      D.finance,
      D.stats,
      D.team,
      D.projects,
      D.interviews,
      D.documents,
      D.vacancies,
      D.jobQueue,
    ],
  },
}

/** Every page the shell offers the role, the profile included. */
export function destinationsOf(role: ShellRole): Dest[] {
  return [...SHELL[role].tabs, ...SHELL[role].more, D.profile]
}
