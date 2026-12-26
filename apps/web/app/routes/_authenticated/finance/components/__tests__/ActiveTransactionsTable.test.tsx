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

import type { DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const device = vi.hoisted(() => ({ value: 'desktop' as DeviceClass, fine: true }))
vi.mock('@/hooks/use-device-class', () => ({
  FINE_POINTER_QUERY: 'fine',
  useDeviceClass: () => device.value,
  useMediaQuery: (query: string) => query === 'fine' && device.fine,
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
    ...rest
  }: {
    children: ReactNode
    to: string
    params: Record<string, string>
  }) => (
    <a {...rest} href={to.replace(/\$(\w+)/, (_, key: string) => params[key]!)}>
      {children}
    </a>
  ),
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
const show = (transactions: AdminActiveTransaction[] | undefined) =>
  render(
    <ActiveTransactionsTable
      transactions={transactions}
      onConfirmPayout={confirm}
      onSettleSeniorPayout={settle}
      onPaySalary={salary}
    />,
    { wrapper: I18nTestProvider },
  )

beforeEach(async () => {
  await loadCatalog('uk')
  device.value = 'desktop'
  device.fine = true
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
  })

  it('two named people: the payer has its own labelled line, linked too', async () => {
    const both = row({ receiverId: 'user-2', receiverName: 'Олексій Коваленко' })
    const { unmount } = show([both])
    const payer = screen.getByRole('link', { name: 'Денис Мороз' })
    expect(payer).toHaveAttribute('href', '/profile/user-1')
    expect(screen.getByTestId('tx-payer-tx-1')).toHaveTextContent(/^Платник: Денис Мороз$/)
    unmount()
    await loadCatalog('en')
    show([both])
    expect(screen.getByTestId('tx-payer-tx-1')).toHaveTextContent(/^Payer: Денис Мороз$/)
  })

  it.each([
    ['the payer has no account: a name without a link', { senderId: null }, 'Платник: Денис Мороз'],
    ['one named person', { receiverName: null }, null],
    ['the company pays', { senderName: null, senderLabel: 'COMPANY' }, null],
  ] as const)('%s', (_name, overrides, text) => {
    show([row({ receiverId: 'user-2', receiverName: 'Олексій Коваленко', ...overrides })])
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(screen.queryByTestId('tx-payer-tx-1')?.textContent ?? null).toBe(text)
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

  it('a project without a name has no empty link', () => {
    show([row({ projectId: 'project-1' })])
    expect(screen.getAllByRole('link').map((el) => el.getAttribute('href'))).toEqual([
      '/profile/user-1',
    ])
  })

  // The day the finance page and the pickers show, whatever the zone of the browser.
  it.each(['America/Los_Angeles', 'Pacific/Auckland'])('the business day in %s', (zone) => {
    vi.stubEnv('TZ', zone)
    show([
      row({ txDate: '2026-06-01T00:00:00.000Z' }),
      row({ id: 'tx-2', txDate: '2026-06-01T23:00:00.000Z' }),
    ])
    expect(screen.getByTestId('tx-row-tx-1')).toHaveTextContent('01.06.2026')
    expect(screen.getByTestId('tx-row-tx-2')).toHaveTextContent('01.06.2026')
    vi.unstubAllEnvs()
  })

  it('amount, kind, date and status of the row', () => {
    show([row()])
    const text = screen.getByTestId('tx-row-tx-1').textContent.replace(/\s/g, ' ')
    for (const part of ['500,00 USDT', 'Виплата', '01.06.2026']) expect(text).toContain(part)
    expect(screen.getByTestId('tx-status-badge-pending_payment')).toBeInTheDocument()
  })
})

describe('ActiveTransactionsTable: who receives a payout', () => {
  const note = () => screen.queryByTestId('tx-receiver-tx-1')?.textContent ?? null

  it.each([
    ['the company', {}, 'Отримувач: Рахунок компанії'],
    ['no label', { receiverLabel: null }, 'Це платник'],
    ['a named receiver is the title itself', { receiverName: 'Олексій Коваленко' }, null],
    ['the title is not the sender', { senderName: null }, null],
    ['not a payout', { type: 'SALARY' }, null],
  ] as const)('%s', (_name, overrides, text) => {
    show([row(overrides)])
    expect(note()).toBe(text)
  })
})

describe('ActiveTransactionsTable: the phone', () => {
  beforeEach(() => {
    device.value = 'mobile'
  })
  const menu = async (name: string) => {
    await userEvent.click(screen.getByRole('button', { name: `Дії: ${name}` }))
    return screen.findAllByRole('menuitem')
  }

  it('the names are plain text; the menu has the action first, then every place to go', async () => {
    show([
      row({
        type: 'SENIOR_PENDING_PAYOUT',
        receiverId: 'user-2',
        receiverName: 'Олексій Коваленко',
        projectId: 'project-1',
        projectName: 'Альфа',
      }),
    ])
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByText('Альфа')).toBeInTheDocument()
    expect(screen.getByTestId('tx-payer-tx-1')).toHaveTextContent(/^Платник: Денис Мороз$/)

    const items = await menu('Олексій Коваленко')
    expect(items.map((el) => [el.textContent, el.getAttribute('href')])).toEqual([
      ['Розрахуватися', null],
      ['Відкрити профіль Олексій Коваленко', '/profile/user-2'],
      ['Відкрити профіль Денис Мороз', '/profile/user-1'],
      ['Відкрити проєкт', '/projects/project-1'],
    ])
  })

  it('no action, but somewhere to go: the menu is there', async () => {
    show([row({ type: 'SENIOR_INCOME', status: 'PENDING' })])
    const items = await menu('Денис Мороз')
    expect(items.map((el) => el.textContent)).toEqual(['Відкрити профіль Денис Мороз'])
  })

  it('no action and nowhere to go: no menu', () => {
    show([row({ type: 'SENIOR_INCOME', status: 'PENDING', senderId: null })])
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

it.each<DeviceClass>(['tablet', 'desktop'])(
  '%s with a finger: the names are plain text; the action keeps its button and the menu has the places',
  async (value) => {
    device.value = value
    device.fine = false
    show([
      row({
        type: 'SENIOR_PENDING_PAYOUT',
        receiverId: 'user-2',
        receiverName: 'Олексій Коваленко',
        projectId: 'project-1',
        projectName: 'Альфа',
      }),
    ])
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByText('Альфа')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Розрахуватися' }))
    expect(settle).toHaveBeenCalledTimes(1)

    await userEvent.click(screen.getByRole('button', { name: 'Дії: Олексій Коваленко' }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((el) => [el.textContent, el.getAttribute('href')])).toEqual([
      ['Відкрити профіль Олексій Коваленко', '/profile/user-2'],
      ['Відкрити профіль Денис Мороз', '/profile/user-1'],
      ['Відкрити проєкт', '/projects/project-1'],
    ])
  },
)

it('with a mouse the places are links in the row from the tablet on, not a menu', () => {
  device.value = 'tablet'
  show([row({ type: 'SENIOR_INCOME', status: 'PENDING' })])
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Денис Мороз' })).toBeInTheDocument()
})

describe('ActiveTransactionsTable: states', () => {
  it('loading: rows of placeholders', () => {
    show(undefined)
    expect(screen.getByTestId('admin-active-tx-loading')).toHaveProperty('childElementCount', 5)
    expect(screen.queryByTestId('admin-active-tx-table')).not.toBeInTheDocument()
    expect(screen.queryByTestId('admin-active-tx-empty')).not.toBeInTheDocument()
  })

  it('empty: a sentence', () => {
    show([])
    expect(
      within(screen.getByTestId('admin-active-tx-empty')).getByText('Активних транзакцій немає'),
    ).toBeInTheDocument()
  })
})
