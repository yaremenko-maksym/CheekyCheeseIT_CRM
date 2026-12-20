/**
 * CR2-1 (PR #1593 round 2): a save, move or delete refused with `MANAGER_USER_NOT_EXCLUSIVE`
 * means the board selector's `canWrite` is stale, so the sheet refetches it. Any other failure
 * leaves it alone.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { InterviewDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return { ...real, useNavigate: () => vi.fn() }
})

vi.mock('../RecordingSummarySection', () => ({
  RecordingSummarySection: () => <section data-testid="recordings-section" />,
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: [] }), patch: vi.fn(), delete: vi.fn() },
}))

vi.mock('@/lib/telemetry/errors', async (orig) => ({
  ...(await orig<typeof import('@/lib/telemetry/errors')>()),
  reportClientError: vi.fn(),
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { reportClientError } from '@/lib/telemetry/errors'
import { InterviewDetailSheet } from '../InterviewDetailSheet'

const INTERVIEW = {
  id: '00000000-0000-4000-8000-0000000000c1',
  seniorId: '00000000-0000-4000-8000-0000000000a1',
  seniorName: 'Anna',
  companyName: 'Acme',
  vacancyUrl: null,
  stage: 'SUBMITTED',
  position: 0,
} as unknown as InterviewDto

const SENIORS_KEY = ['interviews', 'seniors']
const BOARD_KEY = ['interviews', INTERVIEW.seniorId]
const OTHER_BOARD_KEY = ['interviews', 'another-senior']

const refusal = (code: string) => ({
  response: { data: { statusCode: 403, code, message: 'refused' } },
})

const FILLED = {
  ...INTERVIEW,
  vacancyUrl: 'https://jobs.example/acme',
  notesDomain: 'domain',
  notesTechStack: 'stack',
  notesTeamSize: 'team',
  notesBenefits: 'benefits',
  notesPaymentType: 'payment',
  notesSalaryReview: 'review',
  notesCorpTech: 'corp',
  notesGeneral: 'general',
} as unknown as InterviewDto

function renderSheet(interview: InterviewDto = INTERVIEW, onClose = vi.fn()) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  for (const key of [SENIORS_KEY, BOARD_KEY, OTHER_BOARD_KEY]) qc.setQueryData(key, [])
  render(
    <QueryClientProvider client={qc}>
      <InterviewDetailSheet
        interview={interview}
        open
        onClose={onClose}
        onSaved={vi.fn()}
        onDeleted={vi.fn()}
        canDelete
        canMove
        canMoveTerminal
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  /** The cache state, not the call: a prefix key would also hit the selector. */
  return (key: string[]) => qc.getQueryState(key)?.isInvalidated
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.delete).mockReset()
  vi.mocked(reportClientError).mockClear()
  vi.mocked(toast.error).mockClear()
  vi.mocked(toast.success).mockClear()
})

describe('InterviewDetailSheet — a refused write', () => {
  it('a refused save refetches the board selector', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('MANAGER_USER_NOT_EXCLUSIVE'))
    const isStale = renderSheet()
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(isStale(SENIORS_KEY)).toBe(true))
  })

  it('a refused move refetches the board selector', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('MANAGER_USER_NOT_EXCLUSIVE'))
    const isStale = renderSheet()
    const user = userEvent.setup()
    await screen.findByDisplayValue('Acme')
    await user.click(screen.getByRole('button', { name: 'Відмова' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.patch).mock.calls[0]?.[0]).toBe(`/interviews/${INTERVIEW.id}/move`)
    await waitFor(() => expect(isStale(SENIORS_KEY)).toBe(true))
  })

  it('a refused pre-move save refetches the board selector and does not move', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('MANAGER_USER_NOT_EXCLUSIVE'))
    const isStale = renderSheet()
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Відмова' }))
    await waitFor(() => expect(isStale(SENIORS_KEY)).toBe(true))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(api.patch).mock.calls[0]?.[0]).toBe(`/interviews/${INTERVIEW.id}`)
    expect(reportClientError).not.toHaveBeenCalled()
  })

  it('a failed pre-move save that is not a refusal reports, sends no move, leaves the selector alone', async () => {
    const boom = new Error('boom')
    vi.mocked(api.patch).mockRejectedValueOnce(boom)
    const isStale = renderSheet()
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Відмова' }))
    await waitFor(() =>
      expect(reportClientError).toHaveBeenCalledWith('Pre-move save failed: boom', {
        stack: boom.stack,
      }),
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(api.patch).mock.calls[0]?.[0]).toBe(`/interviews/${INTERVIEW.id}`)
    expect(isStale(BOARD_KEY)).toBe(true)
    expect(isStale(SENIORS_KEY)).toBe(false)
    expect(isStale(OTHER_BOARD_KEY)).toBe(false)
  })

  it('an accepted pre-move save sends the edited card, then moves', async () => {
    vi.mocked(api.patch).mockResolvedValue({ data: FILLED })
    renderSheet(FILLED)
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs ')
    await user.click(screen.getByRole('button', { name: 'Відмова' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.patch).mock.calls[0]).toEqual([
      `/interviews/${INTERVIEW.id}`,
      {
        companyName: 'Acme Labs',
        vacancyUrl: 'https://jobs.example/acme',
        notesDomain: 'domain',
        notesTechStack: 'stack',
        notesTeamSize: 'team',
        notesBenefits: 'benefits',
        notesPaymentType: 'payment',
        notesSalaryReview: 'review',
        notesCorpTech: 'corp',
        notesGeneral: 'general',
      },
    ])
    expect(vi.mocked(api.patch).mock.calls[1]?.[0]).toBe(`/interviews/${INTERVIEW.id}/move`)
  })

  it('a refused delete refetches the board selector', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce(refusal('MANAGER_USER_NOT_EXCLUSIVE'))
    const isStale = renderSheet()
    const user = userEvent.setup()
    await screen.findByDisplayValue('Acme')
    await user.click(screen.getByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByTestId('confirm-delete-dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Видалити' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(isStale(SENIORS_KEY)).toBe(true))
  })

  it('another refusal does not touch the selector', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    const isStale = renderSheet()
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Зберегти' })).toBeEnabled())
    expect(isStale(BOARD_KEY)).toBe(true)
    expect(isStale(SENIORS_KEY)).toBe(false)
    expect(isStale(OTHER_BOARD_KEY)).toBe(false)
  })
})

