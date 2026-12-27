/** The salary tools of an ADMIN on the surfaces of the finance page: the lists, the detail, its menu. */
import type { ReactNode } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const viewer = vi.hoisted(() => ({ id: 'me', role: 'ADMIN' }))
const shown = vi.hoisted(() => ({ tx: null as unknown }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer }) }))
vi.mock('@/hooks/use-device-class', async (orig) => ({
  ...(await orig<object>()),
  useDeviceClass: () => 'mobile',
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  useBlocker: () => ({ status: 'idle' }),
}))
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({
        data:
          url === '/users'
            ? [
                { id: 'junior', displayName: 'Junior One', role: 'JUNIOR' },
                { id: 'hr', displayName: 'HR One', role: 'HR' },
              ]
            : url.includes('exchange-rate')
              ? { usdUah: '41', usdtUah: '41', eurUah: '45', date: '2026-12-01' }
              : shown.tx,
      }),
    ),
  },
}))

import { resetRowWrites, trackRowWrite } from '../../row-writes'
import { TransactionDetailDialog } from '../dialogs/TransactionDetailDialog'
import { DeskTable } from '../DeskTable'
import { RowActionMenu } from '../RowActionButtons'
import { TransactionList } from '../TransactionList'

const MARK = 'Різні зарплати в проєктах'
const REASON = 'взято місячну зарплату з профілю'

function salary(over: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: 'tx-1',
    type: 'SALARY',
    status: 'PENDING',
    amount: '800',
    currency: 'USD',
    txDate: '2026-12-01T00:00:00.000Z',
    createdAt: '2026-12-01T09:00:00.000Z',
    senderId: null,
    senderName: null,
    senderLabel: 'COMPANY',
    receiverId: 'junior',
    receiverName: 'Junior One',
    receiverLabel: null,
    projectId: null,
    projectName: null,
    payoutRequestId: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    notes: null,
    deletedAt: null,
    createdBy: 'other',
    salaryMonth: '2026-12',
    salaryOverrideConflict: true,
    ...over,
  } as TransactionDto
}

const show = (ui: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )

const list = (tx: TransactionDto, role = 'ADMIN') =>
  show(
    <TransactionList
      transactions={[tx]}
      loading={false}
      error={false}
      onRetry={vi.fn()}
      role={role}
      rates={undefined}
      currentUserId="me"
      search={{}}
      onSearchChange={vi.fn()}
      onDetail={vi.fn()}
    />,
  )

const onEdit = vi.fn()
function detail(tx: TransactionDto) {
  shown.tx = tx
  return show(
    <TransactionDetailDialog
      tx={tx}
      onClose={() => {}}
      actions={{ onEditManagerAttribution: onEdit, onDelete: vi.fn() }}
    />,
  )
}

beforeAll(async () => {
  await loadCatalog('uk')
})
beforeEach(() => {
  viewer.role = 'ADMIN'
  onEdit.mockReset()
  resetRowWrites()
})

