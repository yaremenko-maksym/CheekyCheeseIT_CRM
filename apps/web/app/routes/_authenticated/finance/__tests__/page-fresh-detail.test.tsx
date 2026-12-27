/**
 * /finance after a write on a row: the detail shows the row as it is now, not the record it read
 * before, and a refusal that comes when the form is closed is told by the row and the pill.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { afterQuietStart } from '@/test/quiet-start'

const { ME, env, api } = vi.hoisted(() => ({
  ME: '00000000-0000-4000-8000-000000000001',
  env: { device: 'desktop', wide: true, rows: [] as object[], search: {} as object },
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/hooks/use-device-class', async (orig) => ({
  ...(await orig<object>()),
  useDeviceClass: () => env.device,
}))
vi.mock('@/hooks/use-media-query', async (orig) => ({
  ...(await orig<object>()),
  useMediaQuery: () => env.wide,
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: ME, role: 'ADMIN', displayName: 'Віктор' }, isLoading: false }),
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  useNavigate: () => vi.fn(),
  useBlocker: () => ({ status: 'idle' }),
  useRouterState: () => '/finance',
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (options: unknown) => ({ options, useSearch: () => env.search }),
}))
vi.mock('@/lib/axios', () => ({ api }))

import { setSessionCheck } from '@/lib/session-check'
import { MoneyPill } from '../components/MoneyPill'
import { openSavedRow } from '../open-saved-row'
import { resetRowFailures } from '../row-failures'
import { resetRowWrites } from '../row-writes'
import { tx } from './draft-fixtures'
import { Route } from '../index'

type Row = Partial<TransactionDto>
interface Write {
  row: Row
  /** What the server makes of the row. */
  after: Row
  search?: object
  action: string
  answer: () => Promise<void>
  /** What the detail says after it: its status, or why the row was deleted. */
  says: RegExp
}

const click = async (id: string) => fireEvent.click(await screen.findByTestId(id))
const receipt = async (url: string) =>
  fireEvent.change(await screen.findByTestId('receipt-input-url-field'), { target: { value: url } })
const ONCHAIN = `https://etherscan.io/tx/0x${'ab'.repeat(32)}`
const DELETED = '2026-12-20T10:00:00.000Z'
const reason = (field: string, confirm: string) => async () => {
  fireEvent.change(await screen.findByTestId(field), { target: { value: 'помилка' } })
  await afterQuietStart()
  await click(confirm)
}
const OPEN_DEBT = { status: 'PENDING_PAYMENT', currency: 'USDT', receiverId: 'sen' } as const

const WRITES: Record<string, Write> = {
  'a paid salary': {
    row: { type: 'SALARY', status: 'PENDING', receiverId: 'jun', salaryMonth: '2026-11' },
    after: { status: 'PAID' },
    action: 'salary',
    answer: async () => {
      await click(`pay-salary-account-admin-${ME}`)
      await receipt(ONCHAIN)
      await click('pay-salary-submit')
    },
    says: /Оплачено/,
  },
  'a settled debt': {
    row: { ...OPEN_DEBT, type: 'SENIOR_PENDING_PAYOUT' },
    after: { type: 'SENIOR_INCOME', status: 'PAID' },
    action: 'settle',
    answer: async () => {
      await click(`settle-senior-account-admin-${ME}`)
      await receipt(ONCHAIN)
      await click('settle-senior-submit')
    },
    says: /Оплачено/,
  },
  'a confirmed payout': {
    row: { ...OPEN_DEBT, type: 'PAYOUT', payoutRequestId: 'req' },
    after: { status: 'PAID' },
    action: 'confirm',
    answer: async () => {
      const select = await screen.findByTestId('confirm-payout-admin-select')
      await waitFor(() => expect(select).toBeEnabled())
      fireEvent.click(select)
      await click(`confirm-payout-admin-option-${ME}`)
      await click('confirm-payout-method-cash')
      await click('confirm-payout-submit')
    },
    says: /Оплачено/,
  },
  'a validated income': {
    row: { type: 'SENIOR_INCOME', status: 'PENDING', receiverId: 'sen' },
    after: { status: 'VALIDATED' },
    action: 'validate',
    answer: async () => {
      await afterQuietStart()
      await click('validate-transaction-confirm')
      await screen.findByTestId('validate-confirm-ok')
      await afterQuietStart()
      await click('validate-confirm-ok')
    },
    says: /Валідовано/,
  },
  'a deleted expense': {
    row: { type: 'EXPENSE', status: 'PAID' },
    after: { deletedAt: DELETED, deletionReason: 'помилка' },
    search: { deleted: '1' },
    action: 'delete',
    answer: reason('delete-tx-reason-input', 'delete-tx-confirm-button'),
    says: /Причина видалення/,
  },
  'a restored expense': {
    row: { type: 'EXPENSE', status: 'PAID', deletedAt: DELETED, deletionReason: 'помилка' },
    after: { deletedAt: null, deletionReason: null },
    search: { deleted: '1' },
    action: 'restore',
    answer: reason('restore-tx-reason-input', 'restore-tx-confirm-button'),
    says: /Оплачено/,
  },
}
const LAYOUTS = [
  ['the docked panel', { device: 'desktop', wide: true }],
  ['the pane of a tablet', { device: 'tablet', wide: true }],
  ['a phone, by «Відкрити»', { device: 'mobile', wide: false }],
] as const

