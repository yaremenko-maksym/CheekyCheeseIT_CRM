/**
 * PayoutDetailDialog — the payment form against the real client: real query hooks and retry
 * policy (`createQueryClient`), the real axios client with its interceptor, and a stub in place of
 * the network only. `DEV` is off, so this is the form that production renders; the simulated
 * payment of the dev build is in `usePayoutPaymentForm.hash.test.tsx`.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import settle from 'axios/unsafe/core/settle.js'
import type { AxiosRequestConfig, AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiErrorCode } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.hoisted(() => {
  vi.stubEnv('DEV', false)
})

let role = 'SENIOR'
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'user-1', role } }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: (props: {
    value: string
    onChange: (value: string) => void
    'data-testid'?: string
  }) => (
    <input
      type="date"
      value={props.value}
      data-testid={props['data-testid']}
      onChange={(event) => props.onChange(event.target.value)}
    />
  ),
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { createQueryClient } from '@/lib/query-client'
import { PayoutDetailDialog } from '../PayoutDetailDialog'

const HASH = `0x${'ab'.repeat(32)}`
const SHORT_HASH = HASH.slice(0, -1)
const MALFORMED =
  'Некоректний хеш транзакції — потрібне посилання на Etherscan або 0x і 64 шістнадцяткові символи'

type Reply = { status: number; data?: unknown }
/** What the stub answers to a write; a test replaces it. */
let replyToWrite: () => Reply | Promise<Reply>
const writes: { url: string | undefined; body: Record<string, unknown> }[] = []

function refusal(code: ApiErrorCode, status: number): Reply {
  return { status, data: { statusCode: status, code, message: `english fallback of ${code}` } }
}

function payoutOf(id: string) {
  return {
    id,
    seniorId: 'user-1',
    seniorName: `Senior ${id}`,
    incomeAmount: '5000',
    payableAmount: '1300',
    contractAddress: `0x${'a'.repeat(40)}`,
    txHash: null,
    txFromAddress: null,
    status: 'PENDING',
    transactions: [],
    createdAt: '2026-06-20T00:00:00.000Z',
    updatedAt: '2026-06-20T00:00:00.000Z',
  }
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  role = 'SENIOR'
  writes.length = 0
  replyToWrite = () => ({ status: 200, data: {} })
  api.defaults.adapter = async (config: AxiosRequestConfig) => {
    let reply: Reply
    if (config.method === 'get') {
      reply = { status: 200, data: payoutOf(String(config.url).split('/').pop() ?? '') }
    } else {
      writes.push({
        url: config.url,
        body: JSON.parse(String(config.data)) as Record<string, unknown>,
      })
      reply = await replyToWrite()
    }
    return new Promise<AxiosResponse>((resolve, reject) => {
      settle(resolve, reject, {
        data: {},
        statusText: '',
        headers: {},
        request: {},
        ...reply,
        config,
      } as AxiosResponse)
    })
  }
})

function renderDialog() {
  const client = createQueryClient()
  const onClose = vi.fn()
  const ui = (payoutId: string, open = true) => (
    <QueryClientProvider client={client}>
      <I18nTestProvider>
        <PayoutDetailDialog open={open} onClose={onClose} payoutId={payoutId} />
      </I18nTestProvider>
    </QueryClientProvider>
  )
  const view = render(ui('payout-a'))
  return {
    onClose,
    reread: vi.spyOn(client, 'invalidateQueries'),
    show: (payoutId: string, open?: boolean) => {
      view.rerender(ui(payoutId, open))
    },
  }
}

const hashField = () => screen.findByTestId('payout-detail-tx-hash-input')
const submit = () => {
  fireEvent.click(screen.getByTestId('payout-detail-submit'))
}
const type = (field: HTMLElement, value: string) => {
  fireEvent.change(field, { target: { value } })
}

/** The one error line of the form, tied to the field it belongs to. */
function expectFieldError(field: HTMLElement) {
  const line = screen.getByText(MALFORMED)
  expect(field).toHaveAttribute('aria-invalid', 'true')
  expect(line.id).not.toBe('')
  expect(field).toHaveAttribute('aria-describedby', line.id)
}

function expectNoFieldError(field: HTMLElement) {
  expect(screen.queryByText(MALFORMED)).not.toBeInTheDocument()
  expect(field).not.toHaveAttribute('aria-invalid')
  expect(field).not.toHaveAttribute('aria-describedby')
}

/**
 * A press of the mouse, step by step: while the button is held, the field keeps the focus and no
 * error line moves the button from under the mouse (the browser would drop the click). The release
 * then reports the malformed hash and nothing is sent.
 */
