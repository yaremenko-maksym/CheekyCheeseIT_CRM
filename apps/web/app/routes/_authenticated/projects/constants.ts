import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { ProjectPaymentType, Role } from '@crm/shared'

/** The heading of the project page: the focus lands on it when what held it leaves the page. */
export const PROJECT_HEADING_ID = 'project-heading'
/** The same on the list: the link of the row, and the title of the page when the row is gone too. */
export const projectLinkId = (projectId: string) => `project-link-${projectId}`
export const PROJECTS_HEADING_ID = 'projects-heading'

/**
 * task-drop-share-override-and-receiver (Surface C). Single label source for
 * the "Тип оплаты" Select in both the create and edit project forms AND the
 * read-only InfoRow — keeps the enum → label mapping in exactly one place
 * so the Select options and the read-view never drift.
 *
 * task-i18n-stage3c-pr3 (Task 3, Step 2, template G). `msg` (module level,
 * `@lingui/core/macro`) fixes each entry's SOURCE (`uk`) text as a
 * `MessageDescriptor` — resolved against the ACTIVE catalog at the render
 * site via `i18n._(PAYMENT_TYPE_MESSAGES[type])`, never called at module
 * level with `t`. `satisfies` WITHOUT `as const` — an `as const` here would
 * make Stryker report 0 mutants for the whole block (urok #707).
 */
export const PAYMENT_TYPE_MESSAGES = {
  FOP: msg`ФОП`,
  GIG_CONTRACT: msg`гіг-контракт`,
  USDT: msg`USDT`,
} satisfies Record<ProjectPaymentType, MessageDescriptor>

// task-i18n-stage3c-pr4 (Task 4, Step 2): the legacy `PAYMENT_TYPE_LABELS`
// string map that used to live here is removed — `$projectId.tsx` (the only
// remaining consumer outside this file's own `index.tsx`) now reads
// `PAYMENT_TYPE_MESSAGES` exclusively (`git grep -nP '\bPAYMENT_TYPE_LABELS\b'
// -- apps/web` is empty). See the plan's dependency table for the PR3→PR4
// removal order this comment used to document.

/**
 * task-project-status-filter-ui. The four values of the /projects list's
 * status filter — design spec §2's `ProjectStatusFilter` type (ADMIN sees
 * all four; SENIOR sees ACTIVE/PENDING; everyone else sees none — the tab
 * bar itself is hidden for them, see index.tsx).
 *
 * `PENDING`/`REJECTED` map to `project.status` (`DRAFT`/`REJECTED`);
 * `ACTIVE` maps to `status === 'ACTIVE' && archivedAt === null`; `ARCHIVED`
 * maps to `archivedAt !== null` — see index.tsx's bucketing memo, which is
 * the one place this mapping is applied (client-side, from the SAME
 * `archived=false` / `archived=true` fetches the page already made before
 * this task — no new backend query param, design spec §2's own "техническое
 * решение Coder'а" delegation).
 */
export const PROJECT_STATUS_FILTERS = ['ACTIVE', 'PENDING', 'REJECTED', 'ARCHIVED'] as const
export type ProjectStatusFilter = (typeof PROJECT_STATUS_FILTERS)[number]

/**
 * The status tabs a role sees on `/projects` (design spec §2 table). A single tab means no tab
 * bar: the list is ACTIVE only.
 */
export function projectStatusTabsFor(role: Role | undefined): readonly ProjectStatusFilter[] {
  if (role === 'ADMIN') return PROJECT_STATUS_FILTERS
  if (role === 'SENIOR') return ['ACTIVE', 'PENDING']
  // #1615 g3 (owner 2026-12-10): a MANAGER opens his archived projects read-only.
  if (role === 'MANAGER') return ['ACTIVE', 'ARCHIVED']
  return ['ACTIVE']
}

/** One name per view: the strip on desktop, the menu of the chip below it, the announcement. */
export const STATUS_FILTER_LABEL_MESSAGES = {
  ACTIVE: msg`Активні`,
  PENDING: msg`Очікують рішення`,
  REJECTED: msg`Відхилені`,
  ARCHIVED: msg`Архів`,
} satisfies Record<ProjectStatusFilter, MessageDescriptor>

export const ROLE_VARIANT: Record<
  string,
  'admin' | 'senior' | 'junior' | 'hr' | 'accountant' | 'outline'
> = {
  ADMIN: 'admin',
  SENIOR: 'senior',
  JUNIOR: 'junior',
  HR: 'hr',
  // the one shared MANAGER badge (QA-L-2, `components/users/constants`), not the `junior` fallback;
  // a test pins the two equal
  MANAGER: 'outline',
}

/**
 * task-i18n-stage3c-pr4 (Task 4, Step 2, template G). Was a `Record<string,
 * string>` LOCAL to `ProjectEditFields`'s render — invisible to `lingui
 * extract`, which only walks module-level `msg` calls. Hoisted to module
 * level, `satisfies` WITHOUT `as const` (urok #707: `as const` here would
 * make Stryker report 0 mutants for the whole block). COPY-H-proj-3: the
 * edit-form label and the read-only `InfoRow` label below both resolve
 * through this ONE map now, so "Корп. технологии" / "Корп. техника" (two
 * spellings of the same field) collapse into one canonical text.
 */
export const EDIT_FIELD_LABEL_MESSAGES = {
  techStack: msg`Стек технологій`,
  teamSize: msg`Склад команди`,
  benefits: msg`Бенефіти`,
  paymentType: msg`Тип оплати`,
  salaryReview: msg`Перегляд зарплати`,
  corpTech: msg`Корпоративна техніка`,
} satisfies Record<
  'techStack' | 'teamSize' | 'benefits' | 'paymentType' | 'salaryReview' | 'corpTech',
  MessageDescriptor
>

/** The seven columns of the transactions need 816 px; the page gives them that from here. */
export const TABLE_QUERY = '(min-width: 1440px)'

/** «Склад»: the focus goes here when the row it stood in leaves the team. */
export const TEAM_HEADING_ID = 'project-team-heading'
