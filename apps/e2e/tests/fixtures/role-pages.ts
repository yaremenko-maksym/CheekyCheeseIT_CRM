/**
 * One mocked signed-in user per role, with data on every page the shell offers that role
 * (`fixtures/shell-destinations.ts`). `mockAuthAs` leaves four screens unmocked (job queue, stats,
 * admin templates, vacancies) and `/pending` empty; this file fills them, schema-parsed, one row a
 * list.
 *
 * Used by `a11y-pages.spec.ts` and `role-flows-phone.spec.ts`.
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { contractTemplateSchema } from '../../../../packages/shared/src/schemas/contracts'
import { documentSchema } from '../../../../packages/shared/src/schemas/documents'
import {
  incomeComplianceOverviewSchema,
  paginatedDropIncomesSchema,
} from '../../../../packages/shared/src/schemas/finance/reports'
import {
  managerFinanceSummarySchema,
  partnerAccountsListSchema,
} from '../../../../packages/shared/src/schemas/finance/partner-accounts'
import { transactionSchema } from '../../../../packages/shared/src/schemas/finance/transaction'
import { pendingResponseSchema } from '../../../../packages/shared/src/schemas/pending'
import { vacancySchema } from '../../../../packages/shared/src/schemas/vacancies'
import { jobSource, MOCK_IDS, mockJobQueue, mockJobSources } from '../../fixtures/job-queue'
import type { ShellRole } from '../../fixtures/shell-destinations'
import { mockAuthAs } from './mock-auth'
import { PROJECTS, USERS, type MockUser } from './mock-data'
import { MOCK_TRANSACTION } from './mock-routes-finance'
import { mockDocument } from './mock-routes-misc'
import { API_RE, jsonValid } from './route-helpers'

export const ROLE_USERS: Record<ShellRole, MockUser> = {
  ADMIN: USERS.admin,
  SENIOR: USERS.senior,
  JUNIOR: USERS.junior,
  HR: USERS.hr,
  DROP: USERS.drop,
  // no MANAGER in `USERS`: same shape as the other manager specs build
  MANAGER: {
    ...USERS.junior,
    id: 'a0000000-0000-4000-8000-0000000000d1',
    email: 'manager@cheekycheese.dev',
    displayName: 'Manager User',
    role: 'MANAGER',
  } as unknown as MockUser,
}

export const PROJECT_ID = 'd1000000-0000-4000-8000-000000000001'
const DOCUMENT_ID = 'd5000000-0000-4000-8000-0000000000f1'
const VACANCY_ID = 'f1000000-0000-4000-8000-000000000001'
const T0 = '2026-11-10T09:00:00.000Z'

const PARTNER_ACCOUNT = {
  userId: ROLE_USERS.MANAGER.id,
  displayName: 'Manager User',
  legacy: 100,
  earned: 50,
  inHand: 30,
  balance: 120,
  negative: false,
  stale: false,
  archived: false,
  drilldown: [
    { projectId: PROJECT_ID, projectName: 'Atlas Shop', periodMonth: '2026-12', earned: 50 },
  ],
  legacyBreakdown: { ownerHoldingUsd: 300, partnerHoldingUsd: 100, lateRowCount: 0 },
}

const TX_ID = 'e2000000-0000-4000-8000-0000000000f1'
export const PAYOUT_REQUEST_ID = 'e3000000-0000-4000-8000-0000000000f1'
const SALARY = {
  ...MOCK_TRANSACTION,
  id: TX_ID,
  type: 'SALARY',
  amount: '560.00',
  salaryMonth: '2026-11',
  createdAt: T0,
}
const INCOME = {
  ...MOCK_TRANSACTION,
  id: TX_ID,
  amount: '1000.00',
  senderLabel: 'Client Co',
  projectId: PROJECT_ID,
  projectName: 'Atlas Shop',
  createdAt: T0,
}
const ownSalary = (user: MockUser) => ({
  ...SALARY,
  status: 'PAID',
  receiverId: user.id,
  receiverName: user.displayName,
})

/** The one `/transactions` row each role sees: the row its main write acts on, where it has one. */
export const ROLE_ROW = {
  ADMIN: { ...INCOME, receiverId: USERS.senior.id, receiverName: USERS.senior.displayName },
  // a salary the MANAGER may pay: the API names the payee on exactly those rows, by name only
  MANAGER: { ...SALARY, receiverName: 'Payee Junior' },
  SENIOR: {
    ...INCOME,
    type: 'PAYOUT',
    status: 'PENDING_PAYMENT',
    amount: '740.00',
    senderId: USERS.senior.id,
    senderName: USERS.senior.displayName,
    senderLabel: null,
    receiverLabel: 'CheekyCheeseIT',
    payoutRequestId: PAYOUT_REQUEST_ID,
  },
  HR: ownSalary(USERS.hr),
  JUNIOR: ownSalary(USERS.junior),
  DROP: {
    ...INCOME,
    type: 'DROP_INCOME',
    status: 'VALIDATED',
    receiverId: USERS.drop.id,
    receiverName: USERS.drop.displayName,
  },
} satisfies Record<ShellRole, object>

