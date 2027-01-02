/**
 * task-salary-pay-flow — PaySalaryDialog tests (AC6).
 *
 * Pins:
 * 1. The account selector shows every ADMIN partner (personal accounts only — no company
 *    account) and none is preselected for a viewer with no default payer (this suite
 *    mocks no viewer; the ADMIN self-default lives in PaySalaryDialog.manager.test.tsx).
 * 2. Submitting without a picked payer sends nothing and shows an inline error.
 * 3. Submitting with a partner calls paySalary with the full body
 *    { fundingSource: 'ADMIN_PERSONAL', payerAdminId: <partner>, currency, … }, in any
 *    currency (no USDT lock).
 * 4. task-receipts-frontend: the receipt is now MANDATORY (replaces the old
 *    optional TX Hash field) — submit is blocked without it; tests fill in an
 *    explorer URL before asserting the mutation payload (while the currency stays USDT
 *    ReceiptInput renders explorer-only — no tab-toggle to interact with, just the url field).
 *
 * Strategy: keep the REAL `@tanstack/react-query` hooks (wrapped in a fresh
 * `QueryClientProvider` per render) so `mutation.mutate()` genuinely invokes
 * the component's own `mutationFn` — globally mocking `useMutation` is unsafe
 * here because `ReceiptInput` also calls `useMutation` internally
 * (`useUploadDocument`), and a single captured-fn stub cannot distinguish the
 * two instances (mirrors `CreateTransactionDialog.usdt-income.test.tsx`).
 * Only the API boundary (`@/lib/axios` + `../../../api`) is mocked.
 */
import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import { resetRowWrites } from '../../../row-writes'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { spyOnScroll } from '@/test/scroll-spy'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { kyivDayOf, kyivToday } from '@crm/shared'

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

const paySalaryMock = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    paySalary: (...args: unknown[]) => paySalaryMock(...args),
    getCashParties: () =>
      Promise.resolve([
        { id: 'maksym-id', displayName: 'Максим' },
        { id: 'kostya-id', displayName: 'Костя' },
      ]),
  },
}))

// The currency Select inside AmountCurrencyInput is Radix (not driveable in jsdom): a minimal
// stand-in whose items are buttons, so a non-USDT pick can be made (pattern of
// RotateSeniorDialog.test.tsx). FundingSourceFields' own Select is hidden here (`hideCurrency`).
vi.mock('@/components/ui/select', () => {
  const Ctx = createContext<(v: string) => void>(() => undefined)
  return {
    Select: ({
      onValueChange,
      children,
    }: {
      onValueChange: (v: string) => void
      children?: ReactNode
    }) => <Ctx.Provider value={onValueChange}>{children}</Ctx.Provider>,
    SelectTrigger: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    SelectValue: () => null,
    SelectContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    SelectItem: function SelectItem({ value, children }: { value: string; children?: ReactNode }) {
      const onValueChange = useContext(Ctx)
      return (
        <button
          type="button"
          data-testid={`currency-option-${value}`}
          onClick={() => onValueChange(value)}
        >
          {children}
        </button>
      )
    },
  }
})

vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: ({
    value,
    onChange,
    minDate,
    maxDate,
    id,
    'aria-describedby': ariaDescribedBy,
    'data-testid': dataTestId,
  }: {
    value: string
    onChange: (value: string) => void
    minDate?: string
    maxDate?: string
    id?: string
    'aria-describedby'?: string
    'data-testid'?: string
  }) => (
    <input
      id={id}
      type="date"
      value={value}
      min={minDate}
      max={maxDate}
      aria-describedby={ariaDescribedBy}
      data-testid={dataTestId}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))

import { PaySalaryDialog } from '../PaySalaryDialog'

const TX = {
  id: 'salary-tx-1',
  type: 'SALARY',
  status: 'PENDING',
  amount: '500',
  currency: 'USD',
  receiverName: 'HR Person',
  salaryMonth: '2026-05',
  txDate: '2026-05-01T00:00:00.000Z',
  createdAt: '2026-05-01T00:00:00.000Z',
} as never