async function expectClickReports(field: HTMLElement, button: HTMLElement) {
  const user = userEvent.setup()
  await user.click(field)
  await user.pointer({ keys: '[MouseLeft>]', target: button })
  expect(field).toHaveFocus()
  expectNoFieldError(field)

  await user.pointer({ keys: '[/MouseLeft]', target: button })
  expectFieldError(field)
  await waitFor(() => expect(field).toHaveFocus())
  expect(writes).toEqual([])
}

describe('the hash of the payment', () => {
  it('one mouse click on the button reports a malformed hash', async () => {
    renderDialog()
    const field = await hashField()
    type(field, SHORT_HASH)
    await expectClickReports(field, screen.getByTestId('payout-detail-submit'))
  })

  it('one mouse click from the field sends a valid hash', async () => {
    renderDialog()
    const field = await hashField()
    const user = userEvent.setup()
    await user.click(field)
    await user.paste(HASH)
    await user.click(screen.getByTestId('payout-detail-submit'))
    await waitFor(() => expect(writes).toHaveLength(1))
  })

  it('leaving the field with the keyboard still shows the error, and Enter on the button returns to the field', async () => {
    renderDialog()
    const field = await hashField()
    const user = userEvent.setup()
    await user.click(field)
    await user.paste(SHORT_HASH)
    await user.tab()
    expect(field).not.toHaveFocus()
    expectFieldError(field)

    screen.getByTestId('payout-detail-submit').focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(field).toHaveFocus())
    expect(writes).toEqual([])
  })

  it('a malformed hash is refused on submit and nothing is sent', async () => {
    renderDialog()
    const field = await hashField()
    type(field, SHORT_HASH)
    expectNoFieldError(field)

    submit()

    expectFieldError(field)
    await waitFor(() => expect(field).toHaveFocus())
    expect(writes).toEqual([])
  })

  it('the error appears when the person leaves the field and goes away while they type', async () => {
    renderDialog()
    const field = await hashField()
    type(field, '0xabc')
    fireEvent.blur(field)
    expectFieldError(field)

    type(field, '0xabcd')
    expectNoFieldError(field)
  })

  it('leaving the empty field shows no error; the empty hash cannot be sent', async () => {
    renderDialog()
    const field = await hashField()
    type(field, '   ')
    fireEvent.blur(field)
    expectNoFieldError(field)
    expect(screen.getByTestId('payout-detail-submit')).toBeDisabled()
  })

  it('a valid hash is sent, trimmed', async () => {
    renderDialog()
    const field = await hashField()
    type(field, ` ${HASH} `)
    fireEvent.blur(field)
    expectNoFieldError(field)
    submit()

    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toMatchObject({
      url: '/payout-requests/payout-a/pay',
      body: { txHash: HASH },
    })
  })

  it('two presses before the next render send one payment', async () => {
    renderDialog()
    type(await hashField(), HASH)
    const button = screen.getByTestId('payout-detail-submit')
    act(() => {
      button.click()
      button.click()
    })
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(writes).toHaveLength(1)
  })

  it('the Etherscan link opens the hash alone, also when the person pasted a whole link', async () => {
    renderDialog()
    const field = await hashField()
    type(field, SHORT_HASH)
    expect(screen.queryByRole('link', { name: /Відкрити в Etherscan/ })).not.toBeInTheDocument()

    type(field, `https://etherscan.io/tx/${HASH}`)
    expect(screen.getByRole('link', { name: /Відкрити в Etherscan/ })).toHaveAttribute(
      'href',
      `https://etherscan.io/tx/${HASH}`,
    )
  })
})

