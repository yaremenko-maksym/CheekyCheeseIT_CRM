/**
 * task-648-fix-round-4 (COPY-M-18) — the project half's refusal path.
 *
 * COPY-M-18 names four addresses where the older vocabulary survived round 3's
 * choice of «предложение». Three of them already sat under a Vitest test
 * (`cancel-pending-share.test.tsx`, `OverviewTab.pending-share.test.tsx`); the
 * fourth — this banner — was reachable only from Playwright.
 *
 * That is not the same thing as being covered. The mutation gate runs the UNIT
 * suite and cannot execute an E2E spec at all — the same mechanism
 * `.claude/rules/common/mutation-gate-integration-specs.md` describes for
 * integration specs — so a mutant that emptied this dialog's title would have
 * survived with the Playwright case green. The Playwright case still verifies
 * the real click path in a real browser; this file is what lets the gate see
 * the two strings.
 *
 * `PendingShareApprovalBanner` is exported for this, exactly as `InfoRow` and
 * `ProjectEditFields` in the same 2000-line route file already are: mounting
 * the whole route to read a dialog title would test the router, not the words.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectDetailDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { checkWrite, clearWrites, SERVER_LIMIT_MS, writeKey } from '../project-writes'
import { useProjectWriter } from '../use-project-writer'
import { UnansweredWrite } from '../components/UnansweredWrite'
import { PendingShareApprovalBanner } from '../ProjectApprovalBanners'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }) }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'

// task-i18n-stage3c-pr4: `PendingShareApprovalBanner` now calls `useLingui()`
// — every render needs an `I18nProvider` ancestor (same pattern as
// `contracts-editor-layout.test.tsx`'s SPEC-H-1 fix).
beforeEach(async () => {
  await loadCatalog('uk')
  clearWrites()
  // The approval reads the proposal again before it goes.
  vi.mocked(api.get)
    .mockReset()
    .mockResolvedValue({ data: { pendingSeniorShare: PENDING } })
})

const PROJECT_ID = 'b0000000-0000-4000-8000-000000000001'

const PENDING: NonNullable<ProjectDetailDto['pendingSeniorShare']> = {
  percent: 55,
  effectivePercentAfterApproval: 55,
  approverId: 'a0000000-0000-4000-8000-000000000001',
  approverName: 'Олексій Коваленко',
}

function renderBanner(
  pending: NonNullable<ProjectDetailDto['pendingSeniorShare']> = PENDING,
  currentPercent: number | null = 26,
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const invalidateQueries = vi.spyOn(qc, 'invalidateQueries')
  const utils = render(
    <QueryClientProvider client={qc}>
      <PendingShareApprovalBanner
        projectId={PROJECT_ID}
        currentPercent={currentPercent}
        pending={pending}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { ...utils, invalidateQueries }
}

describe('PendingShareApprovalBanner: the share in force', () => {
  it.each([
    [0, 'uk', '0%'],
    [null, 'uk', 'Невідомо'],
    [null, 'en', 'Unknown'],
  ] as const)('%s in %s', async (percent, locale, text) => {
    await loadCatalog(locale)
    renderBanner(PENDING, percent)
    expect(screen.getByTestId('pending-share-was').textContent).toBe(text)
    expect(screen.getByTestId('pending-share-becomes').textContent).toBe('55%')
  })
})

describe('PendingShareApprovalBanner — the approve toast', () => {
  it.each([
    [{ effectiveSeniorSharePercent: 55 }, 'Частка в проєкті тепер 55%'],
    // The overrides load failed on the server: the approval still succeeded.
    [{ effectiveSeniorSharePercent: null }, 'Пропозицію щодо частки підтверджено'],
  ])('response %j -> "%s"', async (data, text) => {
    vi.mocked(api.post).mockReset().mockResolvedValue({ data })
    vi.mocked(toast.success).mockReset()
    renderBanner()
    await userEvent.setup().click(screen.getByTestId('pending-share-approve-button'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(text))
  })
})

describe('PendingShareApprovalBanner — the refusal path names the proposal', () => {
  beforeEach(() => {
    vi.mocked(api.post).mockReset()
    vi.mocked(toast.success).mockReset()
    vi.mocked(toast.error).mockReset()
  })

  // The percent is not what is being rejected — it stays exactly where it was,
  // which is what the toast's own next clause says one line later. What is
  // rejected is the PROPOSAL to change it, and that is the word every other
  // surface of this feature already uses.
  it('the reject dialog is titled by the object it acts on, not by the number', async () => {
    renderBanner()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('pending-share-reject-button'))

    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Відхилити пропозицію')
    expect(dialog).not.toHaveTextContent('Відхилити новий відсоток')
  })

  it('the success toast says the proposal was rejected, and that the old percent still applies', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: {} })
    renderBanner()
    const user = userEvent.setup()

    await user.click(screen.getByTestId('pending-share-reject-button'))
    await user.type(screen.getByTestId('pending-share-reject-reason'), 'домовилися про 30%')
    await user.click(screen.getByTestId('pending-share-reject-confirm'))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Пропозицію відхилено. Лишається попередня частка, адміністратор побачить причину.',
      ),
    )
    // «Частка» is the thing that did NOT move. Asserted negatively as well as
    // positively so that a future edit cannot quietly reintroduce the second
    // name for one object while keeping this test green on the first clause.
    expect(vi.mocked(toast.success).mock.calls.at(-1)?.[0]).not.toMatch(/^Частку відхилено/)
  })
})

/*
 * task-648-fix-round-4, second pass — what exporting this component actually
 * cost, and why the answer is more tests rather than fewer.
 *
 * The two cases above were written to let the mutation gate see two strings.
 * They did that — and they also dragged the WHOLE component into the gate's
 * coverage set. Before the export, every line of `PendingShareApprovalBanner`
 * was `NoCoverage` (a warning the gate does not fail on, because it cannot
 * execute the Playwright spec that does cover them). After it, thirty mutants
 * inside the same component became `Survived` — an error — without a single
 * line of product code changing. The gate went red on CI run 34099515930 for
 * exactly that reason.
 *
 * That is a real message, not gate noise: this banner is the actionable
 * money-path surface (a senior confirming or refusing a change to their own
 * share), and until now its only executable proof lived in a browser. The
 * honest repair is to make the unit suite exercise what the E2E exercises —
 * which URL is called, with what body, what the operator is told, and what
 * gets refetched afterwards — not to un-export the component and let thirty
 * lines fall back into the silence the gate tolerates.
 *
 * The Playwright case keeps its job (a real click in a real browser against a
 * real API). These cases are what the gate can run.
 */
