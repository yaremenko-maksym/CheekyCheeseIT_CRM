/**
 * ConfirmPayoutDialog.test.tsx — unit tests for the two-method (CRYPTO / CASH)
 * payout confirmation dialog.
 *
 * Covers:
 *   - default CRYPTO: recipient selector + txHash row visible
 *   - CRYPTO/CASH route to `financeApi.confirmPayout` with the full body pinned
 *   - no company-account method for any role (the company account is removed)
 *   - dialog renders null when tx is null
 *
 * `@tanstack/react-query` is mocked to capture the mutationFn and run it
 * synchronously so we can assert which api method fires. `manualConfirmPayout`
 * stays mocked only to prove the dialog never calls it.
 */
import { afterEach, describe, expect, it, vi, beforeEach, beforeAll } from 'vitest'
import {
  render as rtlRender,
  screen,
  fireEvent,
  act,
  waitFor,
  type RenderResult,
} from '@testing-library/react'
import type { ReactElement, ReactNode } from 'react'
import { AxiosError } from 'axios'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { kyivToday } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

// `ConfirmPayoutDialog` calls `useLingui()` now — wrap every render (same
// pattern as `PayoutDetailDialog.test.tsx`).
// Manager finance parity: the recipient list is a real `useQuery` on `/finance/cash-parties`.
function render(ui: ReactElement): RenderResult {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
  return rtlRender(ui, { wrapper })
}

const ADMIN_USER = { id: 'admin-a', displayName: 'Адмін А', role: 'ADMIN' }
const MANAGER_USER = { id: 'manager-id', displayName: 'Менеджер', role: 'MANAGER' }
let currentUser: { id: string; displayName: string; role: string } = ADMIN_USER
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: currentUser }) }))

const CASH_PARTIES = [
  { id: 'admin-a', displayName: 'Адмін А' },
  { id: 'admin-b', displayName: 'Адмін Б' },
]
const getCashPartiesMock = vi.fn(() => Promise.resolve(CASH_PARTIES))

// ─── mocks ───────────────────────────────────────────────────────────────────

const invalidateQueriesMock = vi.fn()
let capturedOnSuccess: (() => void) | undefined
let capturedOnSettled: (() => void) | undefined
let mutationError: unknown = null
const resetMock = vi.fn()

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQueryClient: () => ({ invalidateQueries: invalidateQueriesMock }),
    useMutation: ({
      mutationFn,
      onSuccess,
      onSettled,
    }: {
      mutationFn: (sent: unknown) => Promise<unknown>
      onSuccess?: (data: unknown, sent: unknown) => void
      onSettled?: (data: unknown, err: unknown, sent: unknown) => void
    }) => {
      const current = { isCurrent: () => true, tx: makeTx() }
      capturedOnSuccess = () => onSuccess?.(undefined, current)
      capturedOnSettled = () => onSettled?.(undefined, null, current)
      return {
        // mutate() runs the real mutationFn so the test can assert the api call.
        mutate: (sent: unknown) => {
          void mutationFn(sent)
        },
        isPending: false,
        error: mutationError,
        isError: mutationError !== null,
        reset: resetMock,
      }
    },
  }
})

const confirmPayoutMock = vi.fn().mockResolvedValue({ payout: {}, confirmed: null })
const manualConfirmPayoutMock = vi.fn().mockResolvedValue({ id: 'pr-1' })