describe('InterviewDetailSheet — a failed move tells the user', () => {
  it('a refused move shows the localized text of the code', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    renderSheet()
    const user = userEvent.setup()
    await screen.findByDisplayValue('Acme')
    await user.click(screen.getByRole('button', { name: 'Відмова' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith('Співбесіду не знайдено. Оновіть сторінку.')
  })

  it('a failed save before the move shows the error instead of doing nothing', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce({ isAxiosError: true, message: 'Network Error' })
    renderSheet()
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Відмова' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith(
      'Немає зв’язку із сервером. Перевірте підключення до інтернету і спробуйте ще раз.',
    )
    expect(api.patch).toHaveBeenCalledTimes(1)
  })
})

describe('InterviewDetailSheet — a failed save or delete tells the user', () => {
  const NOT_FOUND = [['Співбесіду не знайдено. Оновіть сторінку.']]

  it('a refused save shows one error, refetches the list and keeps the typed text', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    const onClose = vi.fn()
    const isStale = renderSheet(INTERVIEW, onClose)
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual(NOT_FOUND))
    expect(isStale(BOARD_KEY)).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('Acme Labs')).toBeInTheDocument()
  })

  async function confirmDelete(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByTestId('confirm-delete-dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Видалити' }))
  }

  it('a delete that fails for another reason leaves the confirmation open', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce({ isAxiosError: true, message: 'Network Error' })
    const onClose = vi.fn()
    const isStale = renderSheet(INTERVIEW, onClose)
    await confirmDelete(userEvent.setup())
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(isStale(BOARD_KEY)).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('confirm-delete-dialog')).toBeInTheDocument()
  })

  it('a delete of an already deleted interview closes the confirmation and the sheet', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    const onClose = vi.fn()
    const isStale = renderSheet(INTERVIEW, onClose)
    await confirmDelete(userEvent.setup())
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(vi.mocked(toast.error).mock.calls).toEqual(NOT_FOUND)
    expect(isStale(BOARD_KEY)).toBe(true)
    await waitFor(() =>
      expect(screen.queryByTestId('confirm-delete-dialog')).not.toBeInTheDocument(),
    )
  })

  it('a delete of an already deleted interview keeps the sheet while it holds typed text', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    const onClose = vi.fn()
    renderSheet(INTERVIEW, onClose)
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await confirmDelete(user)
    await waitFor(() =>
      expect(screen.queryByTestId('confirm-delete-dialog')).not.toBeInTheDocument(),
    )
    expect(vi.mocked(toast.error).mock.calls).toEqual(NOT_FOUND)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('Acme Labs')).toBeInTheDocument()
  })

  it.each([
    ['a move of a deleted interview refetches the board and closes the sheet', '', 1],
    ['a failed save before the move refetches the board and keeps the typed text', ' Labs', 0],
  ])('%s', async (_name, typed, closed) => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    const onClose = vi.fn()
    const isStale = renderSheet(INTERVIEW, onClose)
    const user = userEvent.setup()
    const company = await screen.findByDisplayValue('Acme')
    if (typed) await user.type(company, typed)
    await user.click(screen.getByRole('button', { name: 'Відмова' }))
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual(NOT_FOUND))
    expect(isStale(BOARD_KEY)).toBe(true)
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(closed)
  })

  it('a plain save after a failed save-and-close does not close the sheet', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    vi.mocked(api.patch).mockResolvedValueOnce({ data: INTERVIEW })
    const onClose = vi.fn()
    renderSheet(INTERVIEW, onClose)
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await user.keyboard('{Escape}')
    const confirm = await screen.findByTestId('confirm-unsaved-dialog')
    await user.click(within(confirm).getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await user.click(await screen.findByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('InterviewDetailSheet — client-side checks are localized', () => {
  it.each([
    ['a too long company', 'Acme', 'a'.repeat(256), 'Один із текстів задовгий — скоротіть його'],
    ['no company', 'Acme', '', 'Вкажіть назву компанії'],
    [
      'a broken link',
      'https://jobs.example/acme',
      'nope',
      'Введіть повне посилання, яке починається з https://',
    ],
    ['a too long note', 'stack', 'a'.repeat(501), 'Один із текстів задовгий — скоротіть його'],
  ])('%s', async (_name, shown, value, text) => {
    renderSheet(FILLED)
    const input = await screen.findByDisplayValue(shown)
    fireEvent.change(input, { target: { value } })
    fireEvent.blur(input)
    expect(await screen.findByText(text)).toBeInTheDocument()
  })
})
