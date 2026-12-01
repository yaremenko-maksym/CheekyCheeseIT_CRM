/** Desktop table (§3.3, §6.3, A-4): tracks, no inline actions, roving focus, keys A / E / Enter. */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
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

describe('DeskTable', () => {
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
    expect(within(row).getByText('Очікує валідації')).toBeInTheDocument()
    expect(within(row).getByText(/^−2/)).toBeInTheDocument()
    expect(within(row).getByText('Зарплата')).toBeInTheDocument()
    expect(within(row).getByText('Альфа')).toBeInTheDocument()
    expect(
      within(screen.getByTestId('tx-row-tx-2')).getByLabelText('Чек прикріплено'),
    ).toBeInTheDocument()
  })

  it('has no inline action: the only button in a row is «Дії з транзакцією»', () => {
    setup()
    const buttons = within(screen.getByTestId('tx-row-tx-1')).getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Дії з транзакцією'])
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
