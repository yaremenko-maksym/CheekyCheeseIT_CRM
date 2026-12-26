/**
 * SOL-R2-M-2: the desktop row names one party (finance-list §3.5), so the detail is the place that
 * says who paid whom, for every kind without a section of its own. A MANAGER's masking stays.
 */
import type { ReactNode } from 'react'
import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPANY_ACCOUNT_LABEL, type TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { me } = vi.hoisted(() => ({ me: { id: 'adm', role: 'ADMIN', displayName: 'Віктор' } }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { ...me } }) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params }: { children: ReactNode; params: { userId?: string } }) => (
    <a href={`/profile/${params.userId}`}>{children}</a>
  ),
}))
let currentTx: TransactionDto
let detailFails = false
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      detailFails && !url.includes('exchange-rate')
        ? Promise.reject(new Error('Network Error'))
        : Promise.resolve({ data: url.includes('exchange-rate') ? null : currentTx }),
    ),
  },
}))

import { TransactionDetailDialog } from '../TransactionDetailDialog'

const NOBODY = {
  senderId: null,
  senderName: null,
  senderLabel: null,
  receiverId: null,
  receiverName: null,
  receiverLabel: null,
}
const OLEH = { receiverId: 'p', receiverName: 'Олег' }
const COMPANY = { senderLabel: COMPANY_ACCOUNT_LABEL }

async function parties(over: Partial<TransactionDto>, who = { id: 'adm', role: 'ADMIN' }) {
  Object.assign(me, who)
  currentTx = {
    id: 'tx-1',
    status: 'PAID',
    amount: '100',
    currency: 'USDT',
    ...NOBODY,
    projectId: null,
    projectName: null,
    payoutRequestId: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    notes: null,
    salaryMonth: null,
    deletedAt: null,
    txDate: '2026-12-01T00:00:00.000Z',
    createdAt: '2026-12-01T08:00:00.000Z',
    ...over,
  } as TransactionDto
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <TransactionDetailDialog tx={currentTx} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  await screen.findByText('Дата')
  // Both reads answer on the next tick; the rows follow the detail's own data.
  await act(() => new Promise<void>((done) => setTimeout(done, 0)))
  const side = (label: string) =>
    screen.queryByText(label)?.parentElement?.textContent?.replace(label, '') ?? null
  return [side('Платник'), side('Отримувач')]
}

beforeEach(() => {
  detailFails = false
  return loadCatalog('uk')
})

describe('the detail names who paid whom', () => {
  it.each<[string, Partial<TransactionDto>, string, string]>([
    [
      'COMPANY_DEPOSIT',
      { senderId: 'p', senderName: 'Олег', receiverLabel: COMPANY_ACCOUNT_LABEL },
      'Олег',
      'Рахунок компанії',
    ],
    ['DIVIDEND_TO_ADMIN', { ...COMPANY, ...OLEH }, 'Рахунок компанії', 'Олег'],
    ['DROP_INCOME', { senderLabel: 'Клієнт', ...OLEH }, 'Клієнт', 'Олег'],
    ['PAYOUT_DROP', { senderId: 'adm', senderName: 'Віктор', ...OLEH }, 'Віктор', 'Олег'],
    ['SENIOR_PENDING_PAYOUT', { ...COMPANY, ...OLEH }, 'Рахунок компанії', 'Олег'],
    ['DROP_PENDING_PAYOUT', { ...COMPANY, ...OLEH }, 'Рахунок компанії', 'Олег'],
    [
      'PAYOUT_CONFIRMED',
      { senderId: 'p', senderName: 'Олег', receiverLabel: COMPANY_ACCOUNT_LABEL },
      'Олег',
      'Рахунок компанії',
    ],
  ])('%s', async (type, over, from, to) => {
    expect(await parties({ type: type as TransactionDto['type'], ...over })).toEqual([from, to])
    expect(screen.getByRole('link', { name: /Олег$/ })).toHaveAttribute('href', '/profile/p')
    expect(screen.queryByRole('link', { name: /Рахунок|Клієнт/ })).toBeNull()
  })

  it('PAYOUT_CONFIRMED without a payer says how it was paid, not who paid', async () => {
    const paid = { senderLabel: 'PAYOUT_METHOD:ADMIN_USDT', ...OLEH }
    expect(await parties({ type: 'PAYOUT_CONFIRMED', ...paid })).toEqual([null, 'Олег'])
    expect(screen.getAllByTestId('detail-fact').map((fact) => fact.textContent)).toContain(
      'Спосіб виплатиВиплата в USDT (підтверджено вручну)',
    )
  })

  it('a side the row does not name gets no line, never a dash', async () => {
    expect(await parties({ type: 'DROP_INCOME', ...OLEH })).toEqual([null, 'Олег'])
  })

  it('a kind no flow books names nobody', async () => {
    expect(await parties({ type: 'TOV_INCOME', senderName: 'Х', ...OLEH })).toEqual([null, null])
  })
})

