/**
 * CheckHashDialog (issue #1697, `docs/design/release-onchain-hash.md`): an ADMIN looks a
 * transaction hash up, sees what holds it, and releases it with a reason.
 * The server's refusals are pinned in the api specs; here `financeApi` is the boundary.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const inspectOnChainHash = vi.fn()
const releaseOnChainHash = vi.fn()
vi.mock('../../../api', () => ({
  financeApi: {
    inspectOnChainHash: (...a: unknown[]) => inspectOnChainHash(...a),
    releaseOnChainHash: (...a: unknown[]) => releaseOnChainHash(...a),
  },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { toast } from 'sonner'
import { CheckHashDialog } from '../CheckHashDialog'

const HASH = `0x${'a1'.repeat(32)}`
const OTHER_HASH = `0x${'b2'.repeat(32)}`
const IDS = { referenceId: 'ref-id-secret', consumedByUserId: 'user-id-secret' }

const WARN_LIVE =
  'За цим переказом уже проведено платіж. Після звільнення той самий переказ можна буде зарахувати вдруге'
const WARN_DELETED = 'Запис видалено, хеш можна звільнити'
const FREE = 'Цей хеш вільний'
const FORMAT = 'Хеш транзакції: 64 hex з 0x на початку (у Tron без 0x) або посилання на неї'

function claim(referent: object = {}, extra: object = {}) {
  return {
    txHash: HASH,
    claimed: true,
    purpose: 'PAYOUT',
    ...IDS,
    // Noon UTC, so the reader's local day is the same in every zone the suite runs in.
    consumedAt: '2026-03-05T12:00:00.000Z',
    releasedAt: null,
    releasedBy: null,
    releasedReason: null,
    referent: {
      exists: true,
      settled: true,
      status: 'PAID',
      fundingSource: null,
      currency: 'USDT',
      creditsCompanyAccount: false,
      deletedAt: null,
      type: 'PAYOUT',
      ...referent,
    },
    ...extra,
  }
}
const DELETED = { deletedAt: '2026-04-07T12:00:00.000Z' }
const MISSING = { exists: false, settled: false, status: null, currency: null, type: null }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const user = userEvent.setup({ delay: null })
const input = () => screen.getByTestId('check-hash-input')
const find = () => screen.getByTestId('check-hash-find-button')
const result = () => screen.getByRole('status')
/** The value cell of the definition list row with this label. */
const row = (label: string) => {
  const labels = within(result())
    .getAllByRole('term')
    .map((dt) => dt.textContent)
  expect(labels).toContain(label)
  return within(result()).getAllByRole('definition')[labels.indexOf(label)]
}
const reasonInput = () => screen.getByTestId('release-hash-reason-input')
const releaseButton = () => screen.getByTestId('release-hash-confirm-button')

function renderDialog(onClose = vi.fn()) {
  const qc = new QueryClient()
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  const ui = (open: boolean) => (
    <QueryClientProvider client={qc}>
      <CheckHashDialog open={open} onClose={onClose} />
    </QueryClientProvider>
  )
  const utils = render(ui(true), { wrapper: I18nTestProvider })
  return { onClose, invalidate, qc, setOpen: (open: boolean) => utils.rerender(ui(open)) }
}

async function lookUp(answer: unknown, typed = HASH) {
  inspectOnChainHash.mockResolvedValueOnce(answer)
  const utils = renderDialog()
  await user.type(input(), typed)
  await user.click(find())
  await waitFor(() => expect(result()).not.toBeEmptyDOMElement())
  return utils
}

function expectNoClaimControls() {
  expect(screen.queryByTestId('release-hash-reason-input')).not.toBeInTheDocument()
  expect(screen.queryByTestId('release-hash-confirm-button')).not.toBeInTheDocument()
}

beforeAll(async () => {
  await loadCatalog('uk')
})
beforeEach(() => {
  vi.resetAllMocks()
})