beforeAll(async () => {
  await loadCatalog('uk')
  Element.prototype.scrollIntoView = () => {}
})
beforeEach(() => {
  localStorage.clear()
  resetRowWrites()
  resetRowFailures()
  setSessionCheck({ knownUserId: () => ME, confirmUserId: () => Promise.resolve(ME) })
  api.get.mockReset().mockImplementation((url: string) =>
    Promise.resolve({
      data:
        url === '/transactions'
          ? env.rows
          : url === '/finance/cash-parties'
            ? [{ id: ME, displayName: 'Віктор' }]
            : url.startsWith('/transactions/')
              ? env.rows[0]
              : [],
    }),
  )
})

async function page() {
  const { component: Page } = (Route as unknown as { options: { component: React.ComponentType } })
    .options
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <Page />
      <MoneyPill />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  if (env.device === 'desktop') await click('tx-row-one')
  else {
    const row = await screen.findByTestId('finance-list-row')
    fireEvent.click(within(row).getAllByRole('button')[0]!)
  }
  await waitFor(() => expect(qc.getQueryData(['transaction', 'one'])).toBeDefined())
  return qc
}

/** Opens the action of the row and answers its form; the id of the action comes back. */
async function send(write: Write): Promise<string> {
  const action = `row-action-${write.action}`
  if (!screen.queryByTestId(action)) await userEvent.click(screen.getByTestId('row-action-more'))
  await click(action)
  await write.answer()
  await waitFor(() =>
    expect([api.post, api.patch, api.delete].flatMap((sent) => sent.mock.calls)).toHaveLength(1),
  )
  return action
}

describe.each(LAYOUTS)('%s', (_layout, view) => {
  it.each(Object.entries(WRITES))('%s', async (_name, write) => {
    Object.assign(env, view, {
      rows: [tx({ id: 'one', ...write.row })],
      search: write.search ?? {},
    })
    for (const send of [api.post, api.patch, api.delete])
      send.mockReset().mockImplementation(() => {
        env.rows = [{ ...env.rows[0], ...write.after }]
        return Promise.resolve({ data: env.rows[0] })
      })
    await page()
    const action = await send(write)
    if (env.device === 'mobile')
      act(() => openSavedRow('one', ME, { isDeleted: !!write.after.deletedAt }))
    const place = write.after.deletedAt ? 'detail-facts' : 'detail-status'
    await waitFor(() => expect(screen.getByTestId(place)).toHaveTextContent(write.says))
    const more = screen.queryByTestId('row-action-more')
    if (more) await userEvent.click(more)
    expect(screen.queryByTestId(action)).not.toBeInTheDocument()
  })
})

describe('the list and the single record disagree', () => {
  const PENDING = tx({ id: 'one', type: 'SALARY', status: 'PENDING', receiverId: 'jun' })
  const status = () => screen.getByTestId('detail-status')
  const start = async () => {
    Object.assign(env, { device: 'desktop', wide: true, search: {}, rows: [PENDING] })
    const qc = await page()
    // From now on the server knows it as paid; the clock of the reads moves on.
    env.rows = [{ ...PENDING, status: 'PAID' }]
    await new Promise((done) => setTimeout(done, 5))
    return qc
  }

  it('the list was read later: the detail shows its state and no payment', async () => {
    const qc = await start()
    expect(screen.getByTestId('row-action-salary')).toBeInTheDocument()
    await act(() => qc.refetchQueries({ queryKey: ['transactions'] }))
    await waitFor(() => expect(status()).toHaveTextContent('Оплачено'))
    expect(screen.queryByTestId('row-action-salary')).not.toBeInTheDocument()
  })

  it('the single record was read later: it shows that one', async () => {
    const qc = await start()
    await act(() => qc.refetchQueries({ queryKey: ['transaction'] }))
    await waitFor(() => expect(status()).toHaveTextContent('Оплачено'))
  })
})

