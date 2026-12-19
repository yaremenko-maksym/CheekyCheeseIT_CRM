/**
 * CR2-1 (PR #1593 round 2): a save, move or delete refused with `MANAGER_USER_NOT_EXCLUSIVE`
 * means the board selector's `canWrite` is stale, so the sheet refetches it. Any other failure
 * leaves it alone.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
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

const SENIORS_KEY = { queryKey: ['interviews', 'seniors'] }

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

function renderSheet(interview: InterviewDto = INTERVIEW) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  render(
    <QueryClientProvider client={qc}>
      <InterviewDetailSheet
        interview={interview}
        open
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onDeleted={vi.fn()}
        canDelete
        canMove
        canMoveTerminal
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return invalidate
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.delete).mockReset()
  vi.mocked(reportClientError).mockClear()
  vi.mocked(toast.error).mockClear()
})

describe('InterviewDetailSheet — a refused write', () => {
  it('a refused save refetches the board selector', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('MANAGER_USER_NOT_EXCLUSIVE'))
    const invalidate = renderSheet()
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(SENIORS_KEY))
  })

  it('a refused move refetches the board selector', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('MANAGER_USER_NOT_EXCLUSIVE'))
    const invalidate = renderSheet()
    const user = userEvent.setup()
    await screen.findByDisplayValue('Acme')
    await user.click(screen.getByRole('button', { name: 'Відмова' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.patch).mock.calls[0]?.[0]).toBe(`/interviews/${INTERVIEW.id}/move`)
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(SENIORS_KEY))
  })

  it('a refused pre-move save refetches the board selector and does not move', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('MANAGER_USER_NOT_EXCLUSIVE'))
    const invalidate = renderSheet()
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Відмова' }))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(SENIORS_KEY))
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
    const invalidate = renderSheet()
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
    expect(invalidate).not.toHaveBeenCalledWith(SENIORS_KEY)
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
    const invalidate = renderSheet()
    const user = userEvent.setup()
    await screen.findByDisplayValue('Acme')
    await user.click(screen.getByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByTestId('confirm-delete-dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Видалити' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(SENIORS_KEY))
  })

  it('another refusal does not touch the selector', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    const invalidate = renderSheet()
    const user = userEvent.setup()
    await user.type(await screen.findByDisplayValue('Acme'), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Зберегти' })).toBeEnabled())
    expect(invalidate).not.toHaveBeenCalledWith(SENIORS_KEY)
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
