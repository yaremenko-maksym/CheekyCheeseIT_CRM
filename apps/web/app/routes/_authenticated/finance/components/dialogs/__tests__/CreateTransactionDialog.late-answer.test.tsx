/**
 * The create dialog stays mounted: a form closed while its request is on the way is followed by a
 * new one. The late answer of the first form must not close, empty or blame the second.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'senior-1', role: 'SENIOR', displayName: 'Tester' } }),
}))
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({
        data: url.startsWith('/projects')
          ? [{ id: 'proj-1', name: 'Senior Project', seniorId: 'senior-1', paymentType: 'FOP' }]
          : [],
      }),
    ),
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))
const { createSeniorIncome } = vi.hoisted(() => ({ createSeniorIncome: vi.fn() }))
vi.mock('../../../api', () => ({ financeApi: { createSeniorIncome } }))

import { toast } from 'sonner'
import { CreateTransactionDialog } from '../CreateTransactionDialog'

let answer: { resolve: (data: unknown) => void; reject: (error: Error) => void }

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(toast.error).mockClear()
  vi.mocked(toast.success).mockClear()
  createSeniorIncome.mockReset().mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        answer = { resolve, reject }
      }),
  )
})

const amount = () => screen.getByPlaceholderText('0.00')

/** Sends the first form, closes it and opens the second one, where 77 is typed. */
async function secondFormWhileFirstIsSent() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onClose = vi.fn()
  const ui = (open: boolean) => (
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <CreateTransactionDialog open={open} onClose={onClose} />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const view = render(ui(true))
  fireEvent.click(await screen.findByTestId('create-transaction-project-trigger'))
  fireEvent.click(await screen.findByText('Senior Project'))
  fireEvent.change(amount(), { target: { value: '150' } })
  fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
  fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
    target: { value: 'https://example.com/receipt.png' },
  })
  fireEvent.click(screen.getByTestId('create-transaction-submit'))
  await waitFor(() => expect(createSeniorIncome).toHaveBeenCalledTimes(1))

  fireEvent.click(screen.getByTestId('create-transaction-cancel'))
  expect(onClose).toHaveBeenCalledTimes(1)
  view.rerender(ui(false))
  view.rerender(ui(true))
  fireEvent.change(amount(), { target: { value: '77' } })
  onClose.mockClear()
  return { onClose }
}

describe('CreateTransactionDialog — the late answer of a closed form', () => {
  it('a success leaves the new form open with what was typed', async () => {
    const { onClose } = await secondFormWhileFirstIsSent()
    await act(async () => {
      answer.resolve({})
      await Promise.resolve()
    })

    await waitFor(() => expect(screen.getByTestId('create-transaction-submit')).toBeEnabled())
    expect(onClose).not.toHaveBeenCalled()
    expect(amount()).toHaveValue('77')
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Транзакцію створено', {
      description: 'Дохід сеньйора · 150,00\u00a0USD',
    })
  })

  it('a refusal is a toast, not the error of the new form', async () => {
    const { onClose } = await secondFormWhileFirstIsSent()
    await act(async () => {
      answer.reject(new Error('late refusal'))
      await Promise.resolve()
    })

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
        description: 'Дохід сеньйора · 150,00\u00a0USD',
      }),
    )
    const told = String(vi.mocked(toast.error).mock.calls[0]?.[0])
    await waitFor(() => expect(screen.getByTestId('create-transaction-submit')).toBeEnabled())
    expect(screen.queryByText(told)).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(amount()).toHaveValue('77')
  })
})