describe('the optional hash of a manual confirmation', () => {
  beforeEach(() => {
    role = 'ADMIN'
  })
  const manualField = () => screen.findByTestId('payout-detail-manual-tx-hash')
  const submitManual = () => {
    fireEvent.click(screen.getByTestId('payout-detail-manual-submit'))
  }

  it('a malformed hash is refused on submit and nothing is sent', async () => {
    renderDialog()
    const field = await manualField()
    type(field, SHORT_HASH)
    expectNoFieldError(field)

    submitManual()

    expectFieldError(field)
    await waitFor(() => expect(field).toHaveFocus())
    expect(writes).toEqual([])
  })

  it('one mouse click on the button reports a malformed hash', async () => {
    renderDialog()
    const field = await manualField()
    type(field, SHORT_HASH)
    await expectClickReports(field, screen.getByTestId('payout-detail-manual-submit'))
  })

  it('goes to its own malformed hash, not to an error of the payment above it', async () => {
    renderDialog()
    const field = await manualField()
    const paymentField = screen.getByTestId('payout-detail-tx-hash-input')
    type(paymentField, '0xabc')
    fireEvent.blur(paymentField)
    type(field, '0xabc')
    submitManual()
    await waitFor(() => expect(field).toHaveFocus())
    expect(paymentField).toHaveAttribute('aria-invalid', 'true')
  })

  it('the payment goes to its own hash, not to the reason that only the confirmation needs', async () => {
    renderDialog()
    await manualField()
    const paymentField = screen.getByTestId('payout-detail-tx-hash-input')
    type(screen.getByTestId('payout-detail-txdate'), '2026-06-21')
    submitManual()
    const reason = screen.getByTestId('payout-payment-backdate-reason')
    await waitFor(() => expect(reason).toHaveFocus())

    type(paymentField, SHORT_HASH)
    submit()
    await waitFor(() => expect(paymentField).toHaveFocus())
    expect(reason).toHaveAttribute('aria-invalid', 'true')
  })

  it('a malformed hash shows its error when the person leaves the field', async () => {
    renderDialog()
    const field = await manualField()
    type(field, '0xabc')
    fireEvent.blur(field)
    expectFieldError(field)
    expectNoErrorOnPaymentField()
  })

  function expectNoErrorOnPaymentField() {
    expect(screen.getByTestId('payout-detail-tx-hash-input')).not.toHaveAttribute('aria-invalid')
  }

  it('a valid hash is sent', async () => {
    renderDialog()
    type(await manualField(), HASH)
    submitManual()
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toMatchObject({
      url: '/payout-requests/payout-a/manual-confirm',
      body: { txHash: HASH },
    })
  })

  it('two presses before the next render send one confirmation', async () => {
    renderDialog()
    await manualField()
    const button = screen.getByTestId('payout-detail-manual-submit')
    act(() => {
      button.click()
      button.click()
    })
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(writes).toHaveLength(1)
  })

  it('an empty hash is allowed', async () => {
    renderDialog()
    await manualField()
    submitManual()
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]?.body).not.toHaveProperty('txHash')
  })

  it('a malformed hash left behind does not block a cash confirmation, which sends no hash', async () => {
    renderDialog()
    type(await manualField(), '0xabc')
    fireEvent.click(screen.getByTestId('payout-detail-manual-method-cash'))
    submitManual()
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]?.body).toMatchObject({ method: 'CASH' })
    expect(writes[0]?.body).not.toHaveProperty('txHash')
  })

  it('a date the server takes only with a reason: asks for it, then sends it', async () => {
    renderDialog()
    await manualField()
    expect(screen.queryByTestId('payout-payment-backdate-reason')).not.toBeInTheDocument()
    type(screen.getByTestId('payout-detail-txdate'), '2026-06-21')
    submitManual()
    expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('payout-payment-backdate-reason')).toHaveFocus())
    expect(writes).toHaveLength(0)
    type(screen.getByTestId('payout-payment-backdate-reason'), ' paid in June ')
    expect(screen.queryByText('Вкажіть, чому дата така давня')).not.toBeInTheDocument()
    submitManual()
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]?.body).toMatchObject({ txDate: '2026-06-21', backdateReason: 'paid in June' })
  })

  it('a reason of spaces only is refused and nothing is sent', async () => {
    renderDialog()
    await manualField()
    type(screen.getByTestId('payout-detail-txdate'), '2026-06-21')
    const reason = screen.getByTestId('payout-payment-backdate-reason')
    type(reason, '   ')
    submitManual()
    expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
    await waitFor(() => expect(reason).toHaveFocus())
    expect(writes).toEqual([])
  })

  it('a malformed hash does not put an error on a reason that is given', async () => {
    renderDialog()
    const field = await manualField()
    type(screen.getByTestId('payout-detail-txdate'), '2026-06-21')
    const reason = screen.getByTestId('payout-payment-backdate-reason')
    type(reason, 'paid in June')
    type(field, SHORT_HASH)
    submitManual()
    expectFieldError(field)
    await waitFor(() => expect(field).toHaveFocus())
    expect(reason).not.toHaveAttribute('aria-invalid')
    expect(screen.queryByText('Вкажіть, чому дата така давня')).not.toBeInTheDocument()
    expect(writes).toEqual([])
  })

  it('another old day drops the error of the missing reason', async () => {
    renderDialog()
    await manualField()
    type(screen.getByTestId('payout-detail-txdate'), '2026-06-21')
    submitManual()
    expect(await screen.findByText('Вкажіть, чому дата така давня')).toBeInTheDocument()
    type(screen.getByTestId('payout-detail-txdate'), '2026-06-22')
    expect(screen.getByTestId('payout-payment-backdate-reason')).toBeValid()
    expect(screen.queryByText('Вкажіть, чому дата така давня')).not.toBeInTheDocument()
  })
})

