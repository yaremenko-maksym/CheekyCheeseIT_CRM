/**
 * manager-profile-money.spec.ts — owner decision A2 (2026-12-06), web side.
 *
 * A MANAGER on another user's profile gets the finance tab. Its list is what
 * `GET /users/:id/transactions` answers: that user's rows of his own snapshot, stripped of
 * counterparties (`managerSnapshotScope`). The client does not filter the company list by party
 * for him: his rows carry no sender / receiver, so that filter would show nothing.
 *
 * Mock-based: the backend scope is proved over real HTTP by
 * `apps/api/src/finance/manager-profile-money.rbac.integration.spec.ts`.
 */

import { test, expect } from '@playwright/test'
import { USERS, PROJECTS, mockAuthAs, API_RE } from './fixtures'
import type { MockUser } from './fixtures/mock-data'

const MANAGER = {
  ...USERS.junior,
  id: 'a0000000-0000-4000-8000-0000000000d1',
  email: 'manager@cheekycheese.dev',
  displayName: 'Manager User',
  role: 'MANAGER',
} as unknown as MockUser

const JUNIOR = USERS.junior

const ROW = {
  id: 'tx-manager-profile-1',
  type: 'SALARY',
  status: 'VALIDATED',
  amount: '500.000000',
  currency: 'USDT',
  senderId: null,
  senderLabel: null,
  senderName: null,
  receiverId: null,
  receiverLabel: null,
  receiverName: null,
  projectId: PROJECTS[0]!.id,
  projectName: PROJECTS[0]!.name,
  payoutRequestId: null,
  receiptUrl: null,
  notes: null,
  txDate: '2026-12-02T00:00:00.000Z',
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
}

test.describe('MANAGER role: money on a user profile (owner A2 2026-12-06)', () => {
  test('the finance tab of his junior lists the rows the user endpoint answers', async ({
    page,
  }) => {
    await mockAuthAs(page, MANAGER)
    await page.route(new RegExp(`${API_RE}/users/${JUNIOR.id}(\\?.*)?$`), (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { ...JUNIOR },
          permissions: {
            tabs: ['overview', 'finance', 'documents', 'contract'],
            actions: [],
            fields: { salary: false, share: false, requisites: false },
          },
          data: {},
        }),
      }),
    )
    const userList: string[] = []
    await page.route(new RegExp(`${API_RE}/users/${JUNIOR.id}/transactions(\\?.*)?$`), (r) => {
      userList.push(r.request().url())
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([ROW]),
      })
    })
    const companyList: string[] = []
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) => {
      companyList.push(r.request().url())
      return r.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    })

    await page.goto(`/profile/${JUNIOR.id}?tab=finance`)
    await expect(page.getByTestId(`tx-row-${ROW.id}`)).toBeVisible({ timeout: 10_000 })
    expect(userList.length).toBeGreaterThan(0)
    expect(companyList).toEqual([])
    // PR #1602 QA-LOW-1: he has no row action, so the table has no actions column.
    await expect(page.getByRole('columnheader')).toHaveCount(5)
    await expect(page.getByTestId(`tx-row-${ROW.id}`).getByRole('cell')).toHaveCount(5)
    // The lifetime total stays ADMIN only.
    await expect(page.getByTestId('total-earned-card')).toHaveCount(0)
  })
})
