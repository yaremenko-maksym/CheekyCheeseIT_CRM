/** «Чому приховати?» (§5.9): the reason, the scope, the undo and every way the write can fail. */
import type { ReactNode } from 'react'
import { i18n } from '@lingui/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/axios'
import type { QueueScopeSignature } from '@/hooks/use-job-queue'
import { undoToast } from '@/lib/undo-toast'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { HideButton, HideQuestion, type HideTarget } from '../HideQuestion'
import { JOB_QUEUE_TOAST } from '../write-notices'
import { cardFixture, OPP } from './card-fixtures'

vi.mock('@/lib/axios', () => ({ api: { post: vi.fn(), get: vi.fn() } }))
vi.mock('@/lib/undo-toast', () => ({ undoToast: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

const post = vi.mocked(api.post)
const get = vi.mocked(api.get)

const TEAM = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const HR: QueueScopeSignature = { actorId: 'actor', role: 'HR', teamId: TEAM }
const ADMIN: QueueScopeSignature = { actorId: 'admin', role: 'ADMIN', teamId: null }
const DISMISS = `/job-queue/${OPP}/dismiss`
const UNDO = `/job-queue/${OPP}/undo`
const CONFLICT_TEXT = 'Дані змінилися, картка оновлюється сама. Перевірте її й повторіть.'
const UNKNOWN_TEXT =
  'Сервер не відповів, тож невідомо, чи дію виконано. Перевірте оновлені дані, перш ніж повторити.'

const httpError = (status: number, code = 'X') => ({
  isAxiosError: true,
  response: { status, data: { statusCode: status, code, message: code } },
})
const answer = (version: number, scope: 'TEAM' | 'STUDIO' = 'TEAM', hidden = true) => ({
  data: { opportunityId: OPP, scope, reason: 'SPAM', hidden, version },
})
const sent = (path: string) =>
  post.mock.calls.filter(([url]) => url === path).map(([, body]) => body as Record<string, unknown>)

let client: QueryClient
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>
    <I18nTestProvider>{children}</I18nTestProvider>
  </QueryClientProvider>
)

/** The question of a card whose dismissal is `null` unless told otherwise. */
function ask(target: Partial<HideTarget> = { dismissal: null }, scope = HR) {
  const onClose = vi.fn()
  const onHidden = vi.fn()
  const props = { scope, onClose, onHidden }
  const view = render(<HideQuestion {...props} target={{ opportunityId: OPP, ...target }} />, {
    wrapper,
  })
  return {
    onClose,
    onHidden,
    unmount: view.unmount,
    show: (next: HideTarget | null) => view.rerender(<HideQuestion {...props} target={next} />),
  }
}
const actButton = () => screen.getByTestId('job-queue-hide-act')
const undoOf = (n = -1) => vi.mocked(undoToast).mock.calls.at(n)![0]
/** The undo toast's own button, as the toast would run it. */
const runUndo = () => act(() => undoOf().undo().catch(undoOf().onError))

beforeEach(async () => {
  post.mockReset()
  get.mockReset()
  vi.mocked(undoToast).mockReset()
  vi.mocked(toast.error).mockReset()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await loadCatalog('uk')
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('the question', () => {
  it('with nothing of its own to close around it closes after the hide', async () => {
    post.mockResolvedValue(answer(1))
    const onClose = vi.fn()
    render(
      <HideQuestion
        scope={HR}
        target={{ opportunityId: OPP, dismissal: null }}
        onClose={onClose}
      />,
      {
        wrapper,
      },
    )
    fireEvent.click(actButton())
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('names the scope and offers the three fixed reasons, the first one chosen', () => {
    ask()
    const dialog = screen.getByRole('alertdialog', { name: 'Чому приховати?' })
    expect(dialog).toHaveAccessibleDescription('Буде приховано для вашої команди')
    expect(screen.getByRole('radiogroup', { name: 'Чому приховати?' })).toBeInTheDocument()
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    for (const name of ['Нерелевантна', 'Спам', 'Мертве посилання']) {
      expect(screen.getByRole('radio', { name })).toBeInTheDocument()
    }
    expect(screen.getByRole('radio', { name: 'Нерелевантна' })).toBeChecked()
  })

  it('without a target there is no question', () => {
    const view = ask()
    view.show(null)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('«Скасувати» and Escape close it with no request, and the next question starts anew', async () => {
    const { onClose, show } = ask()
    await userEvent.click(screen.getByRole('radio', { name: 'Спам' }))
    await userEvent.click(screen.getByTestId('job-queue-hide-back'))
    expect(onClose).toHaveBeenCalledTimes(1)
    show(null)
    show({ opportunityId: OPP, dismissal: null })
    expect(screen.getByRole('radio', { name: 'Нерелевантна' })).toBeChecked()
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    ['HR of a team', HR, 'TEAM', 'Буде приховано для вашої команди'],
    ['HR of several teams', { ...HR, teamId: null }, 'TEAM', 'Буде приховано для вашої команди'],
    ['ADMIN on one team', { ...ADMIN, teamId: TEAM }, 'TEAM', 'Буде приховано для вашої команди'],
    ['ADMIN on the studio', ADMIN, 'STUDIO', 'Буде приховано для всієї студії'],
  ] as const)('%s hides for that scope only', async (_name, scope, kind, text) => {
    post.mockResolvedValueOnce(answer(1, kind))
    ask({ dismissal: null }, scope)
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(text)
    await userEvent.click(screen.getByRole('radio', { name: 'Мертве посилання' }))
    await userEvent.click(actButton())
    await waitFor(() => expect(sent(DISMISS)).toHaveLength(1))
    expect(sent(DISMISS)[0]).toMatchObject({ scope: kind, reason: 'DEAD_LINK' })
    expect(sent(DISMISS)[0]!.teamId).toBe(scope.teamId ?? undefined)
    expect(sent(DISMISS)[0]).not.toHaveProperty('fromRow')
  })
})

describe('a hide', () => {
  it('waits for the answer with its label, sends once, then closes and offers the undo', async () => {
    let settle!: (value: unknown) => void
    post.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)))
    const { onClose, onHidden } = ask()
    // the second press comes before the button can show that it waits
    act(() => {
      actButton().click()
      actButton().click()
    })
    await waitFor(() => expect(actButton()).toHaveAttribute('aria-busy', 'true'))
    expect(actButton()).toHaveTextContent('Приховати')
    fireEvent.click(actButton())
    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    expect(undoToast).not.toHaveBeenCalled()
    await act(async () => settle(answer(2)))
    await waitFor(() => expect(onHidden).toHaveBeenCalledTimes(1))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(sent(DISMISS)).toHaveLength(1)
    expect(i18n._(undoOf().message)).toBe('Вакансію приховано')
    // a card that says it was never hidden needs no read and no version
    expect(sent(DISMISS)[0]).not.toHaveProperty('expectedVersion')
    expect(get).not.toHaveBeenCalled()
  })

  it('can be sent again after a failure', async () => {
    post.mockRejectedValueOnce(httpError(400)).mockResolvedValueOnce(answer(1))
    const { onClose, onHidden } = ask()
    await userEvent.click(actButton())
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося приховати вакансію. Спробуйте ще раз.',
        JOB_QUEUE_TOAST,
      ),
    )
    expect(onClose).not.toHaveBeenCalled()
    expect(undoToast).not.toHaveBeenCalled()
    await waitFor(() => expect(actButton()).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(actButton())
    await waitFor(() => expect(onHidden).toHaveBeenCalledTimes(1))
    expect(sent(DISMISS)).toHaveLength(2)
  })

  it('without a connection nothing is sent, now or later', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { onClose } = ask()
    await userEvent.click(actButton())
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Немає з’єднання. Нічого не надіслано.',
        JOB_QUEUE_TOAST,
      ),
    )
    online.mockReturnValue(true)
    act(() => void window.dispatchEvent(new Event('online')))
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(post).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('no answer is told as unknown, and the same press repeats it under the same key', async () => {
    post
      .mockRejectedValueOnce(Object.assign(new Error('Network Error'), { isAxiosError: true }))
      .mockResolvedValueOnce(answer(1))
    ask()
    await userEvent.click(actButton())
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(UNKNOWN_TEXT, JOB_QUEUE_TOAST))
    await waitFor(() => expect(actButton()).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(actButton())
    await waitFor(() => expect(sent(DISMISS)).toHaveLength(2))
    expect(sent(DISMISS)[1]!.idempotencyKey).toBe(sent(DISMISS)[0]!.idempotencyKey)
  })

  it('a conflict shows the conflict text and keeps the question', async () => {
    post.mockRejectedValueOnce(httpError(409, 'JOB_QUEUE_VERSION_CONFLICT'))
    const { onClose } = ask()
    await userEvent.click(actButton())
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CONFLICT_TEXT, JOB_QUEUE_TOAST))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a lost card says so itself; a row has nobody else to say it', async () => {
    post.mockRejectedValue(httpError(404, 'JOB_OPPORTUNITY_NOT_FOUND'))
    const card = ask()
    await userEvent.click(actButton())
    await waitFor(() => expect(card.onClose).toHaveBeenCalledTimes(1))
    expect(card.onHidden).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    card.unmount()
    get.mockRejectedValue(httpError(404, 'JOB_OPPORTUNITY_NOT_FOUND'))
    const row = ask({ dismissal: undefined })
    await userEvent.click(actButton())
    await waitFor(() => expect(row.onClose).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Цю вакансію не знайдено')
  })

  it('an answer that comes to another account says and offers nothing', async () => {
    client.setQueryData(['auth', 'me'], { id: HR.actorId })
    let settle!: (value: unknown) => void
    post.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)))
    const { onHidden } = ask()
    await userEvent.click(actButton())
    client.setQueryData(['auth', 'me'], { id: 'someone-else' })
    await act(async () => settle(answer(1)))
    await waitFor(() => expect(actButton()).not.toHaveAttribute('aria-disabled'))
    expect(undoToast).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(onHidden).not.toHaveBeenCalled()
    // and a press under the other account sends nothing
    await userEvent.click(actButton())
    expect(post).toHaveBeenCalledTimes(1)
  })
})

