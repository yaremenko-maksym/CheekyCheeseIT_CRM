/** Desktop table (§3.3, §6.3, A-4): tracks, no inline actions, roving focus, keys A / E / Enter. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { DeskTable } from '../DeskTable'
import type { RowActionHandlers } from '../RowActionButtons'

beforeAll(async () => {
  await loadCatalog('uk')
})

function tx(over: Partial<TransactionDto>): TransactionDto {
  return {
    id: 'tx-1',
    type: 'SALARY',
    status: 'PENDING',
    amount: '2150',
    currency: 'USD',
    txDate: '2026-11-16T00:00:00.000Z',
    createdAt: '2026-11-16T09:00:00.000Z',
    senderId: null,
    receiverId: 'dev-4',
    senderName: null,
    receiverName: 'Розробник 4',
    senderLabel: null,
    receiverLabel: null,
    projectName: 'Альфа',
    payoutRequestId: null,
    deletedAt: null,
    createdBy: 'other',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    ...over,
  } as TransactionDto
}

const salary = tx({})
const expense = tx({
  id: 'tx-2',
  type: 'EXPENSE',
  status: 'PAID',
  amount: '86.4',
  receiverId: null,
  receiverName: null,
  receiverLabel: 'Хмарний хостинг',
  receiptExternalUrl: 'https://example.test/r',
})

function setup(over: Partial<Parameters<typeof DeskTable>[0]> = {}) {
  const h: RowActionHandlers = {
    onPaySalary: vi.fn(),
    onAddSalaryPart: vi.fn(),
    onAdminEdit: vi.fn(),
    onDelete: vi.fn(),
  }
  const props = {
    rows: [salary, expense],
    role: 'ADMIN',
    currentUserId: 'me',
    rates: undefined,
    handlers: h,
    selectedId: null,
    sort: 'date' as const,
    dir: 'desc' as const,
    onSort: vi.fn(),
    onOpen: vi.fn(),
    onMove: vi.fn(),
    ...over,
  }
  const user = userEvent.setup()
  render(
    <I18nTestProvider>
      <DeskTable {...props} />
    </I18nTestProvider>,
  )
  return { user, h, props }
}

it('the menu of a row closes with Escape and opens again', async () => {
  const { user } = setup()
  const button = screen.getByTestId('tx-row-menu-tx-1')
  await user.click(button)
  expect(screen.getByRole('menu')).toBeInTheDocument()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  await user.click(button)
  expect(screen.getByRole('menu')).toBeInTheDocument()
})

const atYear = (year: number) =>
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${year}-12-20T10:00:00.000Z`) })

describe('DeskTable', () => {
  it('while loading: the head it will have, and six rows a screen reader does not meet', () => {
    setup()
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent)
    cleanup()
    setup({ rows: [], loading: true })
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(heads)
    expect(heads).toHaveLength(7)
    expect(screen.getAllByRole('row')).toHaveLength(1)
    const rows = screen.getAllByRole('row', { hidden: true })
    expect(rows).toHaveLength(7)
    // A cell under every column, so nothing moves when the rows come.
    for (const row of rows.slice(1))
      expect(within(row).getAllByRole('cell', { hidden: true })).toHaveLength(heads.length)
  })

  beforeEach(() => atYear(2026))
  afterEach(() => vi.useRealTimers())

  it('the date carries its year when that is not the current one (M12)', () => {
    atYear(2027)
    setup()
    expect(within(screen.getByTestId('tx-row-tx-1')).getAllByRole('cell')[0]).toHaveTextContent(
      /^16\.11\.2026$/,
    )
  })

  it('a salary names its month in the project track; two salaries of one person differ', () => {
    setup({
      rows: [
        tx({ salaryMonth: '2026-10' }),
        tx({ id: 'tx-2', salaryMonth: '2026-11' }),
        tx({ id: 'tx-3', type: 'EXPENSE', salaryMonth: '2026-11' }),
      ],
    })
    const place = (id: string) =>
      within(screen.getByTestId(`tx-row-${id}`)).getAllByRole('cell')[5]!.textContent
    expect([place('tx-1'), place('tx-2'), place('tx-3')]).toEqual([
      'жовтень 2026 р.',
      'листопад 2026 р.',
      'Альфа',
    ])
  })

  it('draws the §3.3 tracks in order with the sortable three', () => {
    setup()
    const heads = screen.getAllByRole('columnheader').map((c) => c.textContent?.trim())
    expect(heads).toEqual(['Дата', 'Опис', 'Сума', 'Чек', 'Тип', 'Проєкт', 'Дії'])
    expect(screen.getByRole('columnheader', { name: /Дата/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    )
    expect(screen.getByRole('button', { name: 'Сортування: Опис' })).toBeInTheDocument()
  })

  it('a row reads date, shown title, status, signed amount, receipt, type, project', () => {
    setup()
    const row = screen.getByTestId('tx-row-tx-1')
    expect(within(row).getByText('16.11')).toBeInTheDocument()
    expect(within(row).getByText('Розробник 4')).toBeInTheDocument()
    expect(within(row).getByText('Очікує оплати')).toBeInTheDocument()
    expect(within(row).getByText(/^−2/)).toBeInTheDocument()
    expect(within(row).getByText('Зарплата')).toBeInTheDocument()
    expect(within(row).getByText('Альфа')).toBeInTheDocument()
    expect(
      within(screen.getByTestId('tx-row-tx-2')).getByLabelText('Чек прикріплено'),
    ).toBeInTheDocument()
  })

  it('has no inline action: the only button in a row is «Інші дії» (§7 Names)', () => {
    setup()
    const buttons = within(screen.getByTestId('tx-row-tx-1')).getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Інші дії'])
  })

  it('a header click sorts by that key', async () => {
    const { user, props } = setup()
    await user.click(screen.getByRole('button', { name: 'Сортування: Сума' }))
    expect(props.onSort).toHaveBeenCalledWith('amount')
  })

  it('roving focus: ↓ moves to the next row and reports it, Enter opens it', async () => {
    const { user, props } = setup()
    const first = screen.getByTestId('tx-row-tx-1')
    expect(first).toHaveAttribute('tabindex', '0')
    expect(screen.getByTestId('tx-row-tx-2')).toHaveAttribute('tabindex', '-1')
    first.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByTestId('tx-row-tx-2')).toHaveFocus()
    expect(props.onMove).toHaveBeenCalledWith(expense)
    await user.keyboard('{ArrowUp}{Enter}')
    expect(props.onOpen).toHaveBeenCalledWith(salary)
  })

  it('A runs the focused row’s primary action, E edits (ADMIN)', async () => {
    const { user, h } = setup()
    screen.getByTestId('tx-row-tx-1').focus()
    await user.keyboard('a')
    expect(h.onPaySalary).toHaveBeenCalledWith(salary)
    await user.keyboard('e')
    expect(h.onAdminEdit).toHaveBeenCalledWith(salary)
  })

  it('A does nothing while focus is outside the table', async () => {
    const { user, h } = setup()
    await user.keyboard('a')
    expect(h.onPaySalary).not.toHaveBeenCalled()
  })

  it('Shift+F10 opens the row menu with the primary first', async () => {
    const { user } = setup()
    screen.getByTestId('tx-row-tx-1').focus()
    await user.keyboard('{Shift>}{F10}{/Shift}')
    expect(screen.getAllByRole('menuitem')[0]).toHaveTextContent('Розрахуватися')
  })

  it('the selected row carries aria-selected', () => {
    setup({ selectedId: 'tx-2' })
    expect(screen.getByTestId('tx-row-tx-2')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('tx-row-tx-1')).toHaveAttribute('aria-selected', 'false')
  })
})

/** A row as `mapTxForManager` returns it: only money, status, project and dates survive. */
function managerRow(over: Partial<TransactionDto>): TransactionDto {
  return tx({
    senderId: null,
    receiverId: null,
    senderName: null,
    receiverName: null,
    senderLabel: null,
    receiverLabel: null,
    createdBy: null,
    notes: null,
    payoutRequestId: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    ...over,
  })
}