describe('the refusal panel', () => {
  const ADMIN_TEXT = 'Перевірте хеш і спробуйте знову, або скористайтеся ручним підтвердженням.'
  const PAYER_TEXT = 'Перевірте хеш і спробуйте знову.'

  async function refuse(reply: Reply) {
    replyToWrite = () => reply
    type(await hashField(), HASH)
    submit()
    return screen.findByRole('alert')
  }

  it.each(['SENIOR', 'DROP'])('does not tell a %s about manual confirmation', async (payer) => {
    role = payer
    renderDialog()
    const panel = await refuse(refusal('FINANCE_TX_NOT_FOUND_ONCHAIN', 400))
    expect(panel).toHaveTextContent(PAYER_TEXT)
    expect(panel).not.toHaveTextContent('ручним підтвердженням')
  })

  it('tells an ADMIN about manual confirmation', async () => {
    role = 'ADMIN'
    renderDialog()
    const panel = await refuse(refusal('FINANCE_TX_NOT_FOUND_ONCHAIN', 400))
    expect(panel).toHaveTextContent(ADMIN_TEXT)
    expect(screen.queryByText(PAYER_TEXT)).not.toBeInTheDocument()
  })

  it.each([
    ['FINANCE_TX_NOT_FOUND_ONCHAIN', 400],
    ['FINANCE_TX_PENDING_ONCHAIN', 400],
    ['FINANCE_TX_REVERTED_ONCHAIN', 400],
    ['FINANCE_TX_HASH_HELD_BY_DELETED', 409],
    // A 5xx: the text of the code must win over the generic server error.
    ['FINANCE_TX_VERIFIER_UNAVAILABLE', 503],
  ] as const)('shows the text of %s (HTTP %i) and sends once', async (code, status) => {
    const { translateApiError } = await import('@/lib/axios-utils')
    renderDialog()
    const panel = await refuse(refusal(code, status))
    expect(panel).toHaveTextContent(translateApiError(code, undefined))
    expect(writes).toHaveLength(1)
  })

  // Nobody looked at the hash: the service that checks it did not answer. The
  // panel must not call the transaction refused or send the payer to the hash.
  it.each([
    ['SENIOR', false],
    ['DROP', false],
    ['ADMIN', true],
  ])(
    'does not blame the hash when the verifier is unavailable (%s, manual hint: %s)',
    async (viewer, manualHint) => {
      role = viewer
      renderDialog()
      const panel = await refuse(refusal('FINANCE_TX_VERIFIER_UNAVAILABLE', 503))
      expect(panel).toHaveTextContent('Транзакцію не перевірено')
      expect(panel).not.toHaveTextContent('Транзакцію не прийнято')
      expect(panel).not.toHaveTextContent('Перевірте хеш')
      expect(panel.textContent.includes('Або скористайтеся ручним підтвердженням.')).toBe(
        manualHint,
      )
      expect(panel.textContent.includes('ручним підтвердженням')).toBe(manualHint)
    },
  )

  // The hash is right: the payer has to wait, or to send the money again. Their text says it.
  it.each(
    (
      [
        'FINANCE_TX_PENDING_ONCHAIN',
        'FINANCE_TX_NOT_CONFIRMED_ONCHAIN',
        'FINANCE_TX_REVERTED_ONCHAIN',
      ] as const
    ).flatMap((code) => [
      [code, 'SENIOR', false] as const,
      [code, 'DROP', false] as const,
      [code, 'ADMIN', true] as const,
    ]),
  )('%s does not send a %s back to the hash (manual hint: %s)', async (code, viewer, hint) => {
    role = viewer
    renderDialog()
    const panel = await refuse(refusal(code, 400))
    expect(panel).toHaveTextContent('Транзакцію не прийнято')
    expect(panel).not.toHaveTextContent('Перевірте хеш')
    expect(panel.textContent.includes('Або скористайтеся ручним підтвердженням.')).toBe(hint)
    // The title, the text of the code and, for an ADMIN, the hint: no empty line for the others.
    expect(within(panel).getAllByRole('paragraph')).toHaveLength(hint ? 3 : 2)
  })

  it('keeps the refusal title for a hash that was checked and refused', async () => {
    renderDialog()
    const panel = await refuse(refusal('FINANCE_TX_NOT_FOUND_ONCHAIN', 400))
    expect(panel).toHaveTextContent('Транзакцію не прийнято')
    expect(panel).not.toHaveTextContent('Транзакцію не перевірено')
  })
})

