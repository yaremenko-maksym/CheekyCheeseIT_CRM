/**
 * «Активні транзакції» of the ADMIN home: who each row names, and which finance dialog its one
 * action opens. The dialog gets the row id AND the payout request id: the confirmation works off the
 * request, not the transaction.
 */
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AdminActiveTransaction } from '@crm/shared'

import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
  }: {
    children: ReactNode
    to: string
    params: Record<string, string>
  }) => <a href={to.replace(/\$(\w+)/, (_, key: string) => params[key]!)}>{children}</a>,
}))

import { ActiveTransactionsTable } from '../ActiveTransactionsTable'

const row = (overrides: Partial<AdminActiveTransaction> = {}): AdminActiveTransaction => ({
  id: 'tx-1',
  type: 'PAYOUT',
  status: 'PENDING_PAYMENT',
  senderId: 'user-1',
  senderName: 'Денис Мороз',
  senderLabel: null,
  receiverId: null,
  receiverName: null,
  receiverLabel: 'COMPANY',
  projectId: null,
  projectName: null,
  amount: '500',
  currency: 'USDT',
  txDate: '2026-06-01T10:00:00.000Z',
  payoutRequestId: 'request-1',
  canPay: true,
  ...overrides,
})

const confirm = vi.fn()
const settle = vi.fn()
const salary = vi.fn()
const show = (transactions: AdminActiveTransaction[], loading = false) =>
  render(
    <ActiveTransactionsTable
      transactions={transactions}
      loading={loading}
      onConfirmPayout={confirm}
      onSettleSeniorPayout={settle}
      onPaySalary={salary}
    />,
    { wrapper: I18nTestProvider },
  )

beforeEach(async () => {
  await loadCatalog('uk')
  for (const spy of [confirm, settle, salary]) spy.mockReset()
})

describe('ActiveTransactionsTable: the action', () => {
  it.each([
    ['PAYOUT', 'PENDING_PAYMENT', 'confirm-payout-button', 'Підтвердити оплату', confirm],
    [
      'SENIOR_PENDING_PAYOUT',
      'PENDING_PAYMENT',
      'tx-row-settle-senior-payout',
      'Розрахуватися',
      settle,
    ],
    [
      'DROP_PENDING_PAYOUT',
      'PENDING_PAYMENT',
      'tx-row-settle-senior-payout',
      'Розрахуватися',
      settle,
    ],
    ['SALARY', 'PENDING', 'tx-row-pay-salary', 'Розрахуватися', salary],
  ] as const)('%s %s', async (type, status, testId, label, spy) => {
    show([row({ type, status })])
    const button = screen.getByTestId(`${testId}-tx-1`)
    expect(button).toHaveTextContent(label)
    await userEvent.click(button)
    for (const other of [confirm, settle, salary])
      expect(other).toHaveBeenCalledTimes(other === spy ? 1 : 0)
    expect(spy.mock.calls[0]![0]).toMatchObject({ id: 'tx-1', payoutRequestId: 'request-1' })
  })

  it.each([
    ['PAYOUT', 'PENDING'],
    ['SENIOR_PENDING_PAYOUT', 'PENDING'],
    ['DROP_PENDING_PAYOUT', 'PENDING'],
    ['SALARY', 'PENDING_PAYMENT'],
    ['SENIOR_INCOME', 'PENDING'],
    ['DROP_INCOME', 'PENDING_PAYMENT'],
  ] as const)('%s %s has none', (type, status) => {
    show([row({ type, status })])
    expect(screen.getByTestId('tx-row-tx-1')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('ActiveTransactionsTable: who and what', () => {
  it('the receiver when there is one, linked to the profile; the project linked too', () => {
    show([
      row({
        receiverId: 'user-2',
        receiverName: 'Олексій Коваленко',
        projectId: 'project-1',
        projectName: 'Альфа',
      }),
    ])
    const [person, project] = screen.getAllByRole('link')
    expect(person).toHaveTextContent('Олексій Коваленко')
    expect(person).toHaveAttribute('href', '/profile/user-2')
    expect(project).toHaveTextContent('Альфа')
    expect(project).toHaveAttribute('href', '/projects/project-1')
    expect(screen.queryByText('Денис Мороз')).not.toBeInTheDocument()
  })

  it('else the sender', () => {
    show([row()])
    expect(screen.getByRole('link')).toHaveAttribute('href', '/profile/user-1')
    expect(screen.getByRole('link')).toHaveTextContent('Денис Мороз')
  })

  it.each([
    ['a name without an account', { senderId: null }, 'Денис Мороз'],
    ['the company, by its name', { senderName: null }, 'Рахунок компанії'],
    [
      'the label of the sender',
      { senderName: null, receiverLabel: null, senderLabel: 'Клієнт' },
      'Клієнт',
    ],
    ['nobody known', { senderName: null, receiverLabel: null }, 'Невідома особа'],
  ] as const)('plain text for %s', (_name, overrides, text) => {
    show([row(overrides)])
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('a project name without a project is not shown as a link to nowhere', () => {
    show([row({ projectName: 'Альфа' })])
    expect(screen.queryByText('Альфа')).not.toBeInTheDocument()
  })

  it('amount, kind, date and status of the row', () => {
    show([row()])
    const text = screen.getByTestId('tx-row-tx-1').textContent.replace(/\s/g, ' ')
    for (const part of ['500,00 USDT', 'Виплата', '01.06.26']) expect(text).toContain(part)
    expect(screen.getByTestId('tx-status-badge-pending_payment')).toBeInTheDocument()
  })
})

describe('ActiveTransactionsTable: states', () => {
  it('loading: rows of placeholders', () => {
    show([row()], true)
    expect(screen.getByTestId('admin-active-tx-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-active-tx-table')).not.toBeInTheDocument()
    expect(screen.queryByText('Денис Мороз')).not.toBeInTheDocument()
  })

  it('empty: a sentence', () => {
    show([])
    expect(
      within(screen.getByTestId('admin-active-tx-empty')).getByText('Активних транзакцій немає'),
    ).toBeInTheDocument()
  })
})