/** The amount of the row above, for DROP of its declared income. */
const FINANCE_AMOUNT: Record<ShellRole, RegExp> = {
  ADMIN: /1\s?000,00/,
  SENIOR: /740,00/,
  MANAGER: /560,00/,
  HR: /560,00/,
  JUNIOR: /560,00/,
  DROP: /1\s?000,00/,
}

/** Signs `role` in and mocks every read its shell destinations make. */
export async function mockRolePages(page: Page, role: ShellRole): Promise<void> {
  await mockAuthAs(page, ROLE_USERS[role])
  await mockJobQueue(page)
  await mockJobSources(page, jobSource())

  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    jsonValid(r, transactionSchema.array(), [ROLE_ROW[role]]),
  )
  await page.route(new RegExp(`${API_RE}/finance/drop/me/incomes(\\?.*)?$`), (r) =>
    jsonValid(r, paginatedDropIncomesSchema, {
      items: [
        {
          id: TX_ID,
          companyName: 'Atlas Shop',
          amount: 1000,
          currency: 'USDT',
          txDate: null,
          status: 'validated',
          model: 'declared',
          createdAt: T0,
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
    }),
  )
  await page.route(new RegExp(`${API_RE}/documents(\\?.*)?$`), (r) =>
    jsonValid(r, documentSchema.array(), [
      mockDocument(ROLE_USERS[role].id, DOCUMENT_ID, 'resume.pdf'),
    ]),
  )
  await page.route(new RegExp(`${API_RE}/pending$`), (r) =>
    jsonValid(r, pendingResponseSchema, {
      mine: [
        {
          kind: 'PROJECT_APPROVAL',
          titleKind: 'PROJECT_APPROVAL',
          titleParams: { projectName: 'Atlas Shop' },
          subjectType: 'PROJECT',
          subjectId: PROJECT_ID,
          viewerSharePercent: null,
          seniorName: 'Senior Dev',
          approvalId: 'e1000000-0000-4000-8000-000000000001',
          proposedBy: 'Admin User',
          createdAt: T0,
          actions: ['approve', 'reject', 'open'],
          link: `/projects/${PROJECT_ID}`,
        },
      ],
      proposedByMe: [],
    }),
  )
  await page.route(new RegExp(`${API_RE}/vacancies$`), (r) =>
    jsonValid(r, vacancySchema.array(), [
      {
        id: VACANCY_ID,
        slug: 'senior-react-engineer',
        title: 'Senior React Engineer',
        domain: 'AI',
        seniority: 'SENIOR',
        employmentType: 'FULL_TIME',
        location: 'Remote',
        status: 'PUBLISHED',
        publishedAt: T0,
        closedAt: null,
        descriptionMd: 'We are hiring.',
        skills: ['React'],
        experienceMonths: 36,
        qualifications: null,
        responsibilities: null,
        jobBenefits: null,
        workHours: null,
        applicationsCount: 2,
        createdAt: T0,
        updatedAt: T0,
        translations: null,
      },
    ]),
  )
  await page.route(new RegExp(`${API_RE}/contracts/templates$`), (r) =>
    jsonValid(
      r,
      contractTemplateSchema.array(),
      (['SENIOR', 'HR', 'JUNIOR', 'DROP', 'MANAGER'] as const).map((targetRole, i) => ({
        id: `e2000000-0000-4000-8000-00000000000${i}`,
        targetRole,
        version: 1,
        bodyMarkdown: `# ${targetRole}`,
        isActive: true,
        createdByUserId: USERS.admin.id,
        createdAt: T0,
      })),
    ),
  )
  await page.route(new RegExp(`${API_RE}/finance/income-compliance(\\?.*)?$`), (r) =>
    jsonValid(r, incomeComplianceOverviewSchema, {
      month: '2026-12',
      totals: {
        expectedProjects: 1,
        submittedProjects: 0,
        laggingReceivers: 1,
        completeReceivers: 0,
        pendingProjects: 0,
        accruedProjects: 0,
      },
      receivers: [
        {
          userId: USERS.senior.id,
          displayName: USERS.senior.displayName,
          role: 'SENIOR',
          expected: 1,
          submitted: 0,
          pendingCount: 0,
          accruedCount: 0,
          missingProjects: [
            {
              projectId: PROJECT_ID,
              name: 'Atlas Shop',
              companyName: 'Atlas Shop',
              submitted: false,
              pendingValidation: false,
              accrued: false,
            },
          ],
        },
      ],
    }),
  )
  await page.route(new RegExp(`${API_RE}/finance/partner-accounts$`), (r) =>
    jsonValid(r, partnerAccountsListSchema, {
      accounts: [PARTNER_ACCOUNT],
      owners: [],
      uncountedRows: [],
    }),
  )
  if (role === 'MANAGER') {
    await page.route(new RegExp(`${API_RE}/finance/summary(\\?.*)?$`), (r) =>
      jsonValid(r, managerFinanceSummarySchema, { partnerAccount: PARTNER_ACCOUNT }),
    )
  }
}

/**
 * What proves that the page is there: an element that only the loaded, mocked data renders, so a
 * skeleton, the login page, the error boundary and an access-denied screen all miss it.
 */
function contentOf(app: Locator, role: ShellRole, path: string): Locator {
  const content: Record<string, Locator> = {
    '/': app.getByTestId(`${role.toLowerCase()}-kpi-grid`),
    '/pending': app.getByTestId(`pending-item-row-PROJECT_APPROVAL-${PROJECT_ID}`),
    '/project': app.getByTestId('project-info-card'),
    '/finance': app.getByTestId(/^(drop-)?finance-page$/).getByText(FINANCE_AMOUNT[role]),
    '/stats':
      role === 'ADMIN'
        ? app.getByTestId(`partner-account-row-${ROLE_USERS.MANAGER.id}`)
        : app.getByTestId('stats-page-manager').getByText('$120,00'),
    '/users': app.getByTestId(`user-row-${USERS.admin.id}`),
    // SENIOR and DROP have one team, and the list sends them to it
    '/team': app.getByTestId(/^team-(card-.*|detail-page)$/),
    '/projects': app.getByTestId(`project-row-${PROJECT_ID}`),
    '/interviews': app.getByTestId('interviews-page').getByText('Acme Corp'),
    '/documents': app.getByTestId('document-row').getByText('resume.pdf'),
    '/legend': app.getByTestId('legend-persona-block'),
    '/vacancies': app.getByTestId(`vacancy-card-${VACANCY_ID}`),
    '/job-queue': app.getByTestId(`job-queue-row-${MOCK_IDS.opportunity}`),
    // the list of sections on a phone; from 640 px the first section opens
    '/admin': app.getByTestId(/^(admin-hub|contract-template-row-senior)$/),
    '/profile': app.getByTestId('locale-switcher-wrapper'),
    // pages that no menu links to (`a11y-pages.spec.ts`), as ADMIN
    '/admin/integrations': app.getByText('Підключень Meeting Recorder поки немає'),
    '/admin/login-as': app.getByTestId(`login-as-row-${USERS.senior.id}`),
    '/interviews/unmatched': app.getByText('Неприв’язаних записів немає'),
    [`/profile/${USERS.senior.id}`]: app.getByTestId('senior-availability-save'),
    [`/projects/${PROJECT_ID}`]: app.getByRole('heading', {
      level: 1,
      name: PROJECTS[0]!.companyName,
    }),
  }
  const locator = content[path]
  if (!locator) throw new Error(`role-pages.ts: contentOf() names no content for ${path}`)
  return locator.filter({ visible: true }).first()
}

/** Opens a page that `contentOf` names, as `role` (after `mockRolePages`) and waits for its loaded content. */
export async function openRolePage(page: Page, role: ShellRole, path: string): Promise<void> {
  await page.goto(path)
  const app = page.locator('#app-content')
  await expect(contentOf(app, role, path)).toBeVisible()
  // `components/ui/skeleton.tsx`: a part of the page that is still loading
  await expect(app.locator('.animate-pulse').filter({ visible: true })).toHaveCount(0)
}