// A row with no action of §1.2 offers none; SR-M-2 / SR-L-2: unsigned amount, never a blank title.
describe('DeskTable — MANAGER (rows stripped by the API)', () => {
  const rows = [
    managerRow({ id: 'm-1', type: 'SENIOR_INCOME', status: 'PENDING' }),
    managerRow({ id: 'm-2', type: 'SALARY', status: 'PENDING' }),
    managerRow({
      id: 'm-3',
      type: 'MANAGER_PAYOUT',
      status: 'PAID',
      amount: '300',
      projectName: null,
    }),
  ]
  const all = (): RowActionHandlers => ({
    onValidate: vi.fn(),
    onEdit: vi.fn(),
    onAdminEdit: vi.fn(),
    onDelete: vi.fn(),
    onPaySalary: vi.fn(),
    onAddSalaryPart: vi.fn(),
    onSettleSeniorPayout: vi.fn(),
    onOpenPayoutDetail: vi.fn(),
    onConfirmPayout: vi.fn(),
    onInitiatePayout: vi.fn(),
    onAttachReceipt: vi.fn(),
    onRestore: vi.fn(),
  })

  it('the row menu holds «Відкрити» and nothing else; no other button, no create control', async () => {
    const { user } = setup({ rows, role: 'MANAGER', handlers: all() })
    for (const r of rows) {
      const buttons = within(screen.getByTestId(`tx-row-${r.id}`)).getAllByRole('button')
      expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Інші дії'])
    }
    expect(screen.queryByRole('button', { name: /Нова транзакція/ })).not.toBeInTheDocument()
    await user.click(screen.getByTestId('tx-row-menu-m-1'))
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['ВідкритиEnter'])
  })

  // Manager-role plan PR 7b + D-PAYEE: main's two cash actions and the payee reach the v2 table.
  it('a payable salary names its payee and offers pay; a company IOU offers settle', async () => {
    const h = all()
    const pay = managerRow({ id: 'm-4', type: 'SALARY', status: 'PENDING', receiverName: 'Олег' })
    const iou = managerRow({ id: 'm-5', type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' })
    const { user } = setup({ rows: [pay, iou], role: 'MANAGER', handlers: h })
    const row = screen.getByTestId('tx-row-m-4')
    expect(within(row).getByText('Олег')).toBeInTheDocument()
    await user.click(screen.getByTestId('tx-row-menu-m-4'))
    await user.click(screen.getByTestId('tx-row-pay-salary-m-4'))
    expect(h.onPaySalary).toHaveBeenCalledWith(pay)
    await user.click(screen.getByTestId('tx-row-menu-m-5'))
    await user.click(screen.getByTestId('tx-row-settle-senior-payout-m-5'))
    expect(h.onSettleSeniorPayout).toHaveBeenCalledWith(iou)
  })

  it('A and E run nothing on a focused row', async () => {
    const h = all()
    const { user } = setup({ rows, role: 'MANAGER', handlers: h })
    for (const r of rows) {
      screen.getByTestId(`tx-row-${r.id}`).focus()
      await user.keyboard('ae')
    }
    for (const fn of Object.values(h)) expect(fn).not.toHaveBeenCalled()
  })

  it('the amount is unsigned and the title is never blank', () => {
    setup({ rows, role: 'MANAGER' })
    const paid = screen.getByTestId('tx-row-m-3')
    expect(within(paid).getByText(/^300/)).toBeInTheDocument()
    expect(paid.textContent).not.toMatch(/[+−]/)
    // No party and no project: the «Опис» cell falls back to the type label.
    // His own payout, the only ones the API returns him: titled by who pays.
    expect(within(paid).getByText('CheekyCheeseIT')).toBeInTheDocument()
    expect(screen.getByTestId('tx-row-m-1').textContent).not.toMatch(/[+−]/)
    expect(within(screen.getByTestId('tx-row-m-1')).getAllByText('Альфа')).toHaveLength(2)
  })
})

describe('a create on its way', () => {
  it('is a busy row without a menu, and a press opens it; the other rows are not', async () => {
    const { user, props } = setup({ rows: [tx({ id: 'draft:d1' }), salary] })
    const waiting = screen.getByTestId('tx-row-draft:d1')
    expect(waiting).toHaveAttribute('aria-busy', 'true')
    expect(within(waiting).getByText('Зберігаємо')).toBeInTheDocument()
    expect(screen.getByTestId('tx-row-tx-1')).not.toHaveAttribute('aria-busy')
    expect(within(waiting).queryByRole('button')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('tx-row-tx-1')).getByRole('button')).toBeInTheDocument()
    await user.click(waiting)
    expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'draft:d1' }))
  })
})