describe('PendingShareApprovalBanner — approving', () => {
  beforeEach(() => {
    vi.mocked(api.post).mockReset()
    vi.mocked(toast.success).mockReset()
    vi.mocked(toast.error).mockReset()
  })

  it('POSTs to the project approve route and names the value the server confirmed', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { effectiveSeniorSharePercent: 55 } })
    const { invalidateQueries } = renderBanner()
    const user = userEvent.setup()

    await user.click(screen.getByTestId('pending-share-approve-button'))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(`/projects/${PROJECT_ID}/senior-share/approve`),
    )
    // The number comes from the SERVER's resolved answer, never from the
    // proposal the client happened to be holding — the round-1 lesson
    // (COPY-M-3) that this banner's base-share twin also carries.
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Частка в проєкті тепер 55%'))
    // The key of the list is the beginning of the key of this project, so it covers both.
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['projects'] })
  })

  it('maps a 404 to the friendly text and STILL refetches, so a dead banner cannot stay clickable', async () => {
    vi.mocked(api.post).mockRejectedValue({ response: { status: 404 } })
    const { invalidateQueries } = renderBanner()
    const user = userEvent.setup()

    await user.click(screen.getByTestId('pending-share-approve-button'))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Пропозиція недоступна: вона застаріла або адресована не вам. Оновіть сторінку.',
      ),
    )
    // QA-MED-5's lesson, stated as an assertion rather than as a comment:
    // refetch on FAILURE too.
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['projects'] })
  })

  it('names the failed action when the confirmation itself fails', async () => {
    // The approve twin of the reject case below, and needed for the same
    // reason: an error with neither a status nor a message is the only shape
    // that reaches the NAMED fallback. The 404 case above exercises the
    // shared mapping, not this string — which is exactly why the mutation
    // gate could still empty it with every other test green (COPY-L-9's own
    // point: two buttons on this banner can fail, and the house text does not
    // say which one did).
    vi.mocked(api.post).mockRejectedValue({ response: { status: 400, data: {} } })
    renderBanner()
    const user = userEvent.setup()

    await user.click(screen.getByTestId('pending-share-approve-button'))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Не вдалося підтвердити'))
  })

  it('a pending answer keeps the words of its button', async () => {
    vi.mocked(api.post).mockReturnValue(new Promise(() => {}))
    renderBanner()
    const approve = screen.getByTestId('pending-share-approve-button')
    expect(approve).not.toHaveAttribute('aria-busy')
    // Both presses land before the first one is drawn.
    act(() => {
      approve.click()
      approve.click()
    })
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(approve).toHaveAttribute('aria-busy', 'true')
    expect(approve).toHaveTextContent(/^Підтвердити$/)
    expect(approve).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('pending-share-reject-button')).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('labels its own buttons', () => {
    renderBanner()
    expect(screen.getByTestId('pending-share-approve-button')).toHaveTextContent('Підтвердити')
    expect(screen.getByTestId('pending-share-reject-button')).toHaveTextContent('Відхилити')
  })
})

