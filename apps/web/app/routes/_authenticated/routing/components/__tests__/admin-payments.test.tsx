/** The payment windows of Home, the real ones: an answer can come after its window was closed. */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/axios'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const send = vi.hoisted(() => vi.fn<(id: string) => Promise<void>>())
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'me', displayName: 'Адмін', role: 'ADMIN' } }),
}))
vi.mock('@/routes/_authenticated/finance/api', async (original) => {
  const real = await original<typeof import('@/routes/_authenticated/finance/api')>()
  return {
    ...real,
    financeApi: {
      ...real.financeApi,
      paySalary: send,
      confirmPayout: send,
      settleSeniorPayoutFromTransaction: send,
      getCashParties: () => Promise.resolve([{ id: 'me', displayName: 'Адмін' }]),
    },
  }
})

import { AdminDashboard } from '../AdminDashboard'

// An old day asks for a reason.
const TODAY = new Date().toISOString()
const row = (n: number, type: string, status: string) => ({
  id: `00000000-0000-4000-a000-00000000000${n}`,
  type,
  status,
  senderId: null,
  senderName: null,
  senderLabel: 'COMPANY',
  receiverId: '00000000-0000-4000-a000-0000000000ff',
  receiverName: `Person ${n}`,
  receiverLabel: null,
  projectId: null,
  projectName: null,
  amount: '500',
  currency: 'USDT',
  txDate: TODAY,
  createdAt: TODAY,
  payoutRequestId: null,
  canPay: true,
})
const SALARY = [row(1, 'SALARY', 'PENDING'), row(2, 'SALARY', 'PENDING')] as const
const PAYOUT = row(3, 'PAYOUT', 'PENDING_PAYMENT')

let answer: Record<string, () => void> = {}
beforeEach(async () => {
  await loadCatalog('uk')
  answer = {}
  send.mockReset()
  send.mockImplementation((id) => new Promise((resolve) => (answer[id] = resolve)))
  api.defaults.adapter = (config) =>
    Promise.resolve({
      data: {
        kpis: { activeProjects: 5, employees: 12, projectsUnpaidThisMonth: 2, activeInterviews: 3 },
        activeTransactions: [...SALARY, PAYOUT],
      },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <I18nTestProvider>
        <AdminDashboard />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
})

const submit = () => screen.getByTestId('pay-salary-submit')
async function open(tx: { id: string }) {
  fireEvent.click(await screen.findByTestId(`tx-row-pay-salary-${tx.id}`))
  const amount = await screen.findByTestId('pay-salary-amount-field')
  await waitFor(() => expect(within(amount).getByRole('textbox')).toHaveValue('500.00'))
  await screen.findByTestId('pay-salary-account-admin-me')
  fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
    target: { value: `https://etherscan.io/tx/0x${'a'.repeat(64)}` },
  })
}
async function pay(tx: { id: string }) {
  await open(tx)
  fireEvent.click(submit())
  await waitFor(() => expect(send).toHaveBeenLastCalledWith(tx.id, expect.anything()))
}
const close = () => {
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
}

describe('Home of ADMIN: a payment on its way', () => {
  it('its window opened again is still busy and sends nothing; the answer closes it', async () => {
    await pay(SALARY[0])
    close()
    await open(SALARY[0])
    expect(submit()).toBeDisabled()
    fireEvent.click(submit())
    expect(send).toHaveBeenCalledTimes(1)
    await act(async () => answer[SALARY[0].id]!())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('another row can be paid meanwhile, and the late answer leaves its window and its focus', async () => {
    await pay(SALARY[0])
    close()
    await open(SALARY[1])
    expect(submit()).toBeEnabled()
    submit().focus()
    await act(async () => answer[SALARY[0].id]!())
    expect(submit()).toHaveFocus()
    fireEvent.click(submit())
    await waitFor(() => expect(send).toHaveBeenLastCalledWith(SALARY[1].id, expect.anything()))
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('nor does it close a window of another kind', async () => {
    await pay(SALARY[0])
    close()
    fireEvent.click(await screen.findByTestId(`confirm-payout-button-${PAYOUT.id}`))
    await screen.findByTestId('confirm-payout-submit')
    await act(async () => answer[SALARY[0].id]!())
    expect(screen.getByTestId('confirm-payout-submit')).toBeInTheDocument()
  })
})
