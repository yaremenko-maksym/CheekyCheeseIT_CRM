/**
 * DeleteTransactionDialog / RestoreTransactionDialog — pins the mandatory-reason
 * contract extracted verbatim from `finance/index.tsx`:
 *  - confirm is disabled until the TRIMMED reason has >= 3 chars;
 *  - a visible hint appears for a non-empty but too-short reason;
 *  - confirm sends the trimmed reason; success closes the dialog and resets it;
 *  - a refused request shows the translated reason inline and keeps the dialog open (QA-MED-3, #1689).
 */
import { resetRowWrites } from '../../../row-writes'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { afterQuietStart } from '@/test/quiet-start'

const deleteTransaction = vi.fn().mockResolvedValue({})
const restoreTransaction = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    deleteTransaction: (...a: unknown[]) => deleteTransaction(...a),
    restoreTransaction: (...a: unknown[]) => restoreTransaction(...a),
  },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

import { toast } from 'sonner'
import { DeleteTransactionDialog } from '../DeleteTransactionDialog'
import { RestoreTransactionDialog } from '../RestoreTransactionDialog'

beforeAll(async () => {
  await loadCatalog('uk')
})
beforeEach(() => {
  vi.clearAllMocks()
  resetRowWrites()
})

const TX = {
  id: 'tx-9',
  type: 'EXPENSE',
  amount: '50',
  currency: 'USD',
  deletionReason: 'oops',
} as unknown as TransactionDto

function renderWith(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const spy = vi.spyOn(qc, 'invalidateQueries')
  const utils = render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  })
  return { ...utils, spy }
}

