/**
 * Below 1024 px every control of the finance table is at least 44 px high (responsive-design.md).
 * The DOM of the test has no layout, so the classes that set the size are checked.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    className,
  }: {
    children: React.ReactNode
    to: string
    className?: string
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}))

import { Pagination } from '../Pagination'
import { TransactionList } from '../TransactionList'
import { TransactionRow } from '../TransactionRow'

const OTHER_ID = '33333333-3333-4333-8333-333333333333'

const TX = {
  id: '22222222-2222-4222-8222-222222222222',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '560',
  currency: 'USDT',
  senderId: null,
  senderLabel: 'CLIENT',
  senderName: null,
  receiverId: OTHER_ID,
  receiverLabel: null,
  receiverName: null,
  projectId: '44444444-4444-4444-8444-444444444444',
  projectName: 'Atlas',
  payoutRequestId: null,
  seniorSharePercent: null,
  seniorSharePercentSource: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  txFromAddress: null,
  validatedBy: null,
  validatedAt: null,
  rejectionReason: null,
  notes: null,
  salaryMonth: null,
  txDate: null,
  recipientId: OTHER_ID,
  createdBy: OTHER_ID,
  createdAt: '2026-06-01T10:00:00.000Z',
  updatedAt: '2026-06-01T10:00:00.000Z',
} as TransactionDto

const BUTTON_CLASSES = ['max-lg:[&_button]:min-h-11', 'max-lg:[&_button]:min-w-11']

describe('finance table touch targets below 1024 px', () => {
  it('the project link and the row actions', () => {
    render(
      <table>
        <tbody>
          <TransactionRow tx={TX} role="ADMIN" rates={undefined} onValidate={vi.fn()} />
        </tbody>
      </table>,
      { wrapper: I18nTestProvider },
    )
    // One 16 px text line plus 2 x 14 px padding = 44 px.
    expect(screen.getByRole('link', { name: 'Atlas' })).toHaveClass('max-lg:py-3.5')
    const buttons = screen.getAllByRole('button')
    expect(buttons.length).toBeGreaterThan(0)
    for (const button of buttons) {
      // eslint-disable-next-line testing-library/no-node-access -- the classes sit on the wrapper of the buttons
      expect(button.closest('[class*="max-lg:[&_button]"]')).toHaveClass(...BUTTON_CLASSES)
    }
  })

  // The list takes the place of the table there.
  it('every control over the table is a full touch target below 1024 px', () => {
    render(
      <TransactionList
        transactions={[TX]}
        loading={false}
        error={false}
        onRetry={vi.fn()}
        role="ADMIN"
        rates={undefined}
        currentUserId={OTHER_ID}
        search={{ type: 'SENIOR_INCOME', q: 'atlas' }}
        onSearchChange={vi.fn()}
        onDetail={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByRole('searchbox')).toHaveClass('h-12')
    const list = screen.getByTestId('finance-list-row')
    const controls = screen.getAllByRole('button').filter((button) => !list.contains(button))
    expect(controls.length).toBeGreaterThan(3)
    for (const control of controls) expect(control.className).toMatch(/(^| )(h|size|min-h)-11( |$)/)
  })

  it('every page button', () => {
    render(<Pagination page={2} totalPages={4} totalItems={80} pageSize={20} onPage={vi.fn()} />, {
      wrapper: I18nTestProvider,
    })
    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(2)
    // eslint-disable-next-line testing-library/no-node-access -- the classes sit on the wrapper of the buttons
    for (const button of buttons) expect(button.parentElement).toHaveClass(...BUTTON_CLASSES)
  })
})