// task-i18n-stage3a (Task 1) blast-radius: `PaySalaryDialog` renders the
// shared `AmountCurrencyInput` (`components/ui/`), which now calls
// `useLocale()`/`useLingui()` — outside this file's own perimeter
// (`_authenticated/finance/**` migrates in a later wave).
beforeEach(async () => {
  resetRowWrites()
  await loadCatalog('uk')
})

type SalaryTx = Parameters<typeof PaySalaryDialog>[0]['tx']

/**
 * This suite mocks no viewer (`user` is null), so there is no default payer and every submitting
 * case picks one explicitly. The ADMIN self-default is pinned in PaySalaryDialog.manager.test.tsx.
 */
async function pickPayer(id = 'kostya-id') {
  fireEvent.click(await screen.findByTestId(`pay-salary-account-admin-${id}`))
}

function renderDialog(tx: SalaryTx = TX) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={qc}>
      <PaySalaryDialog tx={tx} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return {
    ...view,
    rerenderDialog(nextTx: SalaryTx) {
      view.rerender(
        <QueryClientProvider client={qc}>
          <PaySalaryDialog tx={nextTx} onClose={() => {}} />
        </QueryClientProvider>,
      )
    },
  }
}

describe('PaySalaryDialog — account + currency selectors', () => {
  beforeEach(() => {
    paySalaryMock.mockClear()
  })

  it('shows the salary month as a month name, not as the raw key', () => {
    renderDialog()
    expect(screen.getByText('травень 2026 р.')).toBeInTheDocument()
    expect(screen.queryByText('2026-05')).not.toBeInTheDocument()
  })

  it('renders every ADMIN partner as an account option, and no company account', async () => {
    renderDialog()
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).toBeInTheDocument()
    expect(screen.getByTestId('pay-salary-account-admin-kostya-id')).toBeInTheDocument()
    // Non-admins must NOT appear as a payer account.
    expect(screen.queryByTestId('pay-salary-account-admin-hr-id')).not.toBeInTheDocument()
    expect(screen.queryByTestId('pay-salary-account-company')).not.toBeInTheDocument()
    expect(screen.queryByTestId('pay-salary-company-balance-hint')).not.toBeInTheDocument()
  })

  it('a viewer with no default payer: nothing is preselected', async () => {
    renderDialog()
    expect(await screen.findByTestId('pay-salary-account-admin-maksym-id')).not.toHaveClass(
      'border-primary',
    )
    expect(screen.getByTestId('pay-salary-account-admin-kostya-id')).not.toHaveClass(
      'border-primary',
    )
  })

  it('no default and no pick: no API call, and the account error says to pick an account', async () => {
    renderDialog()
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'61'.padEnd(64, '0')}` },
    })
    await screen.findByTestId('pay-salary-account-admin-kostya-id')
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(screen.getByTestId('pay-salary-account-error')).toHaveTextContent(
      'Виберіть рахунок, з якого оплачено',
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('picking a payer clears the account error', async () => {
    renderDialog()
    await screen.findByTestId('pay-salary-account-admin-kostya-id')
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(screen.getByTestId('pay-salary-account-error')).toBeInTheDocument()
    await pickPayer()
    expect(screen.queryByTestId('pay-salary-account-error')).not.toBeInTheDocument()
  })

  it('cancel resets the pick and the account error (the next open starts with no payer)', async () => {
    renderDialog()
    await screen.findByTestId('pay-salary-account-admin-kostya-id')
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(screen.getByTestId('pay-salary-account-error')).toBeInTheDocument()
    await pickPayer('kostya-id')
    expect(screen.getByTestId('pay-salary-account-admin-kostya-id')).toHaveClass('border-primary')
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    fireEvent.click(screen.getByTestId('pay-salary-cancel'))
    expect(screen.getByTestId('pay-salary-account-admin-kostya-id')).not.toHaveClass(
      'border-primary',
    )
    expect(screen.queryByTestId('pay-salary-account-error')).not.toBeInTheDocument()
  })

  it('ADMIN with a picked payer: submit shows no account error and calls the mutation', async () => {
    // Never resolves: onSuccess (which resets every error) must not mask the submit-time state.
    paySalaryMock.mockReturnValueOnce(new Promise(() => {}))
    renderDialog()
    await pickPayer('kostya-id')
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'62'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(screen.queryByTestId('pay-salary-account-error')).not.toBeInTheDocument()
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('pay-salary-account-error')).not.toBeInTheDocument()
  })

  it('two fast presses pay the salary once', async () => {
    paySalaryMock.mockReturnValueOnce(new Promise(() => {}))
    renderDialog()
    await pickPayer('kostya-id')
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'63'.padEnd(64, '0')}` },
    })
    const submit = screen.getByTestId('pay-salary-submit')
    // Both presses come before the render that disables the button.
    act(() => {
      submit.click()
      submit.click()
    })
    // The pending button keeps its focus, so it is busy, not `disabled`.
    await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
    expect(paySalaryMock).toHaveBeenCalledTimes(1)
  })

  it('a salary still being paid cannot be sent again after closing and reopening its row', async () => {
    paySalaryMock.mockReturnValueOnce(new Promise(() => {}))
    const view = renderDialog()
    await pickPayer('kostya-id')
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'63'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByTestId('pay-salary-cancel'))
    view.rerenderDialog(null)
    view.rerenderDialog(TX)
    await pickPayer('kostya-id')
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'63'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByText('Зберігається')).toBeInTheDocument()
    expect(paySalaryMock).toHaveBeenCalledTimes(1)
  })

  it('cancel clears the picked payer: reopening on another row and submitting asks for an account', async () => {
    const view = renderDialog()
    await pickPayer('kostya-id')
    fireEvent.click(screen.getByTestId('pay-salary-cancel'))
    view.rerenderDialog(null)
    view.rerenderDialog({ ...(TX as object), id: 'salary-tx-2' } as never)
    // A valid receipt, so only a missing payer can stop the request.
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'63'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(screen.getByTestId('pay-salary-account-error')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 0))
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('submitting with a partner → paySalary with the full ADMIN_PERSONAL body', async () => {
    renderDialog()
    await pickPayer('kostya-id')
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'def456'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    const [id, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe('salary-tx-1')
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'kostya-id',
      currency: 'USDT',
      paidAmount: 500,
      txDate: kyivToday(),
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'def456'.padEnd(64, '0')}`,
      notes: null,
    })
    // fix-round 2 (CI-5/CR-H-2): `setReceiptError(receiptErr ? ... : null)`
    // is unconditional (fixes a stale-error bug — see that call site's own
    // comment) — a mutant that always takes the truthy branch would show an
    // error here even though the receipt is valid and the mutation
    // succeeded.
    expect(screen.queryByTestId('pay-salary-error-receipt')).not.toBeInTheDocument()
    expect(screen.queryByTestId('pay-salary-account-error')).not.toBeInTheDocument()
  })

  it('a non-USDT currency is selectable and is sent as-is (no USDT lock)', async () => {
    renderDialog()
    await pickPayer('maksym-id')
    const field = screen.getByTestId('pay-salary-amount-field')
    fireEvent.click(within(field).getByTestId('currency-option-UAH'))
    const input = within(field).queryByRole('spinbutton') ?? within(field).getByRole('textbox')
    fireEvent.change(input, { target: { value: '20000' } })
    // Non-USDT → the receipt is no longer explorer-only: use its url tab.
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://drive.google.com/file/salary-uah' },
    })
    fireEvent.change(screen.getByTestId('pay-salary-notes'), { target: { value: 'bank' } })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    expect(paySalaryMock.mock.calls[0]?.[1]).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'maksym-id',
      currency: 'UAH',
      paidAmount: 20000,
      txDate: kyivToday(),
      receiptDocumentId: null,
      receiptExternalUrl: 'https://drive.google.com/file/salary-uah',
      notes: 'bank',
    })
  })

  it.each([
    [
      'a malformed transaction link',
      'https://etherscan.io/tx/0xabc',
      /Вкажіть повне посилання на транзакцію/,
    ],
    ['a bare hash', `0x${'ab'.repeat(32)}`, /Вкажіть повне посилання на транзакцію/],
    ['a link to another site', 'https://example.com/tx/0xabc', /Посилання має вести на etherscan/],
  ])('%s is refused under the field and nothing is sent', async (_case, value, text) => {
    renderDialog()
    await pickPayer()
    const field = screen.getByTestId('receipt-input-url-field')
    fireEvent.change(field, { target: { value } })
    // The press leaves the focus in the field (`keepFieldFocus`), so the click is not lost.
    expect(fireEvent.mouseDown(screen.getByTestId('pay-salary-submit'))).toBe(false)
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(screen.getByTestId('pay-salary-error-receipt')).toHaveTextContent(text)
    expect(field).toHaveAccessibleDescription(text)
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('another currency removes the error of the old receipt rule', async () => {
    renderDialog()
    await pickPayer()
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://drive.google.com/file/1' },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(screen.getByTestId('pay-salary-error-receipt')).toHaveTextContent(/etherscan\.io/)
    fireEvent.click(
      within(screen.getByTestId('pay-salary-amount-field')).getByTestId('currency-option-UAH'),
    )
    expect(screen.queryByTestId('pay-salary-error-receipt')).not.toBeInTheDocument()
  })

  describe('a refused press goes to the first field to correct', () => {
    const error = () => screen.getByTestId('pay-salary-error-receipt')
    const press = () => fireEvent.click(screen.getByTestId('pay-salary-submit'))
    const typeAmount = (value: string) => {
      const field = screen.getByTestId('pay-salary-amount-field')
      const input = within(field).queryByRole('spinbutton') ?? within(field).getByRole('textbox')
      fireEvent.change(input, { target: { value } })
    }

    const target = () => within(screen.getByTestId('pay-salary-amount-field')).getByRole('textbox')

    it('the receipt, on every press, when nothing else blocks the payment', async () => {
      const scrolled = spyOnScroll()
      renderDialog()
      await pickPayer()
      await scrolled()
      for (const _press of [1, 2]) {
        press()
        const link = screen.getByTestId('receipt-input-url-field')
        expect(await scrolled()).toEqual([[link, { block: 'center' }]])
        expect(link).toHaveFocus()
      }
    })

    it('the payer, which stands above the receipt', async () => {
      const scrolled = spyOnScroll()
      renderDialog()
      await screen.findByTestId('pay-salary-account-admin-kostya-id')
      await scrolled()
      press()
      expect(error()).toBeInTheDocument()
      const [payer] = screen.getAllByTestId(/^pay-salary-account-admin-/)
      expect(await scrolled()).toEqual([[payer, { block: 'center' }]])
      expect(payer).toHaveFocus()
    })

    it.each([
      ['an empty', ''],
      ['an invalid', '0'],
    ])('the amount, which stands above the receipt: %s one', async (_label, amount) => {
      const scrolled = spyOnScroll()
      renderDialog()
      await pickPayer()
      typeAmount(amount)
      await scrolled()
      press()
      expect(error()).toBeInTheDocument()
      expect(await scrolled()).toEqual([[target(), { block: 'center' }]])
      expect(target()).toHaveFocus()
      expect(paySalaryMock).not.toHaveBeenCalled()
    })
  })

  it('blocks submit and shows an inline error when the receipt is missing', async () => {
    renderDialog()
    await pickPayer()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(paySalaryMock).not.toHaveBeenCalled()
    // fix-round 2 (CI-5/CR-H-2): only asserting the testid's PRESENCE leaves
    // `translateZodMessage(receiptErr) ?? receiptErr` unobserved — a mutant
    // flipping `??` to `&&` renders the raw `zod.RECEIPT_REQUIRED` key
    // instead of translated text, and this assertion alone would not notice.
    // Pin the actual translated uk text the admin sees.
    expect(screen.getByTestId('pay-salary-error-receipt')).toHaveTextContent(
      'Чек обов’язковий: додайте файл або посилання',
    )
    // The error also reaches the input itself (`error={receiptError ?? undefined}`): red border.
    expect(screen.getByTestId('receipt-input-url-field')).toHaveClass('border-destructive')
  })

  it('renders the tx createdAt date with a four-digit year ("01.05.2026")', async () => {
    renderDialog()
    await screen.findByTestId('pay-salary-account-admin-kostya-id')
    // day.month.4-digit-year — exact string so
    // a mutation to the style key (silently switching formats) fails.
    expect(screen.getByText('01.05.2026')).toBeInTheDocument()
  })

  it('shows a payout-date picker', async () => {
    renderDialog()
    await screen.findByTestId('pay-salary-account-admin-kostya-id')
    const date = screen.getByTestId('pay-salary-txdate')
    expect(date).toBeInTheDocument()
    expect(date).toHaveAttribute('min', '2026-05-01')
    expect(date).toHaveAttribute('aria-describedby', 'pay-salary-date-helper')
    expect(screen.getByText(/Найраніша доступна дата/).textContent).toBe(
      'Найраніша доступна дата: 01.05.2026.',
    )
  })

  // Backlog 338, QA-LOW-1: for a legacy NULL-`txDate` row the date CELL, the
  // hint, the picker `min` and the server floor are ONE day — the KYIV day of
  // `createdAt` (`transactionBusinessDay`). The server rejects anything earlier
  // with FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION, so a client day that disagrees
  // either hides a valid date or offers a refused one (QA-MED-1 of #1146).
  // Runs under the default, Kyiv and Los Angeles projects; every literal below
  // holds in all three.
  describe('NULL txDate: cell, hint, picker min and default are the Kyiv day of createdAt', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-10-22T12:00:00.000Z'))
    })
    afterEach(() => vi.useRealTimers())

    const renderNull = (createdAt: string) =>
      renderDialog({
        ...(TX as object),
        id: `null-${createdAt}`,
        txDate: null,
        createdAt,
      } as SalaryTx)

    it('created 2026-10-20 05:00Z: every surface names 20 Oct; the default is Kyiv today', async () => {
      renderNull('2026-10-20T05:00:00.000Z')
      await screen.findByTestId('pay-salary-account-admin-kostya-id')
      const picker = screen.getByTestId('pay-salary-txdate')
      expect(screen.getByText('20.10.2026')).toBeInTheDocument()
      expect(picker).toHaveAttribute('min', '2026-10-20')
      expect(screen.getByText(/Найраніша доступна дата/).textContent).toBe(
        'Найраніша доступна дата: 20.10.2026.',
      )
      // item (d): max(Kyiv today, floor) as an exact literal.
      expect(picker).toHaveValue('2026-10-22')
      expect(picker).toHaveAttribute('max', '2026-10-22')
    })

    it('created 21:30Z (already the next day in Kyiv): every surface names 21 Oct', async () => {
      renderNull('2026-10-20T21:30:00.000Z')
      await screen.findByTestId('pay-salary-account-admin-kostya-id')
      expect(screen.getByText('21.10.2026')).toBeInTheDocument()
      expect(screen.getByTestId('pay-salary-txdate')).toHaveAttribute('min', '2026-10-21')
      expect(screen.getByText(/Найраніша доступна дата/).textContent).toBe(
        'Найраніша доступна дата: 21.10.2026.',
      )
    })

    // item (b): the default is max(Kyiv today, Kyiv source day). With Kyiv
    // today = 20 Oct and the row created on Kyiv 21 Oct (UTC 20 Oct), a UTC
    // source key would give 20 Oct — a date the server refuses.
    it('item (b): the default is the Kyiv source day when it is ahead of Kyiv today', async () => {
      vi.setSystemTime(new Date('2026-10-20T20:30:00.000Z')) // Kyiv 23:30 on 20 Oct
      renderNull('2026-10-20T21:30:00.000Z') // Kyiv 00:30 on 21 Oct
      await screen.findByTestId('pay-salary-account-admin-kostya-id')
      expect(screen.getByTestId('pay-salary-txdate')).toHaveValue('2026-10-21')
      expect(screen.getByTestId('pay-salary-txdate')).toHaveAttribute('max', '2026-10-21')
    })

    it('paying with the picker minimum submits exactly that day', async () => {
      renderNull('2026-10-20T21:30:00.000Z')
      const picker = await screen.findByTestId('pay-salary-txdate')
      await pickPayer()
      fireEvent.change(picker, { target: { value: picker.getAttribute('min') } })
      fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
        target: { value: `https://etherscan.io/tx/0x${'64'.padEnd(64, '0')}` },
      })
      fireEvent.click(screen.getByTestId('pay-salary-submit'))
      await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
      expect(paySalaryMock.mock.calls[0]?.[1]).toEqual({
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: 'kostya-id',
        currency: 'USDT',
        paidAmount: 500,
        txDate: '2026-10-21',
        receiptDocumentId: null,
        receiptExternalUrl: `https://etherscan.io/tx/0x${'64'.padEnd(64, '0')}`,
        notes: null,
      })
    })

    // item (e): an unparseable createdAt no longer throws a RangeError.
    it('item (e): an unparseable createdAt renders a fallback instead of crashing', async () => {
      renderNull('not-a-date')
      await screen.findByTestId('pay-salary-account-admin-kostya-id')
      expect(screen.getByTestId('pay-salary-txdate')).not.toHaveAttribute('min')
      expect(screen.queryByText(/Найраніша доступна дата/)).toBeNull()
      expect(screen.getByTestId('pay-salary-txdate')).toHaveValue('2026-10-22')
      expect(screen.getByTestId('pay-salary-txdate')).toHaveAttribute('max', '2026-10-22')
    })
  })

  // Owner decision 2026-12-27: paid early, a planned salary gets the real payment day.
  it('offers an ADMIN today for a salary planned for later, back to the day it was created', async () => {
    const createdAt = new Date(Date.now() - 3 * 86_400_000).toISOString()
    renderDialog({
      ...(TX as object),
      id: 'future-salary',
      txDate: '2099-04-05T00:00:00.000Z',
      createdAt,
    } as typeof TX)
    const date = await screen.findByTestId('pay-salary-txdate')
    await waitFor(() => expect(date).toHaveValue(kyivToday()))
    expect(date).toHaveAttribute('min', kyivDayOf(new Date(createdAt)))
    expect(date).toHaveAttribute('max', kyivToday())
  })

  it('recomputes the payment date when the salary transaction changes without remounting', async () => {
    const first = {
      ...(TX as object),
      id: 'salary-first',
      txDate: '2099-04-05T00:00:00.000Z',
    } as typeof TX
    const second = {
      ...(TX as object),
      id: 'salary-second',
      txDate: '2099-05-06T00:00:00.000Z',
    } as typeof TX
    const view = renderDialog(first)
    const date = await screen.findByTestId('pay-salary-txdate')
    fireEvent.change(date, { target: { value: '2026-05-02' } })
    expect(date).toHaveValue('2026-05-02')
    view.rerenderDialog(second)
    await waitFor(() => expect(screen.getByTestId('pay-salary-txdate')).toHaveValue(kyivToday()))
  })

  it('renders nothing when no salary transaction is selected', () => {
    const { container } = renderDialog(null)
    expect(container).toBeEmptyDOMElement()
  })

  it('submits the operator-selected salary payment date', async () => {
    renderDialog()
    await pickPayer()
    fireEvent.change(await screen.findByTestId('pay-salary-txdate'), {
      target: { value: '2026-06-15' },
    })
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'65'.padEnd(64, '0')}` },
    })
    fireEvent.change(screen.getByTestId('pay-salary-backdate-reason'), {
      target: { value: 'paid in June' },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    expect(paySalaryMock.mock.calls[0]?.[1]).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'kostya-id',
      currency: 'USDT',
      paidAmount: 500,
      txDate: '2026-06-15',
      backdateReason: 'paid in June',
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'65'.padEnd(64, '0')}`,
      notes: null,
    })
  })
})