describe('PendingShareApprovalBanner — what the senior compares', () => {
  it.each([
    ['a new share', PENDING, 'Адміністратор пропонує нову частку', '55%'],
    [
      // The number is the SERVER's resolved fallback, never one guessed here.
      'the project share taken away',
      { ...PENDING, percent: null, effectivePercentAfterApproval: 30 },
      'Адміністратор пропонує зняти частку цього проєкту',
      '30%',
    ],
    ['a share of 0%', { ...PENDING, percent: 0 }, 'Адміністратор пропонує нову частку', '0%'],
  ])('%s', (_case, pending, title, becomes) => {
    renderBanner(pending)
    const region = screen.getByRole('region', { name: title })
    expect(region).toHaveTextContent('Діє попередня частка, поки ви не підтвердите нову.')
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Було', 'Стане'])
    expect(screen.getByRole('rowheader')).toHaveTextContent('Частка сеньйора')
    expect(screen.getByTestId('pending-share-was')).toHaveTextContent(/^26%$/)
    expect(screen.getByTestId('pending-share-becomes').textContent).toBe(becomes)
  })
})

describe('PendingShareApprovalBanner — the refusal dialog', () => {
  beforeEach(() => {
    vi.mocked(api.post).mockReset()
    vi.mocked(toast.success).mockReset()
    vi.mocked(toast.error).mockReset()
  })

  it.each(['', '   '])(
    'a press with the reason "%s" sends nothing and says what is missing',
    async (typed) => {
      renderBanner()
      const user = userEvent.setup()
      await user.click(screen.getByTestId('pending-share-reject-button'))
      const field = await screen.findByLabelText('Причина відмови, обов’язково')
      expect(field).toHaveValue('')
      expect(field).not.toHaveAttribute('aria-invalid')
      if (typed) await user.type(field, typed)

      const act = screen.getByTestId('pending-share-reject-confirm')
      expect(act).not.toHaveAttribute('aria-disabled')
      await user.click(act)
      expect(api.post).not.toHaveBeenCalled()
      expect(field).toHaveFocus()
      expect(field).toHaveAttribute('aria-invalid', 'true')
      expect(field).toHaveAccessibleDescription('Вкажіть причину відмови.')

      await user.type(field, 'x')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(field).not.toHaveAttribute('aria-invalid')
    },
  )

  it('the question asked again starts without the old error', async () => {
    renderBanner()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('pending-share-reject-button'))
    await user.click(await screen.findByTestId('pending-share-reject-confirm'))
    expect(screen.getByRole('alert')).toHaveTextContent('Вкажіть причину відмови.')
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await user.click(screen.getByTestId('pending-share-reject-button'))
    await screen.findByRole('alertdialog')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('«Скасувати» closes the dialog without calling anything', async () => {
    renderBanner()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('pending-share-reject-button'))
    await screen.findByRole('alertdialog')

    await user.click(screen.getByRole('button', { name: 'Скасувати' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(api.post).not.toHaveBeenCalled()
  })

  it('POSTs the reason to the reject route, then closes and forgets it', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: {} })
    const { invalidateQueries } = renderBanner()
    const user = userEvent.setup()

    await user.click(screen.getByTestId('pending-share-reject-button'))
    await user.type(await screen.findByTestId('pending-share-reject-reason'), 'домовилися про 30%')
    await user.click(screen.getByTestId('pending-share-reject-confirm'))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(`/projects/${PROJECT_ID}/senior-share/reject`, {
        reason: 'домовилися про 30%',
      }),
    )
    // Closed, and — reopened — empty again. A reason that survives its own
    // submission is the next refusal's pre-filled text, addressed to a
    // different proposal.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await user.click(screen.getByTestId('pending-share-reject-button'))
    expect(await screen.findByTestId('pending-share-reject-reason')).toHaveValue('')

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['projects'] })
  })

  it('a refusal on its way keeps the words of its button', async () => {
    vi.mocked(api.post).mockReturnValue(new Promise(() => {}))
    renderBanner()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('pending-share-reject-button'))
    await user.type(await screen.findByTestId('pending-share-reject-reason'), 'ні')
    const confirm = screen.getByTestId('pending-share-reject-confirm')
    expect(confirm).not.toHaveAttribute('aria-busy')
    // Both presses land before the first one is drawn.
    await act(async () => {
      confirm.click()
      confirm.click()
    })
    expect(confirm).toHaveAttribute('aria-busy', 'true')
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveAttribute('aria-disabled', 'true')
    expect(confirm).toHaveTextContent(/^Відхилити$/)
  })

  it('names the failed action when the refusal itself fails', async () => {
    // Deliberately an error carrying NEITHER a status NOR a message: that is
    // the exact shape COPY-L-9 was about. Anything with a `.message` is
    // reported verbatim by `getApiErrorMessage` and never reaches the
    // fallback, so an `new Error('boom')` here would have asserted nothing.
    vi.mocked(api.post).mockRejectedValue({ response: { status: 400, data: {} } })
    renderBanner()
    const user = userEvent.setup()

    await user.click(screen.getByTestId('pending-share-reject-button'))
    await user.type(await screen.findByTestId('pending-share-reject-reason'), 'ні')
    await user.click(screen.getByTestId('pending-share-reject-confirm'))

    // COPY-L-9: a NAMED fallback. Two buttons on this banner can fail, and
    // the house text does not say which one did.
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Не вдалося відхилити'))
    // The question stays with its reason: the person may try again.
    expect(screen.getByTestId('pending-share-reject-reason')).toHaveValue('ні')
  })
})