describe('the version', () => {
  it('of the card is sent, when it is of the same scope', async () => {
    post.mockResolvedValueOnce(answer(3))
    ask({ dismissal: { scope: 'TEAM', version: 2 } })
    await userEvent.click(actButton())
    await waitFor(() => expect(sent(DISMISS)).toHaveLength(1))
    expect(sent(DISMISS)[0]).toMatchObject({ expectedVersion: 2 })
    expect(get).not.toHaveBeenCalled()
  })

  it('of another scope is never sent', async () => {
    post.mockResolvedValueOnce(answer(1, 'STUDIO'))
    ask({ dismissal: { scope: 'TEAM', version: 5 } }, ADMIN)
    await userEvent.click(actButton())
    await waitFor(() => expect(sent(DISMISS)).toHaveLength(1))
    expect(sent(DISMISS)[0]).not.toHaveProperty('expectedVersion')
  })

  it('a row does not have it, so the card is read first', async () => {
    get.mockResolvedValueOnce({ data: cardFixture({ dismissal: { scope: 'TEAM', version: 4 } }) })
    post.mockResolvedValueOnce(answer(5))
    ask({ dismissal: undefined })
    await userEvent.click(actButton())
    await waitFor(() => expect(sent(DISMISS)).toHaveLength(1))
    expect(get).toHaveBeenCalledExactlyOnceWith(`/job-queue/${OPP}`, { params: { teamId: TEAM } })
    expect(sent(DISMISS)[0]).toMatchObject({ expectedVersion: 4 })
    expect(sent(DISMISS)[0]).not.toHaveProperty('fromRow')
  })

  it.each([
    ['another scope', { scope: 'STUDIO' as const, version: 4 }],
    ['none', null],
  ])('a row whose card has a dismissal of %s is hidden with no version', async (_n, dismissal) => {
    get.mockResolvedValueOnce({ data: cardFixture({ dismissal }) })
    post.mockResolvedValueOnce(answer(1))
    ask({ dismissal: undefined })
    await userEvent.click(actButton())
    await waitFor(() => expect(sent(DISMISS)).toHaveLength(1))
    expect(sent(DISMISS)[0]).not.toHaveProperty('expectedVersion')
  })

  it('a row whose card cannot be read is not hidden, and that is a failure, not an unknown', async () => {
    get.mockRejectedValueOnce(httpError(503))
    ask({ dismissal: undefined })
    await userEvent.click(actButton())
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося приховати вакансію. Спробуйте ще раз.',
        JOB_QUEUE_TOAST,
      ),
    )
    expect(post).not.toHaveBeenCalled()
  })

  it('this session wrote last wins over the one the card was read with, past the question', async () => {
    post.mockResolvedValueOnce(answer(3))
    const first = ask({ dismissal: { scope: 'TEAM', version: 2 } })
    await userEvent.click(actButton())
    await waitFor(() => expect(undoToast).toHaveBeenCalled())
    first.unmount()
    post.mockResolvedValueOnce(answer(4, 'TEAM', false))
    await runUndo()
    post.mockResolvedValueOnce(answer(5))
    ask({ dismissal: { scope: 'TEAM', version: 2 } })
    await userEvent.click(actButton())
    await waitFor(() => expect(sent(DISMISS)).toHaveLength(2))
    expect(sent(DISMISS)[1]).toMatchObject({ expectedVersion: 4 })
  })
})

