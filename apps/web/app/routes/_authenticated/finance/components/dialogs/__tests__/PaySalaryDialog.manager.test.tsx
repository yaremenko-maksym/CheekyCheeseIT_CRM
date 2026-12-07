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

// The masked row a MANAGER reads: no parties (D-PAYEE unmasks the payee name, see below).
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

function renderDialog(tx = TX) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <PaySalaryDialog tx={tx} onClose={() => {}} />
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

  // Owner D-RECEIPT: he may upload a receipt file for the salary row he pays, so paid in USD he
  // gets the file / link toggle as an ADMIN does (USDT is explorer-link only for all).
  it('offers the receipt file / link toggle on the row he pays (paid in USD)', async () => {
    renderDialog()
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    const currencyPicker = screen
      .getAllByRole('combobox')
      .find((el) => el.textContent?.includes('USDT'))
    fireEvent.click(currencyPicker!)
    fireEvent.click(await screen.findByRole('option', { name: 'USD' }))
    await waitFor(() => expect(currencyPicker).toHaveTextContent('USD'))
    expect(currencyPicker).not.toHaveTextContent('USDT')
    expect(screen.getByTestId('receipt-input-mode-file')).toBeInTheDocument()
    expect(screen.getByTestId('receipt-input-mode-url')).toBeInTheDocument()
  })

  // Owner D-PAYEE: the API unmasks the JUNIOR payee of a salary row he may pay; the dialog shows
  // it as the ADMIN sees it, and shows no line while the name is masked.
  it('shows the recipient line when the payee name reaches him, and none while masked', async () => {
    const { unmount } = renderDialog({ ...(TX as object), receiverName: 'Junior Name' } as never)
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    expect(screen.getByText('Отримувач')).toBeInTheDocument()
    expect(screen.getByText('Junior Name')).toBeInTheDocument()
    unmount()
    renderDialog()
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    expect(screen.queryByText('Отримувач')).not.toBeInTheDocument()
  })

  // QA-MED-2 (fix round 4): the mapper names the payee on exactly the rows the pay path accepts
  // (`isManagerSalaryRow`), a manual row with no project included; an archived-project row it
  // refuses arrives masked. These are the shapes `transaction-mapper.util.spec.ts` asserts.
  it('names the payee of his manual salary row with no project', async () => {
    renderDialog({
      ...(TX as object),
      projectId: null,
      projectName: null,
      receiverName: 'Manual Junior',
    } as never)
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    expect(screen.getByText('Отримувач')).toBeInTheDocument()
    expect(screen.getByText('Manual Junior')).toBeInTheDocument()
  })

  it('names no payee on a row the pay path refuses (archived project: mapped masked)', async () => {
    renderDialog({ ...(TX as object), projectId: 'p-archived', receiverName: null } as never)
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    expect(screen.queryByText('Отримувач')).not.toBeInTheDocument()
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