describe('a refusal belongs to its own payout', () => {
  const REFUSED = /Не вдалося|не знайдено|Транзакцію не прийнято/
  const refuseOnce = async () => {
    replyToWrite = () => refusal('FINANCE_TX_PENDING_ONCHAIN', 400)
    type(await hashField(), HASH)
    submit()
    const { translateApiError } = await import('@/lib/axios-utils')
    const text = translateApiError('FINANCE_TX_PENDING_ONCHAIN', undefined)
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    return text
  }

  it('stays while the dialog of this payout is open', async () => {
    const { show } = renderDialog()
    const text = await refuseOnce()
    show('payout-a')
    expect(screen.getByRole('alert')).toHaveTextContent(text)
    // The payout is on the screen, so the toast does not name it.
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Не вдалося підтвердити оплату', {
      description: text,
    })
  })

  it('is gone in the dialog of the next payout', async () => {
    const { show } = renderDialog()
    const text = await refuseOnce()
    show('payout-b')
    expect(await hashField()).toHaveValue('')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(text)).not.toBeInTheDocument()
    expect(screen.queryByText(REFUSED)).not.toBeInTheDocument()
  })

  it('is gone when the same payout is opened again', async () => {
    const { show } = renderDialog()
    const text = await refuseOnce()
    show('payout-a', false)
    show('payout-a')
    expect(await hashField()).toHaveValue('')
    expect(screen.queryByText(text)).not.toBeInTheDocument()
  })

  describe('an answer that comes after the person moved on to the next payout', () => {
    async function moveOnBeforeTheAnswer() {
      let answer: (reply: Reply) => void = () => {}
      replyToWrite = () =>
        new Promise((resolve) => {
          answer = resolve
        })
      const view = renderDialog()
      type(await hashField(), HASH)
      submit()
      await waitFor(() => expect(writes).toHaveLength(1))
      view.show('payout-b')
      await hashField()
      return { ...view, answer: (reply: Reply) => act(async () => answer(reply)) }
    }

    it('a refusal is a toast, not the panel of the next payout', async () => {
      const { answer } = await moveOnBeforeTheAnswer()
      await answer(refusal('FINANCE_TX_PENDING_ONCHAIN', 400))
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledExactlyOnceWith('Не вдалося підтвердити оплату', {
          description: expect.stringMatching(/^Senior payout-a · 1\D300,00\D?USDT: ./),
        }),
      )
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('a success does not mark or close the dialog of the next payout', async () => {
      const { answer, onClose, reread } = await moveOnBeforeTheAnswer()
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        await answer({ status: 200, data: {} })
        await waitFor(() =>
          expect(toast.success).toHaveBeenCalledExactlyOnceWith('Оплату підтверджено', {
            description: expect.stringMatching(/^Senior payout-a · 1\D300,00\D?USDT$/),
          }),
        )
        expect(reread).toHaveBeenCalledWith({ queryKey: ['payout-request', 'payout-a'] })
        act(() => {
          vi.advanceTimersByTime(5000)
        })
      } finally {
        vi.useRealTimers()
      }
      expect(screen.getByTestId('payout-detail-submit')).toBeInTheDocument()
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  it('a late success of a manual confirmation does not close the dialog of the next payout', async () => {
    role = 'ADMIN'
    let answer: (reply: Reply) => void = () => {}
    replyToWrite = () =>
      new Promise((resolve) => {
        answer = resolve
      })
    const { show, onClose } = renderDialog()
    await hashField()
    fireEvent.click(screen.getByTestId('payout-detail-manual-submit'))
    await waitFor(() => expect(writes).toHaveLength(1))
    show('payout-b')
    await hashField()
    expect(screen.getByTestId('payout-detail-manual-submit')).toBeEnabled()

    await act(async () => answer({ status: 200, data: {} }))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith('Виплату підтверджено вручну', {
        description: expect.stringMatching(/^Senior payout-a · 1\D300,00\D?USDT$/),
      }),
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a success in the open dialog still closes it', async () => {
    role = 'ADMIN'
    const { onClose } = renderDialog()
    await hashField()
    fireEvent.click(screen.getByTestId('payout-detail-manual-submit'))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('a confirmed payment in the open dialog still closes it after the delay', async () => {
    const { onClose } = renderDialog()
    type(await hashField(), HASH)
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 4000 })
  })
})