// Fix round 7 (owner decision 2026-12-08, SO-1): a MANAGER's row that carries a receipt he did not
// bind (`payKeepsReceipt` from the server) is paid without one: the existing receipt stays.
describe('PaySalaryDialog — a row whose pay keeps its receipt (fix round 7)', () => {
  const KEEPS = { ...(TX as object), payKeepsReceipt: true } as never

  beforeEach(() => {
    paySalaryMock.mockClear()
    paySalaryMock.mockResolvedValue({})
  })

  it('shows the kept-receipt note instead of the receipt input', async () => {
    renderDialog(KEEPS)
    expect(await screen.findByTestId('pay-salary-receipt-kept')).toHaveTextContent(
      'Чек уже додано, він залишиться без змін. Новий додавати не потрібно.',
    )
    expect(screen.queryByTestId('receipt-input-url-field')).not.toBeInTheDocument()
  })

  it('submits with no receipt and no client-side receipt error', async () => {
    renderDialog(KEEPS)
    await pickPayer()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    const [, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'kostya-id',
      currency: 'USDT',
      paidAmount: 500,
      txDate: kyivToday(),
      notes: null,
    })
    expect(screen.queryByTestId('pay-salary-error-receipt')).not.toBeInTheDocument()
  })

  it('keeps the receipt input on a row without the flag', async () => {
    renderDialog({ ...(TX as object), payKeepsReceipt: false } as never)
    expect(await screen.findByTestId('receipt-input-url-field')).toBeInTheDocument()
    expect(screen.queryByTestId('pay-salary-receipt-kept')).not.toBeInTheDocument()
  })
})