describe('PendingShareApprovalBanner, a decision without an answer', () => {
  beforeEach(() => {
    vi.mocked(api.post).mockReset().mockRejectedValue(new Error('Network Error'))
    vi.mocked(toast.error).mockReset()
    vi.mocked(toast.success).mockReset()
  })
  const check = (pendingSeniorShare: unknown) => {
    vi.mocked(api.get).mockResolvedValue({
      data: { pendingSeniorShare, seniorSharePercentOverride: 55 },
    })
    return checkWrite(writeKey('viewer-1', PROJECT_ID))
  }

  it('claims neither success nor failure and holds both buttons', async () => {
    renderBanner()
    const user = userEvent.setup()
    const approve = screen.getByTestId('pending-share-approve-button')
    await user.click(approve)
    await waitFor(() => expect(approve).not.toHaveAttribute('aria-busy'))
    expect(approve).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('pending-share-reject-button')).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    await user.click(approve)
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(await check(PENDING)).toBe('running')
    expect(await check(null)).toBe('saved')
    expect(api.get).toHaveBeenCalledWith(`/projects/${PROJECT_ID}`)
  })

  it('a refusal closes its question and keeps the typed reason for another try', async () => {
    renderBanner()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('pending-share-reject-button'))
    await user.type(await screen.findByTestId('pending-share-reject-reason'), 'ні')
    await user.click(screen.getByTestId('pending-share-reject-confirm'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(toast.success).not.toHaveBeenCalled()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + SERVER_LIMIT_MS)
    expect(await check(null)).toBe('gone')
    vi.mocked(Date.now).mockRestore()
    await user.click(screen.getByTestId('pending-share-reject-button'))
    expect(await screen.findByTestId('pending-share-reject-reason')).toHaveValue('ні')
  })

  it('the question starts with the reason', async () => {
    renderBanner()
    await userEvent.setup().click(screen.getByTestId('pending-share-reject-button'))
    await waitFor(() => expect(screen.getByTestId('pending-share-reject-reason')).toHaveFocus())
  })
})