vi.mock('@/routes/_authenticated/finance/api', () => ({
  financeApi: {
    confirmPayout: (...args: unknown[]) => confirmPayoutMock(...args),
    manualConfirmPayout: (...args: unknown[]) => manualConfirmPayoutMock(...args),
    getCashParties: () => getCashPartiesMock(),
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: ({
    value,
    onChange,
    minDate,
    id,
    'data-testid': dataTestId,
  }: {
    value: string
    onChange: (value: string) => void
    minDate?: string
    id?: string
    'data-testid'?: string
  }) => (
    <input
      id={id}
      type="date"
      value={value}
      min={minDate}
      data-testid={dataTestId}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))

import { toast } from 'sonner'
import { clearSnackbars } from '@/lib/undo-toast'
import { toldNow } from '@/test/told'
import { OfflineWriteError, UnknownOutcomeError } from '@/routes/_authenticated/finance/row-writes'
import { ConfirmPayoutDialog } from '../ConfirmPayoutDialog'

// ─── helpers ─────────────────────────────────────────────────────────────────

function makeTx(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: 'tx-1',
    type: 'PAYOUT',
    status: 'PENDING_PAYMENT',
    amount: '1000',
    currency: 'USDT',
    senderId: 'user-senior',
    senderName: 'Senior One',
    senderLabel: null,
    receiverId: null,
    receiverLabel: 'CheekyCheeseIT',
    receiverName: null,
    projectId: 'proj-1',
    projectName: 'Project X',
    payoutRequestId: 'pr-1',
    payoutRequest: null,
    seniorSharePercent: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: null,
    salaryMonth: null,
    txDate: null,
    recipientId: null,
    createdBy: 'user-admin',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  } as unknown as TransactionDto
}

const HASH = `0x${'aB12'.repeat(16)}`

async function pickRecipient(id: string) {
  const select = screen.getByTestId('confirm-payout-admin-select')
  await waitFor(() => expect(select).not.toBeDisabled())
  fireEvent.click(select)
  fireEvent.click(await screen.findByTestId(`confirm-payout-admin-option-${id}`))
}

async function runMutation() {
  // mutationFn is async; flush it so the api mock is observed before asserting.
  await act(async () => {
    fireEvent.click(screen.getByTestId('confirm-payout-submit'))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  capturedOnSuccess = undefined
  currentUser = ADMIN_USER
})

// ─── tests ─────────────────────────────────────────────────────────────────

describe('ConfirmPayoutDialog', () => {
  it('renders null when tx is null', () => {
    const { container } = render(<ConfirmPayoutDialog tx={null} onClose={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows two method options and the recipient selector by default (CRYPTO)', () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    expect(screen.getByTestId('confirm-payout-txdate')).toBeInTheDocument()
    expect(screen.getByTestId('confirm-payout-method-crypto')).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByTestId('confirm-payout-method-cash')).toHaveAttribute(
      'aria-checked',
      'false',
    )
    expect(screen.getAllByRole('radio')).toHaveLength(2)
    for (const option of screen.getAllByRole('radio'))
      expect(option).toHaveClass('pointer-coarse:min-h-11')
    expect(screen.queryByTestId('confirm-payout-method-company_account')).not.toBeInTheDocument()
    // CRYPTO default → recipient selector + txHash visible; txHash is required.
    expect(screen.getByTestId('confirm-payout-admin-select')).toBeInTheDocument()
    expect(screen.getByTestId('confirm-payout-tx-hash')).toBeInTheDocument()
    expect(screen.queryByText('(необов’язково)')).not.toBeInTheDocument()
    // Placeholder text on the (empty) recipient select.
    expect(screen.getByText('Виберіть отримувача')).toBeInTheDocument()
  })

  it('uses txDate as the minimum, clamps a future payout date, and submits a custom date', async () => {
    render(
      <ConfirmPayoutDialog
        tx={makeTx({
          txDate: '2099-01-10T00:00:00.000Z',
          createdAt: '2098-12-01T00:00:00.000Z',
        })}
        onClose={vi.fn()}
      />,
    )
    const date = screen.getByTestId('confirm-payout-txdate')
    await waitFor(() => expect(date).toHaveValue('2099-01-10'))
    expect(date).toHaveAttribute('min', '2099-01-10')
    expect(screen.getByText(/Не раніше дати транзакції/)).toHaveTextContent('10.01.2099')

    fireEvent.change(date, { target: { value: '2099-01-11' } })
    await pickRecipient('admin-b')
    fireEvent.change(screen.getByTestId('confirm-payout-tx-hash'), { target: { value: HASH } })
    await runMutation()
    expect(confirmPayoutMock).toHaveBeenCalledWith(
      'tx-1',
      expect.objectContaining({ txDate: '2099-01-11' }),
    )
  })

  it('falls back to createdAt for the minimum when txDate is absent', async () => {
    render(
      <ConfirmPayoutDialog
        tx={makeTx({ txDate: null, createdAt: '2099-02-03T12:34:56.000Z' })}
        onClose={vi.fn()}
      />,
    )
    const date = screen.getByTestId('confirm-payout-txdate')
    await waitFor(() => expect(date).toHaveValue('2099-02-03'))
    expect(date).toHaveAttribute('min', '2099-02-03')
  })

  // Backlog 338: the createdAt fallback is the KYIV day (22:30Z in winter is
  // 00:30 the next day in Kyiv), the floor PayoutConfirmationService enforces.
  it('NULL txDate: the minimum and default are the Kyiv day of createdAt', async () => {
    render(
      <ConfirmPayoutDialog
        tx={makeTx({ txDate: null, createdAt: '2099-02-03T22:30:00.000Z' })}
        onClose={vi.fn()}
      />,
    )
    const date = screen.getByTestId('confirm-payout-txdate')
    await waitFor(() => expect(date).toHaveValue('2099-02-04'))
    expect(date).toHaveAttribute('min', '2099-02-04')
  })

  it('recomputes the minimum when the selected transaction changes', async () => {
    const { rerender } = render(
      <ConfirmPayoutDialog
        tx={makeTx({ id: 'old', txDate: '2020-01-01T00:00:00.000Z' })}
        onClose={vi.fn()}
      />,
    )
    const initialDate = screen.getByTestId('confirm-payout-txdate')
    expect(initialDate).toHaveAttribute('min', '2020-01-01')
    await waitFor(() => expect(initialDate).toHaveValue(kyivToday()))

    rerender(
      <ConfirmPayoutDialog
        tx={makeTx({ id: 'future', txDate: '2099-03-04T00:00:00.000Z' })}
        onClose={vi.fn()}
      />,
    )
    await waitFor(() =>
      expect(screen.getByTestId('confirm-payout-txdate')).toHaveValue('2099-03-04'),
    )
    expect(screen.getByTestId('confirm-payout-txdate')).toHaveAttribute('min', '2099-03-04')
  })

  it('CRYPTO method sends the full confirmPayout body (not manualConfirmPayout)', async () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    await pickRecipient('admin-b')
    fireEvent.change(screen.getByTestId('confirm-payout-tx-hash'), {
      target: { value: `  ${HASH}  ` },
    })
    expect(screen.getByTestId('confirm-payout-submit')).not.toBeDisabled()
    await runMutation()
    expect(manualConfirmPayoutMock).not.toHaveBeenCalled()
    expect(confirmPayoutMock).toHaveBeenCalledTimes(1)
    expect(confirmPayoutMock.mock.calls[0]).toEqual([
      'tx-1',
      {
        recipientAdminId: 'admin-b',
        method: 'CRYPTO',
        txHash: HASH,
        txDate: kyivToday(),
      },
    ])
  })

  // Task criterion 15: the link used to glue the raw field onto the explorer address.
  it.each([
    ['a bare hash', HASH],
    ['a hash with spaces around it', `  ${HASH} `],
    ['a pasted explorer link', `https://etherscan.io/tx/${HASH}`],
  ])('Etherscan link: %s opens that transaction', (_label, value) => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    fireEvent.change(screen.getByTestId('confirm-payout-tx-hash'), { target: { value } })
    expect(screen.getByRole('link', { name: 'Відкрити в Etherscan' })).toHaveAttribute(
      'href',
      `https://etherscan.io/tx/${HASH.toLowerCase()}`,
    )
    expect(screen.getByRole('link', { name: 'Відкрити в Etherscan' })).toHaveAttribute(
      'target',
      '_blank',
    )
    expect(screen.getByRole('link', { name: 'Відкрити в Etherscan' })).toHaveAttribute(
      'rel',
      'noopener noreferrer',
    )
    expect(screen.getByRole('link', { name: 'Відкрити в Etherscan' })).toHaveClass(
      'pointer-coarse:min-h-11',
    )
  })

  it.each([
    ['an empty field', ''],
    ['text of ten characters or more without a hash', '0x1234567890abcdef'],
    ['a link without a hash', 'https://etherscan.io/address/0x1234'],
  ])('Etherscan link: %s offers no link', (_label, value) => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    fireEvent.change(screen.getByTestId('confirm-payout-tx-hash'), { target: { value } })
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('the "Amount" label is a block, so its value sits below it with the column gap', () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    const label = screen
      .getAllByText('Сума')
      // eslint-disable-next-line testing-library/no-node-access
      .find((el) => el.nextElementSibling === screen.getByTestId('confirm-payout-amount-readonly'))
    expect(label).toHaveClass('block', 'text-xs')
  })

  it('CASH method sends the full confirmPayout body without txHash, even if one was typed', async () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    await pickRecipient('admin-a')
    fireEvent.change(screen.getByTestId('confirm-payout-tx-hash'), {
      target: { value: '0xTYPEDBEFORESWITCH' },
    })
    fireEvent.click(screen.getByTestId('confirm-payout-method-cash'))
    expect(screen.queryByTestId('confirm-payout-tx-hash')).not.toBeInTheDocument()
    expect(screen.getByTestId('confirm-payout-submit')).not.toBeDisabled()
    await runMutation()
    expect(manualConfirmPayoutMock).not.toHaveBeenCalled()
    expect(confirmPayoutMock).toHaveBeenCalledTimes(1)
    expect(confirmPayoutMock.mock.calls[0]).toEqual([
      'tx-1',
      { recipientAdminId: 'admin-a', method: 'CASH', txDate: kyivToday() },
    ])
  })

  it('CRYPTO submit stays disabled without a recipient or with an empty hash', async () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    const submit = screen.getByTestId('confirm-payout-submit')
    const field = screen.getByTestId('confirm-payout-tx-hash')
    fireEvent.change(field, { target: { value: HASH } })
    expect(submit).toBeDisabled()
    await pickRecipient('admin-a')
    expect(submit).not.toBeDisabled()
    fireEvent.change(field, { target: { value: '   ' } })
    expect(submit).toBeDisabled()
  })

  it('CASH with an untouched (empty) tx hash enables submit and sends method CASH', async () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    await pickRecipient('admin-a')
    // CRYPTO with no hash: disabled; CASH alone must lift the hash requirement.
    expect(screen.getByTestId('confirm-payout-submit')).toBeDisabled()
    fireEvent.click(screen.getByTestId('confirm-payout-method-cash'))
    const submit = screen.getByTestId('confirm-payout-submit')
    expect(submit).not.toBeDisabled()
    // The click runs the real mutationFn through the mocked `mutate()`; flush it.
    await act(async () => {
      fireEvent.click(submit)
    })
    expect(confirmPayoutMock).toHaveBeenCalledTimes(1)
    expect(confirmPayoutMock.mock.calls[0]).toEqual([
      'tx-1',
      { recipientAdminId: 'admin-a', method: 'CASH', txDate: kyivToday() },
    ])
  })

  // Two clicks in one tick never see the disabled button.
  it('two clicks in one tick send one request; after it ends a new click sends again', async () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    await pickRecipient('admin-a')
    fireEvent.change(screen.getByTestId('confirm-payout-tx-hash'), { target: { value: HASH } })
    const submit = screen.getByTestId('confirm-payout-submit')
    await act(async () => {
      submit.click()
      submit.click()
    })
    expect(confirmPayoutMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      capturedOnSettled?.()
      submit.click()
    })
    expect(confirmPayoutMock).toHaveBeenCalledTimes(2)
  })

  it('a click refused for the hash does not block the next one', async () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    await pickRecipient('admin-a')
    const field = screen.getByTestId('confirm-payout-tx-hash')
    fireEvent.change(field, { target: { value: '0xabc' } })
    fireEvent.click(screen.getByTestId('confirm-payout-submit'))
    fireEvent.change(field, { target: { value: HASH } })
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-payout-submit'))
    })
    expect(confirmPayoutMock).toHaveBeenCalledTimes(1)
  })

  describe('a malformed hash (CRYPTO)', () => {
    const ERROR = /Некоректний хеш транзакції/
    const MALFORMED = '0x1234567890abcdef'

    it('is not reported while the person types, only after the field is left', () => {
      render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
      const field = screen.getByTestId('confirm-payout-tx-hash')
      expect(field).toHaveAttribute('aria-invalid', 'false')
      fireEvent.change(field, { target: { value: MALFORMED } })
      expect(screen.queryByText(ERROR)).not.toBeInTheDocument()
      expect(field).not.toHaveAttribute('aria-describedby')

      fireEvent.blur(field)
      expect(screen.getByText(ERROR)).toBeInTheDocument()
      expect(field).toHaveAttribute('aria-invalid', 'true')
      expect(field).toHaveAccessibleDescription(ERROR)

      fireEvent.change(field, { target: { value: HASH } })
      fireEvent.blur(field)
      expect(screen.queryByText(ERROR)).not.toBeInTheDocument()
      expect(field).toHaveAttribute('aria-invalid', 'false')
    })

    it('is refused on submit without a request', async () => {
      render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
      await pickRecipient('admin-a')
      fireEvent.change(screen.getByTestId('confirm-payout-tx-hash'), {
        target: { value: MALFORMED },
      })
      // The press leaves the focus in the field (`keepFieldFocus`), so the click is not lost.
      expect(fireEvent.mouseDown(screen.getByTestId('confirm-payout-submit'))).toBe(false)
      await act(async () => {
        fireEvent.click(screen.getByTestId('confirm-payout-submit'))
      })
      expect(screen.getByText(ERROR)).toBeInTheDocument()
      expect(confirmPayoutMock).not.toHaveBeenCalled()
    })

    it.each([
      ['a bare hash', HASH],
      ['an explorer link with a hash', `https://etherscan.io/tx/${HASH}`],
    ])('%s is sent', async (_label, value) => {
      render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
      await pickRecipient('admin-a')
      fireEvent.change(screen.getByTestId('confirm-payout-tx-hash'), { target: { value } })
      await act(async () => {
        fireEvent.click(screen.getByTestId('confirm-payout-submit'))
      })
      expect(confirmPayoutMock).toHaveBeenCalledTimes(1)
      expect(screen.queryByText(ERROR)).not.toBeInTheDocument()
    })

    it('does not stop a cash payout that left it behind', async () => {
      render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
      await pickRecipient('admin-a')
      fireEvent.change(screen.getByTestId('confirm-payout-tx-hash'), {
        target: { value: MALFORMED },
      })
      fireEvent.click(screen.getByTestId('confirm-payout-method-cash'))
      await act(async () => {
        fireEvent.click(screen.getByTestId('confirm-payout-submit'))
      })
      expect(confirmPayoutMock).toHaveBeenCalledTimes(1)
    })

    it('is gone in the dialog of the next payout', () => {
      const onClose = vi.fn()
      const { rerender } = render(<ConfirmPayoutDialog tx={makeTx()} onClose={onClose} />)
      const field = screen.getByTestId('confirm-payout-tx-hash')
      fireEvent.change(field, { target: { value: MALFORMED } })
      fireEvent.blur(field)
      fireEvent.click(screen.getByTestId('confirm-payout-cancel'))
      rerender(<ConfirmPayoutDialog tx={null} onClose={onClose} />)
      rerender(<ConfirmPayoutDialog tx={makeTx({ id: 'tx-2' })} onClose={onClose} />)
      expect(screen.getByTestId('confirm-payout-tx-hash')).toHaveValue('')
      expect(screen.queryByText(ERROR)).not.toBeInTheDocument()
    })
  })

  // The confirmation also settles the payout request and books what it leaves owed.
  it('onSuccess invalidates every view the confirmation changes and shows "confirmed"', () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    clearSnackbars()
    capturedOnSuccess?.()
    const invalidatedKeys = invalidateQueriesMock.mock.calls.map(
      (c) => (c[0] as { queryKey: string[] }).queryKey,
    )
    expect(invalidatedKeys).toEqual([
      ['transactions'],
      ['transaction'],
      ['drop'],
      ['admin', 'summary'],
      ['profile-transactions'],
      ['profile-total-earned'],
      ['payout-requests'],
      ['payout-request'],
      ['pending-obligations'],
      ['finance-summary'],
      ['documents'],
      ['invoices'],
      ['notifications'],
    ])
    expect(toldNow()).toEqual([expect.stringMatching(/^Оплату підтверджено: .*\d/)])
  })

  // Sender row — `senderName ?? displayCounterpartyLabel(senderLabel, …) ?? 'Не вказано'`.
  // The span carries title={senderDisplay}, so getByTitle pins the exact text and
  // a `??` → `&&` swap fails on at least one of these cases.
  describe('sender display', () => {
    it('shows the sender name when present, ignoring the label', () => {
      render(
        <ConfirmPayoutDialog
          tx={makeTx({ senderName: 'Senior One', senderLabel: 'COMPANY' })}
          onClose={vi.fn()}
        />,
      )
      expect(screen.getByTitle('Senior One')).toHaveTextContent('Senior One')
      expect(screen.queryByTitle('Рахунок компанії')).not.toBeInTheDocument()
    })

    it('localizes the COMPANY code when there is no name', () => {
      render(
        <ConfirmPayoutDialog
          tx={makeTx({ senderName: null, senderLabel: 'COMPANY' })}
          onClose={vi.fn()}
        />,
      )
      expect(screen.getByTitle('Рахунок компанії')).toHaveTextContent('Рахунок компанії')
      expect(screen.queryByText('COMPANY')).not.toBeInTheDocument()
    })

    it('passes a non-code label through when there is no name', () => {
      render(
        <ConfirmPayoutDialog
          tx={makeTx({ senderName: null, senderLabel: 'Acme Ltd' })}
          onClose={vi.fn()}
        />,
      )
      expect(screen.getByTitle('Acme Ltd')).toHaveTextContent('Acme Ltd')
    })

    it('says so when there is neither name nor label', () => {
      render(
        <ConfirmPayoutDialog
          tx={makeTx({ senderName: null, senderLabel: null })}
          onClose={vi.fn()}
        />,
      )
      expect(screen.getByTitle('Не вказано')).toHaveTextContent('Не вказано')
    })
  })
})