describe('the mark of different project salaries', () => {
  // A paid row has no status there, so the mark has to open the place itself.
  it.each(['PENDING', 'PAID'] as const)(
    'the phone list, %s: a sign, the words in the name',
    (status) => {
      list(salary({ status }))
      const row = screen.getByTestId('finance-list-row')
      expect(within(row).getByTestId('tx-salary-conflict-icon')).toBeInTheDocument()
      expect(
        within(row).getByRole('button', { name: new RegExp(`, ${MARK}$`) }),
      ).toBeInTheDocument()
    },
  )

  it('the table: the words, and the reason for a screen reader', () => {
    show(
      <DeskTable
        rows={[salary()]}
        role="ADMIN"
        currentUserId="me"
        rates={undefined}
        handlers={{}}
        selectedId={null}
        sort="date"
        dir="desc"
        onSort={vi.fn()}
        onOpen={vi.fn()}
        onMove={vi.fn()}
      />,
    )
    expect(screen.getByTestId('tx-salary-conflict-badge')).toHaveTextContent(MARK)
    expect(screen.getByTestId('tx-salary-conflict-badge')).toHaveTextContent(REASON)
  })

  it('the detail says the reason in words', async () => {
    detail(salary())
    const note = await screen.findByTestId('detail-salary-conflict')
    expect(note).toHaveTextContent(MARK)
    expect(note).toHaveTextContent(REASON)
  })

  it.each([
    ['no conflict', { salaryOverrideConflict: false }, 'ADMIN'],
    ['another kind of row', { type: 'ADMIN_INCOME' }, 'ADMIN'],
    ['a MANAGER', {}, 'MANAGER'],
    ['a SENIOR', {}, 'SENIOR'],
  ] as const)('%s: nowhere', async (_, over, role) => {
    viewer.role = role
    const { unmount } = list(salary(over), role)
    expect(screen.queryByTestId('tx-salary-conflict-icon')).not.toBeInTheDocument()
    expect(screen.getByTestId('finance-list-row')).not.toHaveTextContent(MARK)
    unmount()
    detail(salary(over))
    expect(await screen.findByTestId('detail-head')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-salary-conflict')).not.toBeInTheDocument()
  })
})

describe('«Змінити менеджера» in the detail', () => {
  const openMenu = async () => {
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('row-action-more'))
    return user
  }

  it('stands in the menu before the deletion and opens the edit of this row', async () => {
    const tx = salary()
    detail(tx)
    const user = await openMenu()
    await screen.findByTestId('row-action-attribution')
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Змінити менеджера',
      'Видалити',
    ])
    expect(screen.getAllByRole('separator')).toHaveLength(1)
    // The sheet behind it stays in reach: a menu that holds the page would hide its button.
    expect(screen.getByRole('button', { name: 'Інші дії' })).toBeInTheDocument()
    await user.click(screen.getByTestId('row-action-attribution'))
    expect(onEdit).toHaveBeenCalledWith(tx)
  })

  it('the salary of an HR has none', async () => {
    detail(salary({ receiverId: 'hr', receiverName: 'HR One' }))
    await openMenu()
    expect(await screen.findByTestId('row-action-delete')).toBeInTheDocument()
    expect(screen.queryByTestId('row-action-attribution')).not.toBeInTheDocument()
  })

  // Every menu of a row: a line only ever stands between two items.
  it.each([
    ['the detail', 'a junior', 'junior', true],
    ['the detail', 'an HR', 'hr', true],
    ['the detail', 'someone the list does not name', 'gone', true],
    ['the detail', 'a junior, no deletion', 'junior', false],
    ['the row', 'a junior', 'junior', true],
    ['the row', 'an HR', 'hr', true],
    ['the row', 'a junior, no deletion', 'junior', false],
  ] as const)(
    '%s, %s: no line first, last or beside another line',
    async (place, _, receiverId, canDelete) => {
      const tx = salary({ receiverId })
      const handlers = {
        onEditManagerAttribution: onEdit,
        ...(canDelete && { onDelete: vi.fn() }),
      }
      const user = userEvent.setup()
      if (place === 'the detail') {
        shown.tx = tx
        show(<TransactionDetailDialog tx={tx} onClose={() => {}} actions={handlers} />)
        await user.click(await screen.findByTestId('row-action-more'))
      } else {
        show(
          <RowActionMenu tx={tx} role="ADMIN" currentUserId="me" onOpen={vi.fn()} {...handlers} />,
        )
        await user.click(screen.getByTestId('tx-row-menu-tx-1'))
      }
      const name = receiverId === 'hr' ? 'Видалити' : 'Змінити менеджера'
      await screen.findByRole('menuitem', { name })
      const roles = screen
        .getByRole('menu')
        .innerHTML.match(/(?<=role=")(menuitem|separator)(?=")/g)
      expect(roles!.join(' ')).toMatch(/^menuitem( separator menuitem| menuitem)*$/)
    },
  )

  it('waits while the answer of another action on the row is unknown', async () => {
    const tx = salary()
    await trackRowWrite(tx, () => Promise.reject({ response: { status: 504 } })).catch(() => {})
    detail(tx)
    const user = await openMenu()
    const item = await screen.findByTestId('row-action-attribution')
    expect(item).toHaveAttribute('aria-disabled', 'true')
    await user.click(item)
    expect(onEdit).not.toHaveBeenCalled()
  })
})