it('a settle without an answer, the debt closed by somebody else: «Оновити» shows the row and claims nothing', async () => {
  const write = WRITES['a settled debt']!
  const debt = tx({ id: 'one', ...write.row })
  Object.assign(env, { device: 'desktop', wide: true, rows: [debt], search: {} })
  for (const post of [api.post, api.patch, api.delete])
    post.mockReset().mockRejectedValue(Object.assign(new Error('x'), { isAxiosError: true }))
  await page()
  const action = await send(write)
  expect(await screen.findByTestId('row-write-unknown-banner')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

  env.rows = [{ ...debt, status: 'PAID', updatedAt: '2026-12-01T10:00:00.000Z' }]
  await userEvent.click(screen.getByRole('button', { name: 'Оновити' }))
  await waitFor(() => expect(screen.getByTestId('detail-status')).toHaveTextContent('Оплачено'))
  expect(screen.queryByTestId('row-write-unknown-banner')).not.toBeInTheDocument()
  expect(screen.queryByTestId(action)).not.toBeInTheDocument()
  expect(screen.queryByText(/Розрахунок проведено/)).not.toBeInTheDocument()
})

describe('a write that is refused', () => {
  const NAMED: Record<string, string> = {
    'a paid salary': 'Виплата зарплати',
    'a settled debt': 'Розрахунок',
    'a confirmed payout': 'Підтвердження оплати',
    'a validated income': 'Валідація доходу',
    'a deleted expense': 'Видалення',
    'a restored expense': 'Відновлення',
  }
  /** The write waits; `refuse` answers it. */
  const start = async (write: Write) => {
    Object.assign(env, {
      device: 'desktop',
      wide: true,
      rows: [tx({ id: 'one', receiverName: 'Олег', ...write.row })],
      search: write.search ?? {},
    })
    let refuse = () => {}
    const answer = new Promise((_done, fail) => {
      const body = { statusCode: 409, code: 'GENERIC', message: 'no' }
      refuse = () =>
        fail(
          Object.assign(new Error('x'), {
            isAxiosError: true,
            response: { status: 409, data: body },
          }),
        )
    })
    for (const post of [api.post, api.patch, api.delete])
      post.mockReset().mockImplementation(() => answer)
    await page()
    await send(write)
    return () => act(async () => refuse())
  }
  const pill = () => screen.queryByTestId('row-failure-pill')
  const mark = () => screen.queryByTestId('tx-row-write-failed-one')

  it.each(Object.entries(WRITES))('after its form was closed: %s', async (name, write) => {
    const refuse = await start(write)
    await afterQuietStart()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(pill()).not.toBeInTheDocument()
    await refuse()
    expect(pill()).toHaveTextContent(/^Не збережено: .?\d/)
    expect(pill()).toHaveTextContent(`${NAMED[name]}, `)
    expect(pill()).toHaveTextContent(/, о \d\d:\d\d/)
    expect(screen.getByTestId('money-pill-live')).toHaveTextContent(/^Не збережено: /)
    // The row keeps its own state beside the mark.
    expect(mark()).toHaveTextContent('Не збережено')
    fireEvent.click(pill()!)
    await waitFor(() => expect(mark()).not.toBeInTheDocument())
    expect(pill()).not.toBeInTheDocument()
    expect(screen.getByTestId('detail-facts')).toBeInTheDocument()
  })

  it('while its form is open only the form says it', async () => {
    const refuse = await start(WRITES['a paid salary']!)
    await refuse()
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toBeVisible()
    expect(pill()).not.toBeInTheDocument()
    expect(mark()).not.toBeInTheDocument()
  })

  it('the row and its record are read again: another person may have paid it', async () => {
    const write = WRITES['a paid salary']!
    const refuse = await start(write)
    env.rows = [{ ...env.rows[0], ...write.after }]
    await refuse()
    await afterQuietStart()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByTestId('detail-status')).toHaveTextContent('Оплачено'))
    expect(screen.queryByTestId('row-action-salary')).not.toBeInTheDocument()
  })
})
