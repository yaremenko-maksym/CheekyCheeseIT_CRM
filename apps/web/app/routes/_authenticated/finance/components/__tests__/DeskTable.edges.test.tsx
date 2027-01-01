/** Desktop table edges (mutation round 4): tab stop, keys, headers, state classes, shortcut registry. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COMPANY_ACCOUNT_LABEL, type TransactionDto } from '@crm/shared'
import { i18n } from '@/lib/i18n'
import { useRegisteredShortcuts } from '@/lib/shortcuts'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { resetRowWrites } from '../../row-writes'
import { DeskTable } from '../DeskTable'
import type { RowActionHandlers } from '../RowActionButtons'

beforeAll(async () => {
  await loadCatalog('uk')
})
afterEach(() => resetRowWrites())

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
  receiverLabel: 'Хостинг',
})
const income = tx({
  id: 'tx-3',
  type: 'ADMIN_INCOME',
  status: 'PAID',
  receiverId: null,
  receiverName: null,
  senderName: 'Клієнт',
})

type Props = Parameters<typeof DeskTable>[0]
function setup(over: Partial<Props> = {}) {
  const h: Required<
    Pick<
      RowActionHandlers,
      'onPaySalary' | 'onAddSalaryPart' | 'onAdminEdit' | 'onDelete' | 'onAttachReceipt'
    >
  > = {
    onPaySalary: vi.fn(),
    onAddSalaryPart: vi.fn(),
    onAdminEdit: vi.fn(),
    onDelete: vi.fn(),
    onAttachReceipt: vi.fn(),
  }
  const props: Props = {
    rows: [salary, expense],
    role: 'ADMIN',
    currentUserId: 'me',
    rates: undefined,
    handlers: h,
    selectedId: null,
    sort: 'date',
    dir: 'desc',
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
  return { ...props, h, user }
}
const row = (id: string) => screen.getByTestId(`tx-row-${id}`)
const trigger = (id: string) => within(row(id)).getByRole('button', { name: 'Інші дії' })
function captureErrors() {
  const errors: unknown[] = []
  const on = (e: ErrorEvent) => {
    errors.push(e.error)
    e.preventDefault()
  }
  window.addEventListener('error', on)
  return { errors, stop: () => window.removeEventListener('error', on) }
}

describe('DeskTable tab stop', () => {
  it('the first row by default, the selected one when set', () => {
    setup()
    expect(row('tx-1')).toHaveAttribute('tabindex', '0')
    expect(row('tx-2')).toHaveAttribute('tabindex', '-1')
  })

  it('the selected row holds the stop', () => {
    setup({ selectedId: 'tx-2' })
    expect(row('tx-2')).toHaveAttribute('tabindex', '0')
    expect(row('tx-1')).toHaveAttribute('tabindex', '-1')
  })

  it('a focused row takes the stop over the selected one', () => {
    setup({ selectedId: 'tx-1' })
    fireEvent.focus(row('tx-2'))
    expect(row('tx-2')).toHaveAttribute('tabindex', '0')
    expect(row('tx-1')).toHaveAttribute('tabindex', '-1')
  })

  it('focus inside a row (its «…») does not move the stop', () => {
    setup()
    fireEvent.focus(trigger('tx-2'))
    expect(row('tx-1')).toHaveAttribute('tabindex', '0')
  })

  it('an empty table renders without a stop', () => {
    setup({ rows: [] })
    expect(screen.getByTestId('finance-desk-table')).toBeInTheDocument()
  })
})

describe('DeskTable keys', () => {
  it('↑ on the first row stays put', async () => {
    const { user, onMove } = setup()
    const { errors, stop } = captureErrors()
    row('tx-1').focus()
    await user.keyboard('{ArrowUp}')
    stop()
    expect(errors).toEqual([])
    expect(onMove).not.toHaveBeenCalled()
  })

  it('Enter on a cell, not the row, does not open it', () => {
    const { onOpen } = setup()
    fireEvent.keyDown(within(row('tx-1')).getAllByRole('cell')[1]!, { key: 'Enter' })
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('the context-menu key opens the row menu; F10 alone and Shift+other keys do not', async () => {
    const { user } = setup()
    row('tx-1').focus()
    await user.keyboard('{F10}')
    expect(screen.queryByRole('menu')).toBeNull()
    await user.keyboard('{Shift>}{x}{/Shift}')
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.keyDown(row('tx-1'), { key: 'ContextMenu' })
    expect(await screen.findByRole('menu')).toBeInTheDocument()
  })

  it('the menu of another row, pressed while one is open, opens and stays', async () => {
    const { user } = setup()
    await user.click(trigger('tx-2'))
    await user.click(trigger('tx-1'))
    // A closed menu gives the focus back in a later task.
    await act(() => new Promise<void>((done) => setTimeout(done, 50)))
    expect(screen.queryByTestId('tx-row-open-tx-2')).not.toBeInTheDocument()
    expect(screen.getByTestId('tx-row-open-tx-1')).toBeInTheDocument()
  })

  it('no menu is open at first', () => {
    setup()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('«A» on a row without a primary action does nothing, not even its first item', async () => {
    const { user, h } = setup()
    const { errors, stop } = captureErrors()
    row('tx-2').focus()
    await user.keyboard('a')
    stop()
    expect(errors).toEqual([])
    expect(h.onAttachReceipt).not.toHaveBeenCalled()
  })

  it('«A» / «E» on a row with no action at all are harmless', async () => {
    const { user } = setup({ role: 'HR' })
    const { errors, stop } = captureErrors()
    row('tx-1').focus()
    await user.keyboard('a')
    await user.keyboard('e')
    stop()
    expect(errors).toEqual([])
  })

  it('«E» on a deleted row, which has no edit, does nothing', async () => {
    const { user, h } = setup({ rows: [{ ...salary, deletedAt: '2026-12-01T00:00:00.000Z' }] })
    const { errors, stop } = captureErrors()
    row('tx-1').focus()
    await user.keyboard('e')
    stop()
    expect(errors).toEqual([])
    expect(h.onAdminEdit).not.toHaveBeenCalled()
  })

  it('«A» on a sort header does not act on a row', async () => {
    const { user, h } = setup()
    screen.getByRole('button', { name: 'Сортування: Дата' }).focus()
    await user.keyboard('a')
    expect(h.onPaySalary).not.toHaveBeenCalled()
  })

  it('«E» with focus outside the table does nothing', async () => {
    const { user, h } = setup()
    const { errors, stop } = captureErrors()
    // eslint-disable-next-line testing-library/no-node-access -- the test needs focus outside the table, and only the document can drop it
    ;(document.activeElement as HTMLElement | null)?.blur()
    await user.keyboard('e')
    stop()
    expect(errors).toEqual([])
    expect(h.onAdminEdit).not.toHaveBeenCalled()
  })

  it('«A» from another table’s row with the same id does nothing', async () => {
    const { user, h } = setup()
    render(
      <table>
        <tbody>
          <tr data-tx-id="tx-1">
            <td>
              <button type="button">outside</button>
            </td>
          </tr>
        </tbody>
      </table>,
    )
    screen.getByRole('button', { name: 'outside' }).focus()
    await user.keyboard('a')
    expect(h.onPaySalary).not.toHaveBeenCalled()
  })

  it('registers «A» and «E» in the list group, «E» for ADMIN only, with their labels', () => {
    let list: readonly {
      key: string
      label: unknown
      group?: string
      roles?: readonly string[]
    }[] = []
    function Probe() {
      list = useRegisteredShortcuts()
      return null
    }
    setup()
    render(<Probe />)
    const a = list.find((s) => s.key === 'a')!
    const e = list.find((s) => s.key === 'e')!
    const label = (s: { label: unknown }) => i18n._(s.label as Parameters<typeof i18n._>[0])
    expect([label(a), a.group, a.roles]).toEqual(['Основна дія транзакції', 'list', undefined])
    expect([label(e), e.group, e.roles]).toEqual(['Редагувати транзакцію', 'list', ['ADMIN']])
  })
})

describe('DeskTable headers', () => {
  it('the active header is marked; the others show the neutral icon, dimmed', () => {
    setup()
    const date = screen.getByRole('button', { name: 'Сортування: Дата' })
    const desc = screen.getByRole('button', { name: 'Сортування: Опис' })
    expect(date).toHaveClass('text-foreground')
    expect(desc).not.toHaveClass('text-foreground')
    // eslint-disable-next-line testing-library/no-node-access -- the lucide icon class is the only cue of the sort state
    expect(date.querySelector('.lucide-arrow-down')).not.toHaveClass('opacity-50')
    // eslint-disable-next-line testing-library/no-node-access -- the lucide icon class is the only cue of the sort state
    expect(desc.querySelector('.lucide-chevrons-up-down')).toHaveClass('opacity-50')
  })

  it('an ascending description order: the up arrow, aria-sort, and a click sorts by description', () => {
    const { onSort } = setup({ sort: 'description', dir: 'asc' })
    const desc = screen.getByRole('button', { name: 'Сортування: Опис' })
    // eslint-disable-next-line testing-library/no-node-access -- the lucide icon class is the only cue of the sort state
    expect(desc.querySelector('.lucide-arrow-up')).not.toBeNull()
    expect(screen.getByRole('columnheader', { name: /Опис/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    )
    fireEvent.click(desc)
    expect(onSort).toHaveBeenCalledWith('description')
  })
})

describe('DeskTable rows', () => {
  it('the selected row is raised; others are not', () => {
    setup({ selectedId: 'tx-1' })
    expect(row('tx-1')).toHaveClass('bg-accent')
    expect(row('tx-2')).not.toHaveClass('bg-accent')
    expect(trigger('tx-1')).toHaveClass('opacity-100')
    expect(trigger('tx-2')).not.toHaveClass('opacity-100')
  })

  it('a deleted row is muted and marked; its income loses the positive ink', () => {
    setup({ rows: [{ ...income, id: 'd', deletedAt: '2026-11-17T00:00:00.000Z' }, expense] })
    expect(row('d')).toHaveClass('text-muted-foreground')
    expect(within(row('d')).getAllByRole('cell')[2]).not.toHaveClass('text-emerald-400')
    expect(row('d')).toHaveAttribute('data-tx-deleted', 'true')
    expect(row('tx-2')).not.toHaveClass('text-muted-foreground')
    expect(row('tx-2')).not.toHaveAttribute('data-tx-deleted')
  })

  it('an income amount takes the positive ink; an expense does not', () => {
    setup({ rows: [income, expense] })
    const amount = (id: string) => within(row(id)).getAllByRole('cell')[2]!
    expect(amount('tx-3')).toHaveClass('text-emerald-400')
    expect(amount('tx-2')).not.toHaveClass('text-emerald-400')
  })

  it('a clip only with a receipt', () => {
    setup({ rows: [expense, tx({ id: 'r', receiptDocumentId: 'doc' })] })
    expect(within(row('tx-2')).queryByRole('img', { name: 'Чек прикріплено' })).toBeNull()
    expect(within(row('r')).getByRole('img', { name: 'Чек прикріплено' })).toBeInTheDocument()
  })

  it('a row without a project says so', () => {
    setup({ rows: [tx({ id: 'n', projectName: null })] })
    expect(within(row('n')).getByText('Без проєкту')).toBeInTheDocument()
  })

  it('the company account is named in the title', () => {
    setup({
      rows: [
        tx({
          id: 'c',
          receiverName: null,
          receiverId: null,
          receiverLabel: COMPANY_ACCOUNT_LABEL,
          senderName: null,
          projectName: null,
        }),
      ],
    })
    expect(within(row('c')).getAllByRole('cell')[1]).toHaveTextContent('Рахунок компанії')
  })

  it('only a row with a primary action keeps «…» visible at ≥ 1440', () => {
    setup()
    expect(trigger('tx-1')).toHaveClass('min-[1440px]:opacity-100')
    expect(trigger('tx-2')).not.toHaveClass('min-[1440px]:opacity-100')
  })

  it('a selected row with a primary action uses the plain visible class', () => {
    setup({ selectedId: 'tx-1' })
    expect(trigger('tx-1')).not.toHaveClass('min-[1440px]:opacity-100')
  })

  it('a row with no parseable day shows an empty date cell', () => {
    setup({ rows: [tx({ id: 'x', txDate: null, createdAt: 'bad' })] })
    expect(within(row('x')).getAllByRole('cell')[0]!.textContent).toBe('')
  })
})

describe('DeskTable — admin-period row (#1639)', () => {
  it('carries the badge and offers only «Відкрити»', async () => {
    const { user } = setup({ rows: [{ ...salary, adminPeriod: true }, expense] })
    expect(within(row('tx-1')).getByTestId('tx-admin-period-badge')).toBeInTheDocument()
    expect(within(row('tx-2')).queryByTestId('tx-admin-period-badge')).toBeNull()
    await user.click(trigger('tx-1'))
    const items = await screen.findAllByRole('menuitem')
    expect(items).toHaveLength(1)
    expect(items[0]).toHaveAttribute('data-testid', 'tx-row-open-tx-1')
  })
})