describe('ConfirmPayoutDialog — recipients from /finance/cash-parties (manager finance parity)', () => {
  it('ADMIN: lists the cash parties from the query; no company account method', async () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    const select = screen.getByTestId('confirm-payout-admin-select')
    await waitFor(() => expect(select).not.toBeDisabled())
    expect(getCashPartiesMock).toHaveBeenCalledTimes(1)
    fireEvent.click(select)
    expect(await screen.findByTestId('confirm-payout-admin-option-admin-a')).toHaveTextContent(
      'Адмін А',
    )
    expect(screen.getByTestId('confirm-payout-admin-option-admin-b')).toHaveTextContent('Адмін Б')
    expect(screen.queryByTestId('confirm-payout-method-company_account')).not.toBeInTheDocument()
  })

  it('disables the recipient select while the query loads', () => {
    getCashPartiesMock.mockReturnValueOnce(new Promise(() => {}))
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    expect(screen.getByTestId('confirm-payout-admin-select')).toBeDisabled()
  })

  it('MANAGER: himself first, then the ADMINs; no company account method', async () => {
    currentUser = MANAGER_USER
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    const select = screen.getByTestId('confirm-payout-admin-select')
    await waitFor(() => expect(select).not.toBeDisabled())
    // QA nit (fix round 3): the placeholder names a recipient, not an ADMIN — his list holds "Я".
    expect(select).toHaveTextContent('Виберіть отримувача')
    fireEvent.click(select)
    const self = await screen.findByTestId('confirm-payout-admin-option-manager-id')
    expect(self).toHaveTextContent('Я (Менеджер)')
    const options = screen.getAllByRole('option').map((o) => o.getAttribute('data-testid'))
    expect(options).toEqual([
      'confirm-payout-admin-option-manager-id',
      'confirm-payout-admin-option-admin-a',
      'confirm-payout-admin-option-admin-b',
    ])
    expect(screen.queryByTestId('confirm-payout-method-company_account')).not.toBeInTheDocument()
  })

  it('MANAGER: confirming with an ADMIN recipient sends that recipientAdminId', async () => {
    currentUser = MANAGER_USER
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    const select = screen.getByTestId('confirm-payout-admin-select')
    await waitFor(() => expect(select).not.toBeDisabled())
    fireEvent.click(select)
    fireEvent.click(await screen.findByTestId('confirm-payout-admin-option-admin-b'))
    fireEvent.click(screen.getByTestId('confirm-payout-method-cash'))
    await runMutation()
    expect(confirmPayoutMock.mock.calls[0]).toEqual([
      'tx-1',
      { recipientAdminId: 'admin-b', method: 'CASH', txDate: kyivToday() },
    ])
  })
})

