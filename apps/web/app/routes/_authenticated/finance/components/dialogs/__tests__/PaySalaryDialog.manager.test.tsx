/**
 * Manager-role plan PR 7b (item 5): a MANAGER pays a salary of his own snapshot from his own
 * pocket only. The API refuses the company account and any other payer for him, so the dialog
 * offers exactly one payer — himself — and never asks for the ADMIN directory or the company
 * balance he cannot read.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const MANAGER = { id: 'manager-id', displayName: 'Менеджер', role: 'MANAGER' }
const ADMIN = { id: 'maksym-id', displayName: 'Максим', role: 'ADMIN' }
let currentUser: typeof MANAGER = MANAGER

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: currentUser }),
}))

const getMock = vi.fn().mockImplementation((url: string) => {
  if (url.startsWith('/users')) {
    return Promise.resolve({
      data: [ADMIN, { id: 'kostya-id', displayName: 'Костя', role: 'ADMIN' }],
    })
  }
  return Promise.resolve({ data: [] })
})
vi.mock('@/lib/axios', () => ({
  api: {
    get: (...args: unknown[]) => getMock(...(args as [string])),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

const paySalaryMock = vi.fn().mockResolvedValue({})
const getAccountMock = vi.fn().mockResolvedValue({ balance: 5000 })
vi.mock('../../../api', () => ({
  financeApi: { paySalary: (...args: unknown[]) => paySalaryMock(...args) },
  companyAccountApi: { getAccount: () => getAccountMock() },
}))

vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: ({
    value,
    onChange,
    'data-testid': dataTestId,
  }: {
    value: string
    onChange: (value: string) => void
    'data-testid'?: string
  }) => (
    <input
      type="date"
      value={value}
      data-testid={dataTestId}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))

import { PaySalaryDialog } from '../PaySalaryDialog'

// The masked row a MANAGER reads: no receiver name, no parties.
const TX = {
  id: 'salary-tx-1',
  type: 'SALARY',
  status: 'PENDING',
  amount: '500',
  currency: 'USD',
  receiverName: null,
  salaryMonth: '2026-12',
  txDate: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
} as never

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <PaySalaryDialog tx={TX} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
  currentUser = MANAGER
  paySalaryMock.mockClear()
  getAccountMock.mockClear()
  getMock.mockClear()
})

describe('PaySalaryDialog — MANAGER pays from his own pocket (PR 7b)', () => {
  it('offers only himself as the payer: no company account, no ADMIN partners', async () => {
    renderDialog()
    expect(await screen.findByTestId('pay-salary-account-admin-manager-id')).toHaveTextContent(
      'Менеджер',
    )
    expect(screen.getByTestId('pay-salary-account-admin-manager-id')).toHaveTextContent(
      'З вашого особистого рахунку',
    )
    expect(screen.queryByTestId('pay-salary-account-company')).not.toBeInTheDocument()
    expect(screen.queryByTestId('pay-salary-account-admin-maksym-id')).not.toBeInTheDocument()
    expect(screen.queryByTestId('pay-salary-company-balance-hint')).not.toBeInTheDocument()
  })

  // SO-4: RECEIPT upload is ADMIN / SENIOR only on the API, so he gets the link field only.
  // Paid in USD, where an ADMIN gets the file / link toggle (USDT is explorer-link only for all).
  it('offers a receipt link only, never a file upload (paid in USD)', async () => {
    renderDialog()
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    const currencyPicker = screen
      .getAllByRole('combobox')
      .find((el) => el.textContent?.includes('USDT'))
    fireEvent.click(currencyPicker!)
    fireEvent.click(await screen.findByRole('option', { name: 'USD' }))
    await waitFor(() => expect(currencyPicker).toHaveTextContent('USD'))
    expect(currencyPicker).not.toHaveTextContent('USDT')
    expect(screen.getByTestId('receipt-input-url-field')).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument()
  })

  it('never asks for the ADMIN directory or the company balance', async () => {
    renderDialog()
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    expect(getMock.mock.calls.filter(([url]) => String(url).startsWith('/users'))).toHaveLength(0)
    expect(getAccountMock).not.toHaveBeenCalled()
  })

  it('submits ADMIN_PERSONAL with himself as payerAdminId', async () => {
    renderDialog()
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: 'https://etherscan.io/tx/0xabc123' },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    const [id, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe('salary-tx-1')
    expect(payload.fundingSource).toBe('ADMIN_PERSONAL')
    expect(payload.payerAdminId).toBe('manager-id')
  })
})

describe('PaySalaryDialog — ADMIN keeps the full payer list (PR 7b control)', () => {
  it('an ADMIN still sees the company account and every partner', async () => {
    currentUser = ADMIN
    renderDialog()
    expect(screen.getByTestId('pay-salary-account-company')).toBeInTheDocument()
    expect(await screen.findByTestId('pay-salary-account-admin-kostya-id')).toHaveTextContent(
      'З особистого рахунку партнера',
    )
  })
})
