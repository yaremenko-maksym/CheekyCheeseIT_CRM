/**
 * The sheet, the dialog and the panes around the card of a record: which buttons, keys and sections a
 * person has there, and which of two answers about the row is the newer one.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement, ReactNode } from 'react'
import { COMPANY_ACCOUNT_LABEL, type TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import type { RowActionHandlers } from '../../RowActionButtons'
import { TransactionDetailDialog, TransactionDetailPane } from '../TransactionDetailDialog'

const env = vi.hoisted(() => ({
  device: 'mobile' as 'mobile' | 'desktop',
  role: 'ADMIN',
  detail: (): Promise<unknown> => new Promise(() => {}),
}))
vi.mock('@/hooks/use-leave-guard', () => ({ useLeaveGuard: () => ({ status: 'idle' }) }))
vi.mock('@/hooks/use-device-class', async (orig) => ({
  ...(await orig<object>()),
  useDeviceClass: () => env.device,
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'me', role: env.role, displayName: 'Я' } }),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/x">{children}</a>,
}))
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      url.includes('exchange-rate') ? new Promise(() => {}) : env.detail(),
    ),
  },
}))
vi.mock('../receipt-panel', () => ({ ReceiptPanel: () => <p>preview</p> }))

const TX = {
  id: 'tx-1',
  type: 'SALARY',
  status: 'PENDING',
  amount: '2150.00',
  currency: 'USD',
  senderId: null,
  senderLabel: COMPANY_ACCOUNT_LABEL,
  senderName: null,
  receiverId: 'dev',
  receiverLabel: null,
  receiverName: 'Анна',
  projectId: null,
  projectName: null,
  payoutRequestId: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  salaryMonth: '2026-11',
  txDate: '2026-11-16T00:00:00.000Z',
  createdBy: 'me',
  createdAt: '2026-11-16T00:00:00.000Z',
} as unknown as TransactionDto
type Over = Partial<Record<keyof TransactionDto, unknown>>
const tx = (over: Over = {}) => ({ ...TX, ...over }) as TransactionDto

let client: QueryClient
const show = (ui: ReactElement) =>
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  })
const detail = (over: Over = {}, actions?: RowActionHandlers) =>
  show(<TransactionDetailDialog tx={tx(over)} onClose={() => {}} {...(actions && { actions })} />)

beforeEach(async () => {
  await loadCatalog('uk')
  env.device = 'mobile'
  env.role = 'ADMIN'
  env.detail = () => new Promise(() => {})
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

describe('the bars of the sheet', () => {
  it('without an action there is no bar at the lower edge', () => {
    detail()
    expect(screen.getByTestId('detail-facts')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-footer')).not.toBeInTheDocument()
  })

  it('only the payment to the company: it stands there alone', () => {
    const pay = vi.fn()
    const row = tx({ type: 'SENIOR_INCOME' })
    show(<TransactionDetailDialog tx={row} onClose={() => {}} canQuickPayout onQuickPayout={pay} />)
    const bar = within(screen.getByTestId('detail-footer'))
    expect(bar.getAllByRole('button').map((b) => b.textContent)).toEqual(['Сплатити компанії'])
    expect(bar.queryByTestId('row-action-buttons')).not.toBeInTheDocument()
    fireEvent.click(bar.getByRole('button'))
    expect(pay).toHaveBeenCalledWith(row)
  })

  it('«Редагувати» names its key only in the panel, where the key works', () => {
    const edit = () => screen.getByTestId('row-action-edit')
    const { unmount } = detail({}, { onAdminEdit: vi.fn() })
    expect(edit()).toHaveTextContent(/^Редагувати$/)
    expect(edit()).not.toHaveAttribute('aria-keyshortcuts')
    unmount()
    show(<TransactionDetailPane tx={tx()} actions={{ onAdminEdit: vi.fn() }} onClose={vi.fn()} />)
    expect(edit()).toHaveTextContent(/^РедагуватиE$/)
    expect(edit()).toHaveAttribute('aria-keyshortcuts', 'E')
  })
})

describe('the key E in a pane', () => {
  const pane = (onClose?: () => void) => {
    const onAdminEdit = vi.fn()
    show(
      <TransactionDetailPane
        tx={tx()}
        actions={{ onAdminEdit, onDelete: vi.fn() }}
        {...(onClose && { onClose })}
      />,
    )
    return onAdminEdit
  }
  const e = (target: Element) => fireEvent.keyDown(target, { key: 'e' })

  it('edits in the panel, not in the pane beside the list of a tablet', () => {
    const inPanel = pane(vi.fn())
    e(screen.getByTestId('detail-facts'))
    expect(inPanel).toHaveBeenCalledTimes(1)
    const inSplit = pane()
    e(screen.getAllByTestId('detail-facts')[1]!)
    expect(inSplit).not.toHaveBeenCalled()
  })

  it('pressed in the menu of the panel it belongs to the menu', async () => {
    const onAdminEdit = pane(vi.fn())
    await userEvent.click(screen.getByTestId('row-action-more'))
    e(screen.getByRole('menuitem', { name: 'Видалити' }))
    expect(onAdminEdit).not.toHaveBeenCalled()
  })
})

describe('the receipt', () => {
  const section = () => screen.queryByRole('region', { name: 'Чек' })?.textContent ?? null
  const RECEIPT = { receiptDocumentId: 'd1' }
  // A HR neither wrote these rows nor may change their receipt.
  const OTHER = { createdBy: 'else' }

  it.each<[string, string, Over, string | null]>([
    ['none, and nothing to do about it', 'HR', OTHER, 'ЧекНемає прикріпленого чека'],
    ['none, for who may attach one', 'ADMIN', {}, 'ЧекПрикріпити чек'],
    ['one, to look at', 'HR', { ...OTHER, ...RECEIPT }, 'Чекpreview'],
    ['one, for who may replace it', 'ADMIN', RECEIPT, 'ЧекpreviewЗамінити чек'],
    ['a payout has its hash instead', 'ADMIN', { type: 'PAYOUT', ...RECEIPT }, null],
  ])('%s', (_name, role, over, expected) => {
    env.role = role
    detail(over)
    expect(section()).toBe(expected)
  })
})

describe('the head', () => {
  const title = () => screen.getByTestId('detail-title').textContent
  it.each<[string, string, Over, string]>([
    ['their own salary by its month', 'JUNIOR', { receiverId: 'me' }, 'листопад 2026 р.'],
    ['the same for an HR', 'HR', { receiverId: 'me' }, 'листопад 2026 р.'],
    [
      'their own salary without a month, as in the list of salaries',
      'JUNIOR',
      { receiverId: 'me', salaryMonth: null },
      'Без місяця',
    ],
    ['a salary, for a MANAGER, by the name, as in their list', 'MANAGER', {}, 'Анна'],
    [
      'a record without a name by its kind, as in the list',
      'MANAGER',
      {
        type: 'EXPENSE',
        receiverId: null,
        receiverName: null,
        receiverLabel: null,
        senderName: null,
        senderLabel: null,
        projectName: null,
      },
      'Витрата',
    ],
    ['a salary, for an ADMIN, by who receives', 'ADMIN', {}, 'Анна'],
    [
      'a deposit, for the one who paid it, by the company account',
      'SENIOR',
      {
        type: 'COMPANY_DEPOSIT',
        senderId: 'me',
        receiverId: null,
        receiverName: null,
        receiverLabel: null,
        projectName: null,
      },
      'Рахунок компанії',
    ],
    [
      'another record by the other side, also with a month',
      'HR',
      { type: 'EXPENSE', senderId: 'me', receiverName: null, receiverLabel: 'Оренда' },
      'Оренда',
    ],
  ])('%s', (_name, role, over, expected) => {
    env.role = role
    detail(over)
    expect(title()).toBe(expected)
  })

  it.each([
    ['EUR', true],
    ['UAH', true],
    ['USD', false],
  ])('%s keeps the place of its own amount while the rate comes: %s', (currency, isKept) => {
    detail({ currency })
    expect(screen.queryAllByTestId('detail-original')).toHaveLength(isKept ? 1 : 0)
  })
})

describe('the row of a list and the record read alone', () => {
  const row = tx({ type: 'PAYOUT', notes: 'зі списку' })
  const alone = {
    ...row,
    notes: 'окремо',
    payoutRequestId: 'r1',
    payoutRequest: { incomeAmount: '2000.00', payableAmount: '900.00', seniorSharePercent: null },
  }
  const AT = 1_800_000_000_000
  /** The lines shown when the record came at `AT` and these lists at their own times. */
  const read = (lists: [string, unknown, number][]) => {
    client.setQueryData(['transaction', 'tx-1'], alone, { updatedAt: AT })
    for (const [key, data, at] of lists) client.setQueryData([key], data, { updatedAt: at })
    show(<TransactionDetailDialog tx={row} onClose={() => {}} />)
    const text = screen.getByTestId('detail-facts').textContent!.replace(/\s/g, ' ')
    // The amounts of the payout come only with the record: they stay in either case.
    expect(text).toContain('Дохід сеньйора2 000,00 USDT')
    return /зі списку|окремо/.exec(text)![0]
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: AT + 1000, toFake: ['Date'] })
    return () => vi.useRealTimers()
  })

  it.each<[string, [string, unknown, number][], string]>([
    ['a newer list wins', [['transactions', [row], AT + 1]], 'зі списку'],
    [
      'also beside a list without this row',
      [
        ['transactions', [row], AT + 1],
        ['other', [], AT + 1],
      ],
      'зі списку',
    ],
    ['of the same moment the record wins', [['transactions', [row], AT]], 'окремо'],
    ['an older list loses', [['transactions', [row], AT - 1]], 'окремо'],
    ['a newer list without this row says nothing', [['transactions', [tx()], AT + 1]], 'окремо'],
    ['nor does an answer that is no list', [['transactions', { items: [row] }, AT + 1]], 'окремо'],
  ])('%s', (_name, lists, expected) => {
    expect(read(lists)).toBe(expected)
  })
})

it('a payout read alone without its request keeps no places for its amounts', async () => {
  const row = tx({ type: 'PAYOUT', payoutRequestId: 'r1' })
  let answer!: (value: unknown) => void
  env.detail = () => new Promise((done) => (answer = done))
  show(<TransactionDetailDialog tx={row} onClose={() => {}} />)
  expect(screen.getByText('Дохід сеньйора')).toBeInTheDocument()
  await act(async () => answer({ data: row }))
  await vi.waitFor(() => expect(screen.queryByText('Дохід сеньйора')).not.toBeInTheDocument())
})