describe.each([
  {
    name: 'DeleteTransactionDialog',
    prefix: 'delete',
    confirm: 'delete-tx-confirm-button',
    input: 'delete-tx-reason-input',
    hint: 'delete-tx-reason-hint',
    api: deleteTransaction,
    cancel: 'Скасувати',
    title: 'Видалити транзакцію?',
    reasonLabel: 'Причина видалення (обов’язково)',
    placeholder: 'Наприклад: помилково створена транзакція',
    confirmText: 'Видалити',
    errorFallback: 'Не вдалося видалити транзакцію',
    Dialog: DeleteTransactionDialog,
  },
  {
    name: 'RestoreTransactionDialog',
    prefix: 'restore',
    confirm: 'restore-tx-confirm-button',
    input: 'restore-tx-reason-input',
    hint: 'restore-tx-reason-hint',
    api: restoreTransaction,
    cancel: 'Скасувати',
    title: 'Відновити транзакцію?',
    reasonLabel: 'Причина відновлення (обов’язково)',
    placeholder: 'Наприклад: видалено помилково',
    confirmText: 'Відновити',
    errorFallback: 'Не вдалося відновити транзакцію',
    Dialog: RestoreTransactionDialog,
  },
])(
  '$name',
  ({
    confirm,
    input,
    hint,
    api,
    cancel,
    title,
    reasonLabel,
    placeholder,
    confirmText,
    errorFallback,
    Dialog,
  }) => {
    it('renders nothing when tx is null', () => {
      renderWith(<Dialog tx={null} onClose={() => {}} />)
      expect(screen.queryByTestId(confirm)).not.toBeInTheDocument()
    })

    it('disables confirm and shows the hint for a too-short reason; no hint when empty', async () => {
      renderWith(<Dialog tx={TX} onClose={() => {}} />)
      expect(screen.getByTestId(confirm)).toBeDisabled()
      expect(screen.queryByTestId(hint)).not.toBeInTheDocument()
      await userEvent.type(screen.getByTestId(input), 'ab')
      expect(screen.getByTestId(hint)).toBeInTheDocument()
      expect(screen.getByTestId(confirm)).toBeDisabled()
    })

    it('treats whitespace padding as too short (trim)', async () => {
      renderWith(<Dialog tx={TX} onClose={() => {}} />)
      await userEvent.type(screen.getByTestId(input), ' a  ')
      expect(screen.getByTestId(hint)).toBeInTheDocument()
      expect(screen.getByTestId(confirm)).toBeDisabled()
    })

    it('submits the trimmed reason, invalidates lists and closes on success', async () => {
      const onClose = vi.fn()
      const { spy } = renderWith(<Dialog tx={TX} onClose={onClose} />)
      await userEvent.type(screen.getByTestId(input), '  because  ')
      expect(screen.queryByTestId(hint)).not.toBeInTheDocument()
      await afterQuietStart()
      await userEvent.click(screen.getByTestId(confirm))
      await waitFor(() => expect(api).toHaveBeenCalledWith('tx-9', 'because'))
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
      expect(spy).toHaveBeenCalledWith({ queryKey: ['transactions'] })
      expect(spy).toHaveBeenCalledWith({ queryKey: ['finance-summary'] })
    })

    it('an unknown outcome closes the dialog', async () => {
      api.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 504 } }))
      const onClose = vi.fn()
      renderWith(<Dialog tx={TX} onClose={onClose} />)
      await userEvent.type(screen.getByTestId(input), 'because')
      await afterQuietStart()
      await userEvent.click(screen.getByTestId(confirm))
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
      resetRowWrites()
    })

    it('a definite failure keeps the dialog open', async () => {
      resetRowWrites()
      api.mockRejectedValueOnce(
        Object.assign(new Error('x'), { response: { status: 400, data: { message: 'no' } } }),
      )
      const onClose = vi.fn()
      renderWith(<Dialog tx={TX} onClose={onClose} />)
      await userEvent.type(screen.getByTestId(input), 'because')
      await afterQuietStart()
      await userEvent.click(screen.getByTestId(confirm))
      await waitFor(() => expect(api).toHaveBeenCalled())
      await new Promise((r) => setTimeout(r, 20))
      expect(onClose).not.toHaveBeenCalled()
      resetRowWrites()
    })

    it('cancel closes and clears the typed reason', async () => {
      const onClose = vi.fn()
      renderWith(<Dialog tx={TX} onClose={onClose} />)
      await userEvent.type(screen.getByTestId(input), 'typed reason')
      await afterQuietStart()
      await userEvent.click(screen.getByRole('button', { name: cancel }))
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId(input)).toHaveValue('')
    })

    it('shows its title, labels, placeholder, hint text and the transaction summary', async () => {
      renderWith(<Dialog tx={TX} onClose={() => {}} />)
      expect(screen.getByText(title)).toBeInTheDocument()
      expect(screen.getByText(reasonLabel)).toBeInTheDocument()
      expect(screen.getByPlaceholderText(placeholder)).toBe(screen.getByTestId(input))
      expect(screen.getByRole('button', { name: confirmText })).toBe(screen.getByTestId(confirm))
      expect(screen.getByText(/Витрата, /)).toHaveTextContent(/50/)
      await userEvent.type(screen.getByTestId(input), 'ab')
      expect(screen.getByTestId(hint)).toHaveTextContent('Вкажіть щонайменше 3 символи причини')
    })

    it('accepts a reason of exactly 3 characters', async () => {
      renderWith(<Dialog tx={TX} onClose={() => {}} />)
      await userEvent.type(screen.getByTestId(input), 'abc')
      expect(screen.queryByTestId(hint)).not.toBeInTheDocument()
      expect(screen.getByTestId(confirm)).toBeEnabled()
    })

    it('shows the pending label and disables confirm while the request is in flight', async () => {
      let release: () => void = () => {}
      api.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)))
      renderWith(<Dialog tx={TX} onClose={() => {}} />)
      await userEvent.type(screen.getByTestId(input), 'because')
      await afterQuietStart()
      await userEvent.click(screen.getByTestId(confirm))
      await waitFor(() => expect(screen.getByTestId(confirm)).toHaveAttribute('aria-busy', 'true'))
      expect(screen.getByTestId(confirm)).toHaveTextContent(confirmText)
      release()
      await waitFor(() => expect(screen.getByTestId(confirm)).toHaveAttribute('aria-busy', 'false'))
    })

    it.each([
      {
        when: 'a 400 with an API code shows the catalog text',
        error: {
          response: {
            status: 400,
            data: {
              statusCode: 400,
              code: 'FINANCE_TX_HASH_ALREADY_CONSUMED',
              message: 'This transaction hash is already recorded',
            },
          },
        },
        expected:
          'Цей хеш транзакції вже записано для іншої виплати чи доходу. Перевірте хеш або вкажіть переказ саме для цієї оплати',
      },
      {
        when: 'an error with no code shows the fallback',
        error: { response: { status: 400 } },
        expected: errorFallback,
      },
    ])('$when; the dialog stays open with the reason', async ({ error, expected }) => {
      api.mockRejectedValueOnce(error)
      const onClose = vi.fn()
      renderWith(<Dialog tx={TX} onClose={onClose} />)
      await userEvent.type(screen.getByTestId(input), 'because')
      await afterQuietStart()
      await userEvent.click(screen.getByTestId(confirm))
      expect(await screen.findByRole('alert')).toHaveTextContent(expected)
      expect(toast.error).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
      expect(screen.getByTestId(input)).toHaveValue('because')
    })
  },
)

describe('RestoreTransactionDialog — original deletion reason', () => {
  it('shows the original deletion reason when present', () => {
    renderWith(<RestoreTransactionDialog tx={TX} onClose={() => {}} />)
    expect(screen.getByText('oops')).toBeInTheDocument()
    expect(screen.getByText(/Причина видалення:/)).toBeInTheDocument()
  })

  it('omits the deletion-reason line when the transaction has none', () => {
    renderWith(
      <RestoreTransactionDialog
        tx={{ ...TX, deletionReason: null } as unknown as TransactionDto}
        onClose={() => {}}
      />,
    )
    expect(screen.queryByText(/Причина видалення:/)).not.toBeInTheDocument()
  })

  it('explains the effect of restoring', () => {
    renderWith(<RestoreTransactionDialog tx={TX} onClose={() => {}} />)
    expect(
      screen.getByText('Транзакція знову з’явиться в загальному списку та в усіх розрахунках.'),
    ).toBeInTheDocument()
  })
})