describe('CheckHashDialog — lookup field', () => {
  it('opens empty, asks nothing, and offers no release', () => {
    renderDialog()
    expect(screen.getByRole('dialog', { name: 'Перевірити хеш' })).toHaveAccessibleDescription(
      'Пошук запису, за яким закріплено хеш транзакції, і звільнення цього хешу.',
    )
    expect(screen.getByLabelText('Хеш транзакції або посилання')).toBe(input())
    expect(input()).toHaveValue('')
    expect(input()).toHaveAttribute('aria-invalid', 'false')
    expect(input()).not.toHaveAttribute('aria-describedby')
    expect(input()).toHaveAttribute('spellcheck', 'false')
    expect(find()).toHaveTextContent('Знайти')
    expect(find()).toBeEnabled()
    expect(result()).toBeEmptyDOMElement()
    expectNoClaimControls()
    expect(inspectOnChainHash).not.toHaveBeenCalled()
  })

  it('renders nothing while closed', () => {
    const { setOpen } = renderDialog()
    setOpen(false)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('says that a link names two transfers', async () => {
    renderDialog()
    await user.type(
      input(),
      `https://etherscan.io/?x=0x${'b'.repeat(64)}#/tx/0x${'a'.repeat(64)}{Enter}`,
    )
    expect(input()).toHaveAccessibleDescription(
      'Посилання вказує на два перекази. Вставте посилання лише на один',
    )
    expect(inspectOnChainHash).not.toHaveBeenCalled()
  })

  it.each(['', '0x123', 'не хеш'])(
    'refuses «%s» under the field and sends nothing',
    async (bad) => {
      renderDialog()
      if (bad) await user.type(input(), bad)
      await user.click(find())
      expect(screen.getByText(FORMAT)).toBeInTheDocument()
      expect(input()).toHaveAttribute('aria-invalid', 'true')
      expect(input()).toHaveAccessibleDescription(FORMAT)
      expect(inspectOnChainHash).not.toHaveBeenCalled()
      expect(result()).toBeEmptyDOMElement()

      await user.type(input(), '0')
      expect(screen.queryByText(FORMAT)).not.toBeInTheDocument()
      expect(input()).toHaveAttribute('aria-invalid', 'false')
    },
  )

  it('Enter looks up the hash taken out of an Etherscan link', async () => {
    inspectOnChainHash.mockResolvedValueOnce({ txHash: HASH, claimed: false })
    renderDialog()
    await user.type(input(), `https://etherscan.io/tx/${HASH}{Enter}`)
    expect(await screen.findByText(FREE)).toBeInTheDocument()
    expect(inspectOnChainHash).toHaveBeenCalledExactlyOnceWith(HASH)
  })

  it('while the request runs Find is disabled with its progress label and the old result is gone', async () => {
    await lookUp(claim())
    await user.type(reasonInput(), 'because')
    const next = deferred<unknown>()
    inspectOnChainHash.mockReturnValueOnce(next.promise)
    await user.click(find())
    expect(find()).toHaveAttribute('aria-busy', 'true')
    expect(find()).toHaveTextContent('Знайти')
    expect(screen.getAllByTestId('write-live')[0]).toHaveTextContent('Шукаємо')
    expect(result()).toBeEmptyDOMElement()
    expectNoClaimControls()

    next.resolve(claim())
    expect(await screen.findByText(WARN_LIVE)).toBeInTheDocument()
    expect(find()).toBeEnabled()
    expect(find()).toHaveTextContent('Знайти')
    expect(reasonInput()).toHaveValue('')
  })

  it.each([
    {
      when: 'an API code shows the catalog text',
      error: {
        response: {
          data: { statusCode: 400, code: 'FINANCE_TX_HASH_NOT_CONSUMED', message: 'Not consumed' },
        },
      },
      expected: 'Цей хеш не позначений як використаний',
    },
    { when: 'no code shows the fallback', error: {}, expected: 'Не вдалося перевірити хеш' },
  ])('a failed lookup: $when, and the typed hash stays', async ({ error, expected }) => {
    inspectOnChainHash.mockRejectedValueOnce(error)
    const { onClose } = renderDialog()
    await user.type(input(), HASH)
    await user.click(find())
    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(expected))
    expect(input()).toHaveValue(HASH)
    expect(find()).toBeEnabled()
    expect(result()).toBeEmptyDOMElement()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('CheckHashDialog — result', () => {
  it('a hash nobody claimed is free', async () => {
    await lookUp({ txHash: HASH, claimed: false })
    expect(within(result()).getByText(HASH)).toBeInTheDocument()
    expect(within(result()).getByText(FREE)).toBeInTheDocument()
    expect(result()).not.toHaveTextContent('Звільнено')
    expect(screen.queryByText(WARN_LIVE)).not.toBeInTheDocument()
    expect(screen.queryByText(WARN_DELETED)).not.toBeInTheDocument()
    expectNoClaimControls()
  })

  it('a hash released before is free, with the date and the reason', async () => {
    await lookUp(
      claim(DELETED, {
        claimed: false,
        releasedAt: '2026-05-09T12:00:00.000Z',
        releasedBy: 'releaser-id-secret',
        releasedReason: 'дубль запису',
      }),
    )
    expect(within(result()).getByText(FREE)).toBeInTheDocument()
    expect(
      within(result()).getByText('Звільнено 09.05.2026. Причина: дубль запису'),
    ).toBeInTheDocument()
    expect(result()).not.toHaveTextContent('secret')
    expect(screen.queryByText(WARN_DELETED)).not.toBeInTheDocument()
    expectNoClaimControls()
  })

  it.each([
    { state: 'settled', referent: {}, status: 'Оплачено' },
    {
      state: 'not settled yet',
      referent: { settled: false, status: 'PENDING_PAYMENT' },
      status: 'Очікує виплати',
    },
  ])(
    'a live record, $state: kind, state, claim date and the warning',
    async ({ referent, status }) => {
      await lookUp(claim(referent))
      expect(within(result()).getByText(HASH)).toBeInTheDocument()
      expect(row('Тип')).toHaveTextContent('Виплата')
      expect(row('Статус')).toHaveTextContent(status)
      expect(row('Хеш використано')).toHaveTextContent('05.03.2026')
      expect(within(result()).getByText(WARN_LIVE)).toBeInTheDocument()
      expect(result()).not.toHaveTextContent('Видалено')
      expect(screen.queryByText(WARN_DELETED)).not.toBeInTheDocument()
      expect(screen.queryByText(FREE)).not.toBeInTheDocument()
    },
  )

  it('a deleted record: the badge with the deletion date instead of the state', async () => {
    await lookUp(claim(DELETED))
    expect(row('Статус')).toHaveTextContent(/^Видалено 07\.04\.2026$/)
    expect(result()).not.toHaveTextContent('Оплачено')
    expect(within(result()).getByText(WARN_DELETED)).toBeInTheDocument()
    expect(screen.queryByText(WARN_LIVE)).not.toBeInTheDocument()
  })

  it('a missing record: the badge without a date, the kind from the purpose of the claim', async () => {
    await lookUp(claim(MISSING, { purpose: 'SALARY' }))
    expect(row('Тип')).toHaveTextContent('Зарплата')
    expect(row('Статус')).toHaveTextContent(/^Видалено$/)
    expect(within(result()).getByText(WARN_DELETED)).toBeInTheDocument()
    expect(screen.queryByText(WARN_LIVE)).not.toBeInTheDocument()
  })

  it('the type of the record wins over the purpose of the claim', async () => {
    await lookUp(claim({ type: 'ADMIN_INCOME' }))
    expect(row('Тип')).toHaveTextContent('Дохід з проєкту')
  })

  it('an API without `deletedAt` and `type` reads as a live record of the claim’s kind', async () => {
    await lookUp(claim({ deletedAt: undefined, type: undefined }, { purpose: 'COMPANY_DEPOSIT' }))
    expect(row('Тип')).toHaveTextContent('Поповнення рахунку компанії')
    expect(within(result()).getByText(WARN_LIVE)).toBeInTheDocument()
  })

  it.each([null, 'SOMETHING_NEW'])('a status with no label (%s) drops the row', async (status) => {
    await lookUp(claim({ status, type: 'SOMETHING_NEW' }))
    expect(screen.queryByText('Статус')).not.toBeInTheDocument()
    expect(row('Тип')).toHaveTextContent('Виплата')
    expect(within(result()).getByText(WARN_LIVE)).toBeInTheDocument()
    expect(releaseButton()).toBeInTheDocument()
  })

  it('never shows the ids the API returns', async () => {
    await lookUp(claim())
    expect(screen.getByRole('dialog')).not.toHaveTextContent('secret')
  })

  it('keeps the answer out of the query cache', async () => {
    const { qc } = await lookUp(claim())
    expect(qc.getQueryCache().getAll()).toEqual([])
  })
})

describe('CheckHashDialog — the hash field and the result always match', () => {
  it('editing the hash removes the result and the reason', async () => {
    await lookUp(claim())
    await user.type(reasonInput(), 'because')
    await user.type(input(), '0')
    expect(result()).toBeEmptyDOMElement()
    expectNoClaimControls()

    inspectOnChainHash.mockResolvedValueOnce(claim())
    await user.type(input(), '{Backspace}{Enter}')
    expect(await screen.findByText(WARN_LIVE)).toBeInTheDocument()
    expect(reasonInput()).toHaveValue('')
  })

  it('an answer that arrives after the hash was edited is dropped', async () => {
    const late = deferred<unknown>()
    inspectOnChainHash.mockReturnValueOnce(late.promise)
    renderDialog()
    await user.type(input(), HASH)
    await user.click(find())
    await user.clear(input())
    await user.type(input(), OTHER_HASH)
    expect(find()).toBeEnabled()
    await act(async () => late.resolve(claim()))
    expect(result()).toBeEmptyDOMElement()
    expectNoClaimControls()
  })

  it('a refusal that arrives after the hash was edited says nothing', async () => {
    const late = deferred<unknown>()
    inspectOnChainHash.mockReturnValueOnce(late.promise)
    renderDialog()
    await user.type(input(), HASH)
    await user.click(find())
    await user.type(input(), '0')
    await act(async () => late.reject({}))
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('CheckHashDialog — release', () => {
  it('needs a reason of 3 characters after trimming, with the hint of the restore dialog', async () => {
    await lookUp(claim())
    expect(screen.getByLabelText('Причина звільнення (обов’язково)')).toBe(reasonInput())
    expect(reasonInput()).toHaveAttribute('placeholder', 'Наприклад: запис видалено помилково')
    expect(reasonInput()).not.toHaveAttribute('aria-describedby')
    expect(releaseButton()).toHaveTextContent('Звільнити хеш')
    expect(releaseButton()).toBeDisabled()
    expect(screen.queryByTestId('release-hash-reason-hint')).not.toBeInTheDocument()

    await user.type(reasonInput(), ' ab ')
    expect(screen.getByTestId('release-hash-reason-hint')).toHaveTextContent(
      'Вкажіть щонайменше 3 символи причини',
    )
    expect(reasonInput()).toHaveAccessibleDescription('Вкажіть щонайменше 3 символи причини')
    expect(releaseButton()).toBeDisabled()

    await user.clear(reasonInput())
    await user.type(reasonInput(), 'abc')
    expect(screen.queryByTestId('release-hash-reason-hint')).not.toBeInTheDocument()
    expect(releaseButton()).toBeEnabled()
  })

  it('says so when the released transfer passes to another income that names it', async () => {
    releaseOnChainHash.mockResolvedValueOnce({ txHash: HASH, heldBy: 'other-income' })
    await lookUp(claim(DELETED))
    await user.type(reasonInput(), 'because')
    await user.click(releaseButton())
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(
        'Хеш звільнено. Тепер цей переказ закріплено за іншим доходом, у якому його вказано',
      ),
    )
    expect(result()).toHaveTextContent(
      'Тепер цей переказ закріплено за іншим записом: Дохід з проєкту',
    )
    expect(result()).not.toHaveTextContent(FREE)
    expectNoClaimControls()
  })

  it.each([
    ['a live record', undefined],
    ['a deleted record', DELETED],
  ])(
    'says before the release of %s that another income may keep the transfer',
    async (_n, over) => {
      await lookUp(claim(over))
      expect(result()).toHaveTextContent(
        'Якщо цей переказ указано в іншому доході з проєкту, після звільнення він закріпиться за тим доходом',
      )
    },
  )

  it('sends the hash on screen with the trimmed reason, then shows the hash as free', async () => {
    releaseOnChainHash.mockResolvedValueOnce({ txHash: HASH })
    const { onClose, invalidate } = await lookUp(claim(DELETED), `https://etherscan.io/tx/${HASH}`)
    await user.type(reasonInput(), '  because  ')
    await user.click(releaseButton())
    expect(await screen.findByText(FREE)).toBeInTheDocument()
    expect(releaseOnChainHash).toHaveBeenCalledExactlyOnceWith({ txHash: HASH, reason: 'because' })
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Хеш звільнено')
    expect(within(result()).getByText(HASH)).toBeInTheDocument()
    expect(result()).not.toHaveTextContent('Видалено')
    expectNoClaimControls()
    expect(onClose).not.toHaveBeenCalled()
    expect(invalidate).not.toHaveBeenCalled()
  })

  // Two clicks in one tick never see the disabled button.
  it('two clicks in one tick send one request and show the hash as free', async () => {
    releaseOnChainHash.mockResolvedValueOnce({ txHash: HASH })
    releaseOnChainHash.mockRejectedValueOnce(new Error('a second request'))
    await lookUp(claim())
    await user.type(reasonInput(), 'because')
    const button = releaseButton()
    act(() => {
      button.click()
      button.click()
    })
    expect(await screen.findByText(FREE)).toBeInTheDocument()
    expect(releaseOnChainHash).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a hash claimed again after a release is offered for release again', async () => {
    releaseOnChainHash.mockResolvedValueOnce({ txHash: HASH })
    await lookUp(claim())
    await user.type(reasonInput(), 'because')
    await user.click(releaseButton())
    await screen.findByText(FREE)

    inspectOnChainHash.mockResolvedValueOnce(claim())
    await user.click(find())
    expect(await screen.findByText(WARN_LIVE)).toBeInTheDocument()
    expect(screen.queryByText(FREE)).not.toBeInTheDocument()
    expect(reasonInput()).toHaveValue('')

    releaseOnChainHash.mockResolvedValueOnce({ txHash: HASH })
    await user.type(reasonInput(), 'because')
    await user.click(releaseButton())
    expect(await screen.findByText(FREE)).toBeInTheDocument()
    expect(releaseOnChainHash).toHaveBeenCalledTimes(2)
  })

  it('while the release runs its button shows progress and the hash cannot change', async () => {
    const pending = deferred<unknown>()
    releaseOnChainHash.mockReturnValueOnce(pending.promise)
    await lookUp(claim())
    await user.type(reasonInput(), 'because')
    await user.click(releaseButton())
    expect(releaseButton()).toHaveAttribute('aria-busy', 'true')
    expect(releaseButton()).toHaveTextContent('Звільнити хеш')
    expect(input()).toBeDisabled()
    expect(find()).toBeDisabled()
    expect(find()).toHaveTextContent('Знайти')

    pending.resolve({ txHash: HASH })
    expect(await screen.findByText(FREE)).toBeInTheDocument()
    expect(input()).toBeEnabled()
    expect(find()).toBeEnabled()
  })

  it.each([
    {
      when: 'an API code shows the catalog text',
      error: {
        response: {
          data: { statusCode: 404, code: 'FINANCE_TX_HASH_NOT_CONSUMED', message: 'Not consumed' },
        },
      },
      expected: 'Цей хеш не позначений як використаний',
    },
    { when: 'no code shows the fallback', error: {}, expected: 'Не вдалося звільнити хеш' },
  ])('a refusal: $when; the window and the texts stay', async ({ error, expected }) => {
    releaseOnChainHash.mockRejectedValueOnce(error)
    const { onClose } = await lookUp(claim())
    await user.type(reasonInput(), 'because')
    await user.click(releaseButton())
    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(expected))
    expect(toast.success).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(input()).toHaveValue(HASH)
    expect(reasonInput()).toHaveValue('because')
    expect(within(result()).getByText(WARN_LIVE)).toBeInTheDocument()
    expect(releaseButton()).toBeEnabled()

    releaseOnChainHash.mockResolvedValueOnce({ txHash: HASH })
    await user.click(releaseButton())
    expect(await screen.findByText(FREE)).toBeInTheDocument()
  })

  it('Enter in the hash field looks up, it never releases', async () => {
    await lookUp(claim())
    await user.type(reasonInput(), 'because')
    inspectOnChainHash.mockResolvedValueOnce(claim())
    await user.click(input())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(inspectOnChainHash).toHaveBeenCalledTimes(2))
    expect(releaseOnChainHash).not.toHaveBeenCalled()
  })
})

describe('CheckHashDialog — closing', () => {
  it('a window closed during a release can release again after it is reopened', async () => {
    releaseOnChainHash.mockReturnValueOnce(new Promise(() => {}))
    const { setOpen } = await lookUp(claim())
    await user.type(reasonInput(), 'because')
    await user.click(releaseButton())
    await user.click(screen.getByTestId('check-hash-close-button'))
    setOpen(false)
    setOpen(true)

    inspectOnChainHash.mockResolvedValueOnce(claim())
    await user.type(input(), `${HASH}{Enter}`)
    await screen.findByText(WARN_LIVE)
    releaseOnChainHash.mockResolvedValueOnce({ txHash: HASH })
    await user.type(reasonInput(), 'because')
    await user.click(releaseButton())
    expect(await screen.findByText(FREE)).toBeInTheDocument()
    expect(releaseOnChainHash).toHaveBeenCalledTimes(2)
  })

  it.each([
    {
      by: 'the footer button',
      close: () => user.click(screen.getByTestId('check-hash-close-button')),
    },
    { by: 'Escape', close: () => user.keyboard('{Escape}') },
  ])('$by closes and resets the hash, the result and the reason', async ({ close }) => {
    const { onClose, setOpen } = await lookUp(claim())
    expect(screen.getByTestId('check-hash-close-button')).toHaveTextContent('Закрити')
    await user.type(reasonInput(), 'because')
    await close()
    expect(onClose).toHaveBeenCalledTimes(1)
    setOpen(false)
    setOpen(true)
    expect(input()).toHaveValue('')
    expect(result()).toBeEmptyDOMElement()
    expectNoClaimControls()

    inspectOnChainHash.mockResolvedValueOnce(claim())
    await user.type(input(), `${HASH}{Enter}`)
    expect(await screen.findByText(WARN_LIVE)).toBeInTheDocument()
    expect(reasonInput()).toHaveValue('')
  })

  it('closing removes the format message', async () => {
    const { setOpen } = renderDialog()
    await user.click(find())
    expect(screen.getByText(FORMAT)).toBeInTheDocument()
    await user.click(screen.getByTestId('check-hash-close-button'))
    setOpen(false)
    setOpen(true)
    expect(screen.queryByText(FORMAT)).not.toBeInTheDocument()
  })

  it('an answer that arrives after closing is not shown on the next opening', async () => {
    const late = deferred<unknown>()
    inspectOnChainHash.mockReturnValueOnce(late.promise)
    const { setOpen } = renderDialog()
    await user.type(input(), HASH)
    await user.click(find())
    await user.click(screen.getByTestId('check-hash-close-button'))
    setOpen(false)
    await act(async () => late.resolve(claim()))
    setOpen(true)
    expect(result()).toBeEmptyDOMElement()
    expectNoClaimControls()
  })

  it('without a connection a release fails at once and is never sent later', async () => {
    releaseOnChainHash.mockRejectedValue(new Error('Network Error'))
    await lookUp(claim())
    await user.type(reasonInput(), 'because')
    onlineManager.setOnline(false)
    try {
      await user.click(releaseButton())
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
      const before = releaseOnChainHash.mock.calls.length
      await act(async () => onlineManager.setOnline(true))
      expect(releaseOnChainHash).toHaveBeenCalledTimes(before)
      expect(toast.success).not.toHaveBeenCalled()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('a release that finishes after closing still reports, and the next opening is empty', async () => {
    const pending = deferred<unknown>()
    releaseOnChainHash.mockReturnValueOnce(pending.promise)
    const { setOpen } = await lookUp(claim())
    await user.type(reasonInput(), 'because')
    await user.click(releaseButton())
    await user.click(screen.getByTestId('check-hash-close-button'))
    setOpen(false)
    await act(async () => pending.resolve({ txHash: HASH }))
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Хеш звільнено')
    setOpen(true)
    expect(result()).toBeEmptyDOMElement()
  })
})