describe('ConfirmPayoutDialog — recipient list failure and empty states (CR-L-2)', () => {
  const ERROR_TEXT = 'Не вдалося завантажити список отримувачів.'
  const EMPTY_TEXT = 'Немає доступних отримувачів.'

  it('ADMIN: a failed query shows the inline error with a retry that refetches', async () => {
    getCashPartiesMock.mockRejectedValueOnce(new Error('boom'))
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    const error = await screen.findByTestId('confirm-payout-recipients-error')
    expect(error).toHaveTextContent(ERROR_TEXT)
    expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument()
    expect(screen.getByTestId('confirm-payout-submit')).toBeDisabled()
    expect(getCashPartiesMock).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))

    await waitFor(() => expect(getCashPartiesMock).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(screen.queryByTestId('confirm-payout-recipients-error')).not.toBeInTheDocument(),
    )
    fireEvent.click(screen.getByTestId('confirm-payout-admin-select'))
    expect(await screen.findByTestId('confirm-payout-admin-option-admin-b')).toBeInTheDocument()
  })

  it('MANAGER: a failed query shows the inline error too, and he can still pick himself', async () => {
    currentUser = MANAGER_USER
    getCashPartiesMock.mockRejectedValueOnce(new Error('boom'))
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    expect(await screen.findByTestId('confirm-payout-recipients-error')).toHaveTextContent(
      ERROR_TEXT,
    )
    fireEvent.click(screen.getByTestId('confirm-payout-admin-select'))
    expect(await screen.findByTestId('confirm-payout-admin-option-manager-id')).toBeInTheDocument()
  })

  it('ADMIN: an empty list shows the empty state and the submit stays disabled', async () => {
    getCashPartiesMock.mockResolvedValueOnce([])
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    expect(await screen.findByTestId('confirm-payout-recipients-empty')).toHaveTextContent(
      EMPTY_TEXT,
    )
    expect(screen.queryByTestId('confirm-payout-recipients-error')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('confirm-payout-method-cash'))
    expect(screen.getByTestId('confirm-payout-submit')).toBeDisabled()
  })

  it('a successful list shows neither the error nor the empty state', async () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    const select = screen.getByTestId('confirm-payout-admin-select')
    await waitFor(() => expect(select).not.toBeDisabled())
    expect(screen.queryByTestId('confirm-payout-recipients-error')).not.toBeInTheDocument()
    expect(screen.queryByTestId('confirm-payout-recipients-empty')).not.toBeInTheDocument()
  })

  it('ADMIN: a failed query offers no recipient options', async () => {
    getCashPartiesMock.mockRejectedValueOnce(new Error('boom'))
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    await screen.findByTestId('confirm-payout-recipients-error')
    fireEvent.click(screen.getByTestId('confirm-payout-admin-select'))
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })

  it('a closed dialog (tx null) does not fetch the recipients, for either role', () => {
    render(<ConfirmPayoutDialog tx={null} onClose={vi.fn()} />)
    currentUser = MANAGER_USER
    render(<ConfirmPayoutDialog tx={null} onClose={vi.fn()} />)
    expect(getCashPartiesMock).not.toHaveBeenCalled()
  })

  it('the method grid has two columns for an ADMIN and for a MANAGER', async () => {
    const admin = render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    expect(screen.getByTestId('confirm-payout-method-grid')).toHaveClass(
      'grid',
      'gap-2',
      'grid-cols-2',
    )
    admin.unmount()
    currentUser = MANAGER_USER
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    const grid = screen.getByTestId('confirm-payout-method-grid')
    expect(grid).toHaveClass('grid', 'gap-2', 'grid-cols-2')
    expect(grid).not.toHaveClass('grid-cols-3')
    await waitFor(() => expect(getCashPartiesMock).toHaveBeenCalled())
  })

  it('no empty state while the list is still loading', () => {
    getCashPartiesMock.mockReturnValueOnce(new Promise(() => {}))
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    expect(screen.queryByTestId('confirm-payout-recipients-empty')).not.toBeInTheDocument()
    expect(screen.queryByTestId('confirm-payout-recipients-error')).not.toBeInTheDocument()
  })
})