describe('PendingShareApprovalBanner, an answer that never came', () => {
  type Now = Partial<Pick<ProjectDetailDto, 'pendingSeniorShare' | 'seniorSharePercentOverride'>>
  const NEUTRAL = 'Цієї пропозиції вже немає. Подивіться, яка частка діє зараз.'
  const SAVED = 'Зміни збережено'
  const LOST = 'Зміни не збереглися. Можна спробувати ще раз.'

  function Notice() {
    return <UnansweredWrite writer={useProjectWriter(PROJECT_ID)} />
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    for (const call of [api.post, api.get, toast.success, toast.error, toast.info])
      vi.mocked(call).mockReset()
    vi.mocked(api.post).mockRejectedValue(new Error('Network Error'))
  })
  afterEach(() => void vi.useRealTimers())

  /** Decides without an answer, then asks after the server gave up; what the toasts said. */
  async function decideThenCheck(
    what: 'approve' | 'reject',
    now: Now,
    {
      pending = PENDING,
      wait = SERVER_LIMIT_MS,
      read = 0,
    }: { pending?: Parameters<typeof renderBanner>[0]; wait?: number; read?: number } = {},
  ) {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Notice />
        <PendingShareApprovalBanner projectId={PROJECT_ID} currentPercent={26} pending={pending} />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    vi.mocked(api.get).mockImplementation(async () => {
      vi.setSystemTime(Date.now() + read)
      return { data: { pendingSeniorShare: pending } }
    })
    if (what === 'approve')
      await userEvent.click(screen.getByTestId('pending-share-approve-button'))
    else {
      await userEvent.click(screen.getByTestId('pending-share-reject-button'))
      await userEvent.type(await screen.findByTestId('pending-share-reject-reason'), 'ні')
      await userEvent.click(screen.getByTestId('pending-share-reject-confirm'))
    }
    const ask = await screen.findByRole('button', { name: 'Перевірити' })
    vi.mocked(api.get).mockClear()
    vi.setSystemTime(Date.now() + wait)
    vi.mocked(api.get).mockResolvedValue({
      data: { pendingSeniorShare: null, seniorSharePercentOverride: null, ...now },
    })
    await userEvent.click(ask)
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(`/projects/${PROJECT_ID}`))
    return [toast.success, toast.error, toast.info].flatMap((call) =>
      vi.mocked(call).mock.calls.map(([text]) => text),
    )
  }
  const held = () => screen.queryByTestId('project-write-unanswered') !== null
  const other = { ...PENDING, percent: 20, effectivePercentAfterApproval: 20 }

  it.each<[string, Now, string]>([
    ['approved: the share is the approved one', { seniorSharePercentOverride: 55 }, SAVED],
    ['withdrawn: the share did not change', { seniorSharePercentOverride: 30 }, NEUTRAL],
    [
      'approved, and another one waits already',
      { seniorSharePercentOverride: 55, pendingSeniorShare: other },
      SAVED,
    ],
    ['replaced by another one', { pendingSeniorShare: other }, NEUTRAL],
    ['still open', { pendingSeniorShare: PENDING }, LOST],
  ])('an approval, %s', async (_, now, text) => {
    expect(await decideThenCheck('approve', now)).toEqual([text])
    expect(held()).toBe(false)
  })

  it.each<[string, Now, string]>([
    ['gone', { seniorSharePercentOverride: null }, SAVED],
    ['still there', { seniorSharePercentOverride: 30 }, NEUTRAL],
  ])('an approval to drop the project share: the share is %s', async (_, now, text) => {
    const pending = { ...PENDING, percent: null }
    expect(await decideThenCheck('approve', now, { pending })).toEqual([text])
  })

  it.each<[string, Now, string]>([
    ['the proposal is gone, by whose hand is not known', {}, NEUTRAL],
    ['another one waits', { pendingSeniorShare: other }, NEUTRAL],
    ['the share is the proposed one all the same', { seniorSharePercentOverride: 55 }, NEUTRAL],
    ['still open', { pendingSeniorShare: PENDING }, LOST],
  ])('a refusal, %s', async (_, now, text) => {
    expect(await decideThenCheck('reject', now)).toEqual([text])
    expect(held()).toBe(false)
  })

  it('a slow read before the approval takes nothing from that time', async () => {
    const now = { pendingSeniorShare: other }
    const slow = { read: 40_000, wait: SERVER_LIMIT_MS - 1_000 }
    expect(await decideThenCheck('approve', now, slow)).toEqual([])
    expect(held()).toBe(true)
  })

  it('a late request could still meet the next proposal, so the hold stays until the server gave up', async () => {
    const now = { pendingSeniorShare: other }
    expect(await decideThenCheck('approve', now, { wait: SERVER_LIMIT_MS - 60_000 })).toEqual([])
    expect(held()).toBe(true)
    expect(screen.getByTestId('pending-share-approve-button')).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })
})