describe('a MANAGER', () => {
  const MANAGER = { id: 'mgr', role: 'MANAGER' }

  it('a masked row names only the payee the API names', async () => {
    expect(await parties({ type: 'DROP_PENDING_PAYOUT' }, MANAGER)).toEqual([null, null])
  })
  it('a named payee is shown without the paying side', async () => {
    expect(await parties({ type: 'DROP_PENDING_PAYOUT', ...OLEH }, MANAGER)).toEqual([null, 'Олег'])
  })
  it('an admin-period row names both', async () => {
    const row = { type: 'DROP_PENDING_PAYOUT', ...COMPANY, ...OLEH, adminPeriod: true } as const
    expect(await parties(row, MANAGER)).toEqual(['Рахунок компанії', 'Олег'])
  })
})

describe('ADMIN_INCOME: who received the money (M-3)', () => {
  const PROJECT = { projectId: 'p1', projectName: 'Альфа', notes: 'Етап 2' }

  it('the receiver is named, not the admin who wrote the row; project and notes stay', async () => {
    const row = { type: 'ADMIN_INCOME', senderId: 'adm', senderName: 'Віктор', ...OLEH } as const
    expect((await parties({ ...row, ...PROJECT }))[1]).toBe('Олег')
    expect(screen.getByRole('link', { name: /Олег$/ })).toHaveAttribute('href', '/profile/p')
    expect(screen.getByText('Альфа')).toBeInTheDocument()
    expect(screen.getByText('Етап 2')).toBeInTheDocument()
  })

  it('an old row without a receiver names the admin it was written by', async () => {
    const row = { type: 'ADMIN_INCOME', senderId: 'p', senderName: 'Марія' } as const
    expect((await parties(row))[1]).toBe('Марія')
    expect(screen.getByRole('link', { name: /Марія$/ })).toHaveAttribute('href', '/profile/p')
  })

  it('a row that names nobody has no such line', async () => {
    expect((await parties({ type: 'ADMIN_INCOME' }))[1]).toBeNull()
  })
})

it('a MANAGER opens himself from his own payout, whose receiver arrives masked', async () => {
  const [, to] = await parties({ type: 'MANAGER_PAYOUT' }, { id: 'mgr', role: 'MANAGER' })
  expect(to).toBe('Віктор')
  expect(screen.getByRole('link', { name: /Віктор$/ })).toHaveAttribute('href', '/profile/mgr')
})

it('a detail that did not load still names the parties of its row', async () => {
  detailFails = true
  expect(await parties({ type: 'DIVIDEND_TO_ADMIN', ...COMPANY, ...OLEH })).toEqual([
    'Рахунок компанії',
    'Олег',
  ])
})

describe('what every type says in the detail (SP-M-2)', () => {
  const line = (label: string) =>
    screen.queryByText(label)?.parentElement?.textContent?.replace(label, '') ?? null
  const DELETED = { deletedAt: '2026-12-02T08:00:00.000Z', deletionReason: 'Дубль' }

  it.each(['SALARY', 'EXPENSE', 'DROP_INCOME', 'PAYOUT_ADMIN'] as const)(
    'a deleted %s reads «Видалено» in place of its status, with the reason',
    async (type) => {
      await parties({ type, ...DELETED })
      expect(screen.getByTestId('detail-deleted')).toHaveTextContent('Видалено')
      expect(screen.queryByText('Оплачено')).toBeNull()
      expect(line('Причина видалення')).toBe('Дубль')
    },
  )

  it('a live row shows its status and no deletion line, whatever an old reason says', async () => {
    await parties({ type: 'EXPENSE', ...DELETED, deletedAt: null })
    expect(screen.getByText('Оплачено')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-deleted')).toBeNull()
    expect(line('Причина видалення')).toBeNull()
  })

  it.each(['SENIOR_INCOME', 'DROP_INCOME'] as const)('a rejected %s says why', async (type) => {
    await parties({ type, status: 'REJECTED', rejectionReason: 'Немає чека' })
    expect(line('Причина відмови')).toBe('Немає чека')
  })

  it('a type without its own block shows the project and the note', async () => {
    await parties({ type: 'DROP_INCOME', projectId: 'pr', projectName: 'Альфа', notes: 'Аванс' })
    expect(line('Проєкт')).toBe('Альфа')
    expect(line('Примітки')).toBe('Аванс')
  })

  it('a salary without a month says so, never a dash', async () => {
    await parties({ type: 'SALARY' })
    expect(line('Період')).toBe('Без місяця')
  })
})