// QA-LOW-8 (fix round 7): the server error sits outside the scrolling body, beside the submit
// button, so it is in view at 1440x900 however long the form is.
describe('PaySalaryDialog — server error placement (QA-LOW-8)', () => {
  it('renders the server error outside the scrolling body, announced as an alert', async () => {
    paySalaryMock.mockRejectedValueOnce(
      Object.assign(new Error('Server says no'), {
        response: {
          status: 400,
          data: { statusCode: 400, code: 'GENERIC', message: 'Server says no' },
        },
      }),
    )
    renderDialog({ ...(TX as object), payKeepsReceipt: true } as never)
    await pickPayer()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    const error = await screen.findByTestId('pay-salary-error')
    expect(error).toHaveTextContent('Server says no')
    expect(error).toHaveAttribute('role', 'alert')
    // eslint-disable-next-line testing-library/no-node-access -- the scroll body has no role; its class is what scrolls
    expect(error.closest('.overflow-y-auto')).toBeNull()
  })
})

describe('PaySalaryDialog — notes and outcomes (mutation round 4)', () => {
  function renderWith(onClose = vi.fn()) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <PaySalaryDialog tx={TX} onClose={onClose} />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    return onClose
  }
  async function submit() {
    await pickPayer()
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'ab'.repeat(32)}` },
    })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
  }
  beforeEach(() => {
    paySalaryMock.mockReset()
  })

  it('no notes go as null', async () => {
    paySalaryMock.mockResolvedValue({})
    renderWith()
    await submit()
    await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
    expect((paySalaryMock.mock.calls[0] as [string, Record<string, unknown>])[1].notes).toBeNull()
  })

  it('an unknown outcome closes the dialog', async () => {
    paySalaryMock.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 504 } }))
    const onClose = renderWith()
    await submit()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('a definite failure shows its message and keeps the dialog', async () => {
    paySalaryMock.mockRejectedValue(
      Object.assign(new Error('Сервер відмовив'), {
        response: {
          status: 400,
          data: { statusCode: 400, code: 'GENERIC', message: 'Сервер відмовив' },
        },
      }),
    )
    const onClose = renderWith()
    await submit()
    expect(await screen.findByText('Сервер відмовив')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('the notes have a name', async () => {
    renderDialog()
    expect(await screen.findByRole('textbox', { name: 'Примітки' })).toBe(
      screen.getByTestId('pay-salary-notes'),
    )
  })
})