describe('the undo', () => {
  const hidden = async () => {
    post.mockResolvedValueOnce(answer(2))
    const view = ask()
    await userEvent.click(actButton())
    await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(1))
    // a hide closes the card, so the undo outlives its question
    view.unmount()
  }

  it('restores the vacancy in the same scope at the version of the hide', async () => {
    await hidden()
    post.mockResolvedValueOnce(answer(3, 'TEAM', false))
    await runUndo()
    expect(sent(UNDO)).toHaveLength(1)
    expect(sent(UNDO)[0]).toMatchObject({ teamId: TEAM, scope: 'TEAM', expectedVersion: 2 })
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([
    ['a change in between', httpError(409, 'JOB_QUEUE_VERSION_CONFLICT'), CONFLICT_TEXT],
    ['a refusal', httpError(400), 'Не вдалося повернути вакансію. Спробуйте ще раз.'],
    ['no answer', httpError(500), UNKNOWN_TEXT],
  ])('%s is told, never silently applied', async (_name, error, text) => {
    await hidden()
    post.mockRejectedValueOnce(error)
    await runUndo()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(text, JOB_QUEUE_TOAST)
  })
})

describe('«Приховати» of the card', () => {
  it('asks, and gives the focus back when the actor changes their mind', async () => {
    const onHidden = vi.fn()
    render(
      <HideButton
        scope={HR}
        target={{ opportunityId: OPP, dismissal: null }}
        onHidden={onHidden}
      />,
      { wrapper },
    )
    const button = screen.getByRole('button', { name: 'Приховати' })
    expect(button).toHaveAttribute('aria-haspopup', 'dialog')
    await userEvent.click(button)
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(button).toHaveFocus()
    post.mockResolvedValueOnce(answer(1))
    await userEvent.click(button)
    await userEvent.click(actButton())
    await waitFor(() => expect(onHidden).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })
})