describe('ConfirmPayoutDialog — a refusal of the server and the day', () => {
  afterEach(() => {
    mutationError = null
  })
  const changeDay = () =>
    fireEvent.change(screen.getByTestId('confirm-payout-txdate'), {
      target: { value: '2099-01-11' },
    })

  it('leaves when the day changes', () => {
    mutationError = new Error('Too old')
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    changeDay()
    expect(resetMock).toHaveBeenCalledTimes(1)
  })

  it('without one a new day resets nothing: the answer on its way is still told', () => {
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    changeDay()
    expect(resetMock).not.toHaveBeenCalled()
  })
})

describe('ConfirmPayoutDialog — a definite failure is inline (§9.2, SOL3-M-8)', () => {
  afterEach(() => {
    mutationError = null
  })

  it('the backend message shows as role="alert" above the primary, not a toast', () => {
    mutationError = Object.assign(new AxiosError('x'), {
      response: {
        status: 409,
        data: {
          statusCode: 409,
          code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING',
          message: 'Raw server text',
        },
      },
    })
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Транзакція, з якої виникло зобов’язання, вже не очікує виплати',
    )
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('offline: the definite offline text', () => {
    mutationError = new OfflineWriteError()
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Немає з’єднання. Нічого не змінено, дані у формі залишились.',
    )
  })

  it('an unknown outcome shows nothing inline', () => {
    mutationError = new UnknownOutcomeError(new Error('x'))
    render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('ConfirmPayoutDialog — a failure does not follow to the next payout (SOL4-L-1)', () => {
  it('the mutation is reset when the dialog closes or shows another row', () => {
    const { rerender } = render(<ConfirmPayoutDialog tx={makeTx()} onClose={vi.fn()} />)
    resetMock.mockClear()
    rerender(<ConfirmPayoutDialog tx={null} onClose={vi.fn()} />)
    expect(resetMock).toHaveBeenCalled()
    resetMock.mockClear()
    rerender(<ConfirmPayoutDialog tx={makeTx({ id: 'other-payout' })} onClose={vi.fn()} />)
    expect(resetMock).toHaveBeenCalled()
  })
})

// QA1926-L-2: the endpoint takes a reason, so the dialog must be able to give one.
describe('ConfirmPayoutDialog: a day older than the backdating window', () => {
  const daysAgo = (days: number) =>
    new Date(Date.parse(kyivToday()) - days * 86_400_000).toISOString().slice(0, 10)
  const reasonField = () => screen.queryByLabelText('Причина давньої дати')
  const pickDay = (day: string) =>
    fireEvent.change(screen.getByTestId('confirm-payout-txdate'), { target: { value: day } })
  const submit = () => fireEvent.click(screen.getByTestId('confirm-payout-submit'))

  async function openCash() {
    render(
      <ConfirmPayoutDialog
        tx={makeTx({ txDate: `${daysAgo(60)}T00:00:00.000Z` })}
        onClose={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId('confirm-payout-method-cash'))
    await pickRecipient('admin-b')
    // The closed list gives the focus back to its button in a later task.
    await waitFor(() => expect(screen.getByTestId('confirm-payout-admin-select')).toHaveFocus())
  }

  it('asks an ADMIN for the reason, confirms only with one and sends it', async () => {
    await openCash()
    pickDay(daysAgo(40))
    expect(reasonField()).toBeValid()
    for (const reason of ['', '   ']) {
      fireEvent.change(reasonField()!, { target: { value: reason } })
      screen.getByTestId('confirm-payout-submit').focus()
      submit()
      expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
      expect(reasonField()).toBeInvalid()
      await waitFor(() => expect(reasonField()).toHaveFocus())
    }
    expect(confirmPayoutMock).not.toHaveBeenCalled()

    fireEvent.change(reasonField()!, { target: { value: ' paid in cash ' } })
    expect(screen.queryByText('Вкажіть, чому дата така давня')).not.toBeInTheDocument()
    submit()
    await waitFor(() => expect(confirmPayoutMock).toHaveBeenCalledTimes(1))
    expect(confirmPayoutMock).toHaveBeenCalledWith('tx-1', {
      recipientAdminId: 'admin-b',
      method: 'CASH',
      txDate: daysAgo(40),
      backdateReason: 'paid in cash',
    })
  })

  it('shows a wrong hash and the missing reason in one submit', async () => {
    await openCash()
    fireEvent.click(screen.getByTestId('confirm-payout-method-crypto'))
    fireEvent.change(screen.getByTestId('confirm-payout-tx-hash'), { target: { value: 'nope' } })
    pickDay(daysAgo(40))
    submit()
    expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
    expect(screen.getByTestId('confirm-payout-tx-hash')).toBeInvalid()
    fireEvent.change(reasonField()!, { target: { value: 'paid in cash' } })
    submit()
    expect(confirmPayoutMock).not.toHaveBeenCalled()
  })

  it('with only the hash wrong, moves the focus to it and shows no error on the reason', async () => {
    await openCash()
    fireEvent.click(screen.getByTestId('confirm-payout-method-crypto'))
    const hash = screen.getByTestId('confirm-payout-tx-hash')
    fireEvent.change(hash, { target: { value: 'nope' } })
    pickDay(daysAgo(40))
    fireEvent.change(reasonField()!, { target: { value: 'paid late' } })
    screen.getByTestId('confirm-payout-submit').focus()
    submit()
    await waitFor(() => expect(hash).toHaveFocus())
    expect(hash).toHaveAttribute('aria-invalid', 'true')
    expect(hash).toHaveAccessibleDescription(/Некоректний хеш транзакції/)
    expect(reasonField()).toBeValid()
    expect(screen.queryByText('Вкажіть, чому дата така давня')).not.toBeInTheDocument()
    expect(confirmPayoutMock).not.toHaveBeenCalled()
  })

  it('asks from the first day outside the window; a recent day drops the reason and its error', async () => {
    await openCash()
    pickDay(daysAgo(31))
    expect(reasonField()).not.toBeInTheDocument()
    pickDay(daysAgo(32))
    submit()
    expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
    pickDay(daysAgo(33))
    expect(reasonField()).toBeValid()
    fireEvent.change(reasonField()!, { target: { value: 'paid in cash' } })
    pickDay(daysAgo(3))
    submit()
    await waitFor(() => expect(confirmPayoutMock).toHaveBeenCalledTimes(1))
    expect(confirmPayoutMock.mock.lastCall![1]).not.toHaveProperty('backdateReason')
  })

  it('cancel clears a typed reason', async () => {
    await openCash()
    pickDay(daysAgo(40))
    fireEvent.change(reasonField()!, { target: { value: 'paid in cash' } })
    fireEvent.click(screen.getByTestId('confirm-payout-cancel'))
    expect(reasonField()).not.toBeInTheDocument()
    pickDay(daysAgo(40))
    expect(reasonField()).toHaveValue('')
  })

  it('never asks a MANAGER: the server refuses that day from them in any case', async () => {
    currentUser = MANAGER_USER
    await openCash()
    pickDay(daysAgo(40))
    expect(reasonField()).not.toBeInTheDocument()
  })
})
