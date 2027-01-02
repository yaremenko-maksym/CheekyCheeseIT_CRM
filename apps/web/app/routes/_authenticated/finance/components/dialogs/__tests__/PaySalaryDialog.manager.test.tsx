/**
 * Manager-role plan PR 7b (item 5): a MANAGER pays a salary of his own snapshot and never asks
 * for the ADMIN directory (`/users`) he cannot read. Manager finance parity (D-WEB): he pays as
 * himself by default or names an active ADMIN from `/finance/cash-parties` as the payer. Every
 * payment is ADMIN_PERSONAL (the company account is gone).
 */
import { act, render, renderHook, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, onTestFinished, vi, beforeEach } from 'vitest'
import { toast } from 'sonner'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { kyivToday } from '@crm/shared'

const MANAGER = { id: 'manager-id', displayName: 'Менеджер', role: 'MANAGER' }
const ADMIN = { id: 'maksym-id', displayName: 'Максим', role: 'ADMIN' }
let currentUser: { id: string; displayName: string; role: string } = MANAGER

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: currentUser }),
}))

const KOSTYA = { id: 'kostya-id', displayName: 'Костя', role: 'ADMIN' }
const getMock = vi.fn().mockResolvedValue({ data: [] })
vi.mock('@/lib/axios', () => ({
  api: {
    get: (...args: unknown[]) => getMock(...(args as [string])),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

const paySalaryMock = vi.fn().mockResolvedValue({})
const defaultParties = () => Promise.resolve([ADMIN, KOSTYA])
// Per-test override of the cash-parties answer (error, pending, a list without the viewer).
let partiesResponse: () => Promise<unknown> = defaultParties
const getCashPartiesMock = vi.fn(() => partiesResponse())
vi.mock('../../../api', () => ({
  financeApi: {
    paySalary: (...args: unknown[]) => paySalaryMock(...args),
    getCashParties: () => getCashPartiesMock(),
  },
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

import type { TransactionDto } from '@crm/shared'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { setSessionCheck } from '@/lib/session-check'
import { resetRowFailures, useRowFailures } from '../../../row-failures'
import { resetRowWrites } from '../../../row-writes'
import { PaySalaryDialog } from '../PaySalaryDialog'
// SO-7 (fix round 5): DTOs produced by the real `mapTxForManager`.
import { MANAGER_DTO as DTO } from '../../__tests__/__fixtures__/manager-mapped-dtos'

// The row he may pay (D-PAY-SCOPE: an HR receiver), named.
const TX = DTO.payableSalary

function dialog(tx: TransactionDto | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={qc}>
      <PaySalaryDialog tx={tx} onClose={() => {}} />
    </QueryClientProvider>
  )
}

function renderDialog(tx: TransactionDto = TX) {
  return render(dialog(tx), { wrapper: I18nTestProvider })
}

beforeEach(async () => {
  await loadCatalog('uk')
  currentUser = MANAGER
  partiesResponse = defaultParties
  getCashPartiesMock.mockClear()
  paySalaryMock.mockClear()
  getMock.mockClear()
})

describe('PaySalaryDialog — MANAGER pays as himself or an active ADMIN (PR 7b + parity)', () => {
  it('offers himself first, then the cash-party ADMINs; no company account', async () => {
    renderDialog()
    expect(await screen.findByTestId('pay-salary-account-admin-manager-id')).toHaveTextContent(
      'Я (Менеджер)',
    )
    expect(screen.getByTestId('pay-salary-account-admin-manager-id')).toHaveTextContent(
      'З вашого особистого рахунку',
    )
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).toHaveTextContent(
      'Максим',
    )
    expect(screen.queryByTestId('pay-salary-account-company')).not.toBeInTheDocument()
    expect(getMock.mock.calls.some(([url]) => String(url).startsWith('/users'))).toBe(false)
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

  // Owner D-PAY-SCOPE: the API names the payee of a salary row he may pay, whatever the receiver's
  // role (here HR); the dialog shows it as the ADMIN sees it.
  it('shows the recipient line on the row he may pay (an HR receiver)', async () => {
    renderDialog()
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    expect(screen.getByText('Отримувач')).toBeInTheDocument()
    expect(screen.getByText('Staff Name')).toBeInTheDocument()
  })

  // QA-MED-2 (fix round 4): the mapper names the payee on exactly the rows the pay path accepts
  // (`isManagerSalaryRow`), a manual row with no project included.
  it('names the payee of his manual salary row with no project', async () => {
    renderDialog(DTO.manualSalary)
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    expect(screen.getByText('Отримувач')).toBeInTheDocument()
    expect(screen.getByText('Manual Junior')).toBeInTheDocument()
  })

  it.each(['archivedProjectSalary', 'ownSalary'] as const)(
    'names no payee on a row the pay path refuses (%s: mapped masked)',
    async (name) => {
      renderDialog(DTO[name])
      await screen.findByTestId('pay-salary-account-admin-manager-id')
      expect(screen.queryByText('Отримувач')).not.toBeInTheDocument()
    },
  )

  // QA-LOW-4 (fix round 5): closing the dialog clears the server error of the row it showed.
  it('opens the next row without the previous row’s server error', async () => {
    paySalaryMock.mockRejectedValueOnce(
      Object.assign(new Error('Server said no'), {
        response: {
          status: 400,
          data: { statusCode: 400, code: 'GENERIC', message: 'Server said no' },
        },
      }),
    )
    const view = renderDialog()
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-error')).toHaveTextContent('Server said no')
    fireEvent.click(screen.getByTestId('pay-salary-cancel'))
    view.rerender(dialog(DTO.manualSalary))
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    expect(screen.queryByTestId('pay-salary-error')).not.toBeInTheDocument()
  })

  it('a salary paid in the meantime: he is told that it is not awaiting payment', async () => {
    const response = {
      status: 400,
      data: { statusCode: 400, code: 'FINANCE_TRANSACTION_NOT_PENDING', message: 'x' },
    }
    // `lib/axios` puts the text of the code into the message of the error.
    const refusal = new Error(getApiErrorMessage({ response }))
    paySalaryMock.mockRejectedValueOnce(Object.assign(refusal, { response }))
    renderDialog()
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-error')).toHaveTextContent(
      'Транзакція не в статусі очікування',
    )
  })

  // QA-LOW-1 (fix round 9): a row that keeps its receipt pays in the default currency, no error.
  it('pays a kept-receipt row in the default currency without a receipt or an error', async () => {
    renderDialog({ ...TX, payKeepsReceipt: true } as TransactionDto)
    await screen.findByTestId('pay-salary-receipt-kept')
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    const [, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload).not.toHaveProperty('receiptDocumentId')
    expect(payload).not.toHaveProperty('receiptExternalUrl')
    expect(screen.queryByTestId('pay-salary-error-receipt')).not.toBeInTheDocument()
    expect(screen.queryByTestId('pay-salary-error')).not.toBeInTheDocument()
  })

  it('never asks for the ADMIN directory', async () => {
    renderDialog()
    await screen.findByTestId('pay-salary-account-admin-manager-id')
    expect(getMock.mock.calls.filter(([url]) => String(url).startsWith('/users'))).toHaveLength(0)
  })

  it('submits ADMIN_PERSONAL with himself as payerAdminId', async () => {
    renderDialog()
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    const [id, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe(TX.id)
    // A USD row paid in USDT is a 1:1 relabel, so the prefilled 500 is sent as is.
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'manager-id',
      currency: 'USDT',
      paidAmount: 500,
      txDate: kyivToday(),
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}`,
      notes: null,
    })
  })

  it('submits ADMIN_PERSONAL with the ADMIN he picked as payerAdminId', async () => {
    renderDialog()
    fireEvent.click(await screen.findByTestId('pay-salary-account-admin-kostya-id'))
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    const [, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'kostya-id',
      currency: 'USDT',
      paidAmount: 500,
      txDate: kyivToday(),
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}`,
      notes: null,
    })
  })

  // Fix round 1 (CR-H-1): an empty pick is never a payer id; it falls back to himself.
  // Unreachable with schema-valid cash parties (uuid ids), pinned here.
  it('an empty-id pick still pays as himself', async () => {
    getCashPartiesMock.mockResolvedValueOnce([{ id: '', displayName: 'Без id' }])
    renderDialog()
    const blank = await screen.findByTestId('pay-salary-account-admin-')
    expect(blank).toHaveTextContent('Без id')
    fireEvent.click(blank)
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    const [, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'manager-id',
      currency: 'USDT',
      paidAmount: 500,
      txDate: kyivToday(),
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}`,
      notes: null,
    })
  })
})

// MQA-2 (fix round 3): a failed cash-party list never passes silently for "only me".
describe('PaySalaryDialog — MANAGER sees a failed payer list and can retry (MQA-2)', () => {
  it('shows the load error, retries, and clears it once the list loads', async () => {
    getCashPartiesMock.mockClear()
    getCashPartiesMock.mockRejectedValueOnce(new Error('network'))
    renderDialog()
    const alert = await screen.findByTestId('pay-salary-payers-error')
    expect(alert).toHaveTextContent('Не вдалося завантажити список платників.')
    // "Я" stays selectable while the list fails.
    expect(screen.getByTestId('pay-salary-account-admin-manager-id')).toBeInTheDocument()
    expect(getCashPartiesMock).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(getCashPartiesMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).toBeInTheDocument()
    expect(screen.queryByTestId('pay-salary-payers-error')).not.toBeInTheDocument()
  })
})

describe('PaySalaryDialog — ADMIN keeps the full payer list (PR 7b control)', () => {
  it('an ADMIN sees every partner and no company account', async () => {
    currentUser = ADMIN
    renderDialog()
    expect(await screen.findByTestId('pay-salary-account-admin-kostya-id')).toHaveTextContent(
      'З особистого рахунку партнера',
    )
    expect(screen.getByTestId('pay-salary-account-admin-maksym-id')).toBeInTheDocument()
    expect(screen.queryByTestId('pay-salary-account-company')).not.toBeInTheDocument()
  })
})

// SPEC-L-3 + QA-L-1 (S1 fix round): there is exactly one ADMIN (owner decision 2026-12-16), so an
// ADMIN viewer's payer defaults to himself, the same way a MANAGER's does. A hand pick still wins.
describe('PaySalaryDialog — ADMIN defaults to himself as payer', () => {
  beforeEach(() => {
    currentUser = ADMIN
  })

  async function fillReceipt() {
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
  }

  it('preselects his own card and no other', async () => {
    renderDialog()
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).toHaveClass(
      'border-primary',
    )
    expect(screen.getByTestId('pay-salary-account-admin-kostya-id')).not.toHaveClass(
      'border-primary',
    )
  })

  it('submits without a click: ADMIN_PERSONAL with himself as payerAdminId', async () => {
    renderDialog()
    await fillReceipt()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('pay-salary-account-error')).not.toBeInTheDocument()
    const [, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: 'maksym-id' })
  })

  it('a hand-picked partner still wins over the default', async () => {
    renderDialog()
    fireEvent.click(await screen.findByTestId('pay-salary-account-admin-kostya-id'))
    expect(screen.getByTestId('pay-salary-account-admin-maksym-id')).not.toHaveClass(
      'border-primary',
    )
    await fillReceipt()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    const [, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: 'kostya-id' })
  })
})

describe('PaySalaryDialog: a day older than the backdating window', () => {
  const daysAgo = (days: number) =>
    new Date(Date.parse(kyivToday()) - days * 86_400_000).toISOString().slice(0, 10)
  const reasonField = () => screen.queryByLabelText('Причина давньої дати')

  async function openOldRow() {
    renderDialog({ ...TX, txDate: `${daysAgo(60)}T00:00:00.000Z` })
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
  }
  const pickDay = (day: string) =>
    fireEvent.change(screen.getByTestId('pay-salary-txdate'), { target: { value: day } })

  it('asks an ADMIN for the reason, pays only with one and sends it', async () => {
    currentUser = ADMIN
    await openOldRow()
    pickDay(daysAgo(40))
    const field = reasonField()!
    expect(field).toHaveAttribute('placeholder', expect.stringContaining('31'))
    expect(field).not.toHaveAttribute('aria-invalid')
    expect(field).not.toHaveFocus()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
    expect(field).toBeInvalid()
    await waitFor(() => expect(field).toHaveFocus())
    expect(field).toHaveAccessibleDescription('Вкажіть, чому дата така давня')
    expect(screen.getByRole('alert')).toHaveTextContent('Вкажіть, чому дата така давня')
    expect(paySalaryMock).not.toHaveBeenCalled()

    fireEvent.change(reasonField()!, { target: { value: ' paid in cash ' } })
    expect(screen.queryByText('Вкажіть, чому дата така давня')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    expect(paySalaryMock.mock.calls[0]![1]).toMatchObject({
      txDate: daysAgo(40),
      backdateReason: 'paid in cash',
    })
  })

  // QA1926-L-4
  it('moves the focus to the empty reason on every submit, not only the first', async () => {
    currentUser = ADMIN
    await openOldRow()
    pickDay(daysAgo(40))
    const submit = screen.getByTestId('pay-salary-submit')
    for (let press = 0; press < 2; press++) {
      submit.focus()
      fireEvent.click(submit)
      await waitFor(() => expect(reasonField()).toHaveFocus())
    }
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  // QA1926-L-3
  it('clears the server refusal of the old day when the day changes', async () => {
    paySalaryMock.mockRejectedValueOnce(refused('Too old'))
    await openOldRow()
    pickDay(daysAgo(40))
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-error')).toHaveTextContent('Too old')
    pickDay(daysAgo(3))
    await waitFor(() => expect(screen.queryByTestId('pay-salary-error')).not.toBeInTheDocument())
  })

  /** An answer of the server; a plain error would be no answer. */
  const refused = (text: string) => Object.assign(new Error(text), { response: { status: 403 } })

  /** Row A is sent; the day changes in the form on the screen; only then A is refused. */
  async function refuseAfterDayChange(over: 'the same row' | 'another row') {
    const toastError = vi.spyOn(toast, 'error').mockReturnValue('')
    onTestFinished(() => toastError.mockRestore())
    resetRowWrites()
    resetRowFailures()
    setSessionCheck({
      knownUserId: () => currentUser.id,
      confirmUserId: () => Promise.resolve(currentUser.id),
    })
    let refuse!: (error: Error) => void
    paySalaryMock.mockReturnValueOnce(new Promise((_resolve, reject) => (refuse = reject)))
    const rowA = { ...TX, txDate: `${daysAgo(60)}T00:00:00.000Z` }
    const rowB = { ...rowA, id: 'row-b', amount: '777' }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const page = (tx: TransactionDto | null) => (
      <QueryClientProvider client={client}>
        <PaySalaryDialog tx={tx} onClose={() => {}} />
      </QueryClientProvider>
    )
    const { rerender } = render(page(rowA), { wrapper: I18nTestProvider })
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    if (over === 'another row') {
      rerender(page(null))
      rerender(page(rowB))
    }
    pickDay(daysAgo(3))
    await act(async () => refuse(refused('Row A refused')))
    return { toastError, rowA }
  }

  it('shows a refusal that comes after the day was changed', async () => {
    const { toastError } = await refuseAfterDayChange('the same row')
    expect(await screen.findByTestId('pay-salary-error')).toHaveTextContent('Row A refused')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('keeps the late refusal of another row with that row when the day of this one changes', async () => {
    const { toastError, rowA } = await refuseAfterDayChange('another row')
    const { result } = renderHook(() => useRowFailures())
    expect(result.current.map(({ rows }) => rows)).toEqual([[rowA]])
    expect(toastError).not.toHaveBeenCalled()
    expect(screen.queryByTestId('pay-salary-error')).not.toBeInTheDocument()
  })

  it('takes spaces alone as no reason', async () => {
    currentUser = ADMIN
    await openOldRow()
    pickDay(daysAgo(40))
    fireEvent.change(reasonField()!, { target: { value: '   ' } })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('asks from the first day outside the window, with no error before a submit without a reason', async () => {
    currentUser = ADMIN
    renderDialog({ ...TX, txDate: `${daysAgo(60)}T00:00:00.000Z` })
    await screen.findByTestId('receipt-input-url-field')
    pickDay(daysAgo(31))
    expect(reasonField()).not.toBeInTheDocument()
    // Refused for the missing receipt only.
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-error-receipt')).toBeInTheDocument()
    pickDay(daysAgo(32))
    expect(reasonField()).toBeValid()
    expect(screen.queryByText('Вкажіть, чому дата така давня')).not.toBeInTheDocument()
  })

  it('does not blame a typed reason when something else is missing', async () => {
    currentUser = ADMIN
    renderDialog({ ...TX, txDate: `${daysAgo(60)}T00:00:00.000Z` })
    await screen.findByTestId('receipt-input-url-field')
    pickDay(daysAgo(40))
    fireEvent.change(reasonField()!, { target: { value: 'paid in cash' } })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-error-receipt')).toBeInTheDocument()
    expect(reasonField()).toBeValid()
    expect(screen.queryByText('Вкажіть, чому дата така давня')).not.toBeInTheDocument()
  })

  it('cancel clears a typed reason', async () => {
    currentUser = ADMIN
    await openOldRow()
    pickDay(daysAgo(40))
    fireEvent.change(reasonField()!, { target: { value: 'paid in cash' } })
    fireEvent.click(screen.getByTestId('pay-salary-cancel'))
    expect(reasonField()).not.toBeInTheDocument()
    pickDay(daysAgo(40))
    expect(reasonField()).toHaveValue('')
  })

  it('drops the reason when the ADMIN goes back to a recent day', async () => {
    currentUser = ADMIN
    await openOldRow()
    pickDay(daysAgo(40))
    fireEvent.change(reasonField()!, { target: { value: 'paid in cash' } })
    pickDay(daysAgo(3))
    expect(reasonField()).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    expect(paySalaryMock.mock.calls[0]![1]).not.toHaveProperty('backdateReason')
  })

  it('forgets the missing reason when the day changes', async () => {
    currentUser = ADMIN
    await openOldRow()
    pickDay(daysAgo(40))
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
    pickDay(daysAgo(3))
    pickDay(daysAgo(40))
    expect(reasonField()).not.toHaveAttribute('aria-invalid')
  })

  it('stops a MANAGER before the own day of a planned salary and names that day', async () => {
    renderDialog({ ...TX, txDate: '2099-04-05T00:00:00.000Z' })
    const date = await screen.findByTestId('pay-salary-txdate')
    await waitFor(() => expect(date).toHaveValue('2099-04-05'))
    const submit = screen.getByTestId('pay-salary-submit')
    expect(submit).toBeDisabled()
    expect(submit).toHaveAccessibleDescription(/^Найраніша доступна дата: .*2099/)
  })

  it('lets a MANAGER submit once that day has come', async () => {
    renderDialog({ ...TX, txDate: `${kyivToday()}T00:00:00.000Z` })
    const submit = await screen.findByTestId('pay-salary-submit')
    expect(submit).toBeEnabled()
    expect(submit).not.toHaveAttribute('aria-describedby')
  })

  it('does not stop an ADMIN: they may pay a planned salary early', async () => {
    currentUser = ADMIN
    renderDialog({ ...TX, txDate: '2099-04-05T00:00:00.000Z' })
    expect(await screen.findByTestId('pay-salary-submit')).toBeEnabled()
  })

  it('does not stop an ADMIN whose clock is behind the day the salary was created on', async () => {
    currentUser = ADMIN
    renderDialog({
      ...TX,
      txDate: '2099-04-05T00:00:00.000Z',
      createdAt: '2099-04-01T09:00:00.000Z',
    })
    expect(await screen.findByTestId('pay-salary-submit')).toBeEnabled()
  })

  it('never asks a MANAGER: the server refuses that day from them in any case', async () => {
    await openOldRow()
    pickDay(daysAgo(40))
    expect(reasonField()).not.toBeInTheDocument()
  })
})

describe('PaySalaryDialog — any other role gets no default payer', () => {
  it('an ACCOUNTANT viewer: nothing preselected, submit asks for a payer and sends nothing', async () => {
    currentUser = { id: 'acc-id', displayName: 'Бухгалтер', role: 'ACCOUNTANT' }
    renderDialog()
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).not.toHaveClass(
      'border-primary',
    )
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(screen.getByTestId('pay-salary-account-error')).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId('pay-salary-account-error')).toHaveTextContent(
      'Виберіть рахунок, з якого оплачено',
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(paySalaryMock).not.toHaveBeenCalled()
  })
})

// S1 fix round 2: the ADMIN default is only the card he can see. A failed, pending or foreign
// list leaves no payer picked, so nothing is sent for a payer the UI never showed.
describe('PaySalaryDialog — ADMIN default follows the payer list he sees', () => {
  beforeEach(() => {
    currentUser = ADMIN
  })

  it('a closed dialog (no row) asks for no payer list', async () => {
    render(dialog(null), { wrapper: I18nTestProvider })
    await new Promise((r) => setTimeout(r, 0))
    expect(getCashPartiesMock).not.toHaveBeenCalled()
  })

  async function submitWithReceipt() {
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
  }

  async function expectBlocked() {
    expect(screen.getByTestId('pay-salary-account-error')).toHaveTextContent(
      'Виберіть рахунок, з якого оплачено',
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(paySalaryMock).not.toHaveBeenCalled()
  }

  it('his own card says it is his own account; a partner card says partner', async () => {
    renderDialog()
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).toHaveTextContent(
      'З вашого особистого рахунку',
    )
    expect(screen.getByTestId('pay-salary-account-admin-kostya-id')).toHaveTextContent(
      'З особистого рахунку партнера',
    )
  })

  it('a failed payer list: load error, no card, submit sends nothing; a retry restores the default', async () => {
    partiesResponse = () => Promise.reject(new Error('network'))
    renderDialog()
    expect(await screen.findByTestId('pay-salary-payers-error')).toHaveTextContent(
      'Не вдалося завантажити список платників.',
    )
    expect(screen.queryByTestId('pay-salary-account-admin-maksym-id')).not.toBeInTheDocument()
    await submitWithReceipt()
    await expectBlocked()

    partiesResponse = defaultParties
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).toHaveClass(
      'border-primary',
    )
    expect(screen.queryByTestId('pay-salary-payers-error')).not.toBeInTheDocument()
  })

  it('a payer list still loading: submit sends nothing', async () => {
    partiesResponse = () => new Promise(() => {})
    renderDialog()
    await submitWithReceipt()
    await expectBlocked()
  })

  it('a payer-required error from a pending list goes once the list loads and his card is picked', async () => {
    let resolveParties: (v: unknown) => void = () => {}
    partiesResponse = () => new Promise((r) => (resolveParties = r))
    renderDialog()
    await submitWithReceipt()
    await expectBlocked()

    resolveParties([ADMIN, KOSTYA])
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).toHaveClass(
      'border-primary',
    )
    expect(screen.queryByTestId('pay-salary-account-error')).not.toBeInTheDocument()
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('a submit with his card picked leaves no payer-required error behind when a refetched list drops him', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <PaySalaryDialog tx={TX} onClose={() => {}} />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).toHaveClass(
      'border-primary',
    )
    // Blocked by the missing receipt, not by the payer: no payer error is due.
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(screen.queryByTestId('pay-salary-account-error')).not.toBeInTheDocument()

    // A background refetch (e.g. on reconnect) returns a list without his ADMIN card.
    partiesResponse = () => Promise.resolve([KOSTYA])
    await qc.invalidateQueries({ queryKey: ['finance-cash-parties'] })
    await waitFor(() =>
      expect(screen.queryByTestId('pay-salary-account-admin-maksym-id')).not.toBeInTheDocument(),
    )
    expect(screen.queryByTestId('pay-salary-account-error')).not.toBeInTheDocument()
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('a payer list without him: nothing preselected, submit sends nothing', async () => {
    partiesResponse = () => Promise.resolve([KOSTYA])
    renderDialog()
    expect(await screen.findByTestId('pay-salary-account-admin-kostya-id')).not.toHaveClass(
      'border-primary',
    )
    await submitWithReceipt()
    await expectBlocked()
  })

  it('after a hand pick, closing and opening another row brings his default back', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const at = (tx: TransactionDto | null) => (
      <QueryClientProvider client={qc}>
        <PaySalaryDialog tx={tx} onClose={() => {}} />
      </QueryClientProvider>
    )
    const view = render(at(TX), { wrapper: I18nTestProvider })
    fireEvent.click(await screen.findByTestId('pay-salary-account-admin-kostya-id'))
    fireEvent.click(screen.getByTestId('pay-salary-cancel'))
    view.rerender(at(null))
    view.rerender(at({ ...TX, id: 'another-salary-row' }))
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).toHaveClass(
      'border-primary',
    )
    await submitWithReceipt()
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    const [id, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe('another-salary-row')
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: 'maksym-id' })
  })
})
