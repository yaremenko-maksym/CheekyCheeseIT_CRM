/**
 * CR2-1 (PR #1593 round 2): a save or delete refused with `MANAGER_USER_NOT_EXCLUSIVE` means the
 * board selector's `canWrite` is stale, so the sheet refetches it. Any other failure leaves it
 * alone. Every failure refetches the page's one board key and tells the user. Moves left the sheet
 * in the interviews redesign (the page owns them), so their cases live in the page tests.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { InterviewDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => 'desktop' }))

vi.mock('../RecordingSummarySection', () => ({
  RecordingSummarySection: () => <section data-testid="recordings-section" />,
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: [] }), patch: vi.fn(), delete: vi.fn() },
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { InterviewDetailSheet } from '../InterviewDetailSheet'

const INTERVIEW = {
  id: '00000000-0000-4000-8000-0000000000c1',
  seniorId: '00000000-0000-4000-8000-0000000000a1',
  seniorName: 'Anna',
  companyName: 'Acme',
  vacancyUrl: null,
  stage: 'SUBMITTED',
  position: 0,
  createdAt: '2026-11-14T10:00:00.000Z',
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
        boardQueryKey={BOARD_KEY}
        presentation="sheet"
        onClose={onClose}
        onStageClick={vi.fn()}
        showSenior
        canEdit
        canMove
        canDelete
        canViewRecordings
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  /** The cache state, not the call: a prefix key would also hit the selector. */
  return (key: string[]) => qc.getQueryState(key)?.isInvalidated
}

async function openEdit(user: ReturnType<typeof userEvent.setup>, shown = 'Acme') {
  await user.click(await screen.findByRole('button', { name: 'Редагувати' }))
  return screen.findByDisplayValue(shown)
}

async function confirmDelete(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Видалити співбесіду' }))
  const dialog = await screen.findByTestId('confirm-delete-dialog')
  await user.click(within(dialog).getByRole('button', { name: 'Видалити' }))
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.delete).mockReset()
  vi.mocked(toast.error).mockClear()
  vi.mocked(toast.success).mockClear()
})

describe('InterviewDetailSheet — a refused write', () => {
  it('a refused save refetches the board selector', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('MANAGER_USER_NOT_EXCLUSIVE'))
    const isStale = renderSheet()
    const user = userEvent.setup()
    await user.type(await openEdit(user), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(isStale(SENIORS_KEY)).toBe(true))
  })

  it('a refused delete refetches the board selector', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce(refusal('MANAGER_USER_NOT_EXCLUSIVE'))
    const isStale = renderSheet()
    await confirmDelete(userEvent.setup())
    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(isStale(SENIORS_KEY)).toBe(true))
  })

  it('another refusal does not touch the selector', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    const isStale = renderSheet()
    const user = userEvent.setup()
    await user.type(await openEdit(user), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Зберегти' })).toBeEnabled())
    expect(isStale(BOARD_KEY)).toBe(true)
    expect(isStale(SENIORS_KEY)).toBe(false)
    // the same card is also on «усі» or on its senior's own board
    expect(isStale(OTHER_BOARD_KEY)).toBe(true)
  })
})

describe('InterviewDetailSheet — a failed save or delete tells the user', () => {
  const NOT_FOUND = [['Співбесіду не знайдено. Оновіть сторінку.']]

  it('a refused save shows one error, refetches the list and keeps the typed text', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    const onClose = vi.fn()
    const isStale = renderSheet(INTERVIEW, onClose)
    const user = userEvent.setup()
    await user.type(await openEdit(user), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual(NOT_FOUND))
    expect(isStale(BOARD_KEY)).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('Acme Labs')).toBeInTheDocument()
  })

  it('a delete that fails for another reason leaves the confirmation open', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce({ isAxiosError: true, message: 'Network Error' })
    const onClose = vi.fn()
    const isStale = renderSheet(INTERVIEW, onClose)
    await confirmDelete(userEvent.setup())
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith(
      'Немає зв’язку із сервером. Перевірте підключення до інтернету і спробуйте ще раз.',
    )
    expect(isStale(BOARD_KEY)).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('confirm-delete-dialog')).toBeInTheDocument()
  })

  it('a delete of an already deleted interview closes the sheet', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    const onClose = vi.fn()
    const isStale = renderSheet(INTERVIEW, onClose)
    await confirmDelete(userEvent.setup())
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(vi.mocked(toast.error).mock.calls).toEqual(NOT_FOUND)
    expect(isStale(BOARD_KEY)).toBe(true)
  })

  it('a plain save after a failed save-and-close does not close the sheet', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(refusal('INTERVIEW_NOT_FOUND'))
    vi.mocked(api.patch).mockResolvedValueOnce({ data: INTERVIEW })
    const onClose = vi.fn()
    renderSheet(INTERVIEW, onClose)
    const user = userEvent.setup()
    await user.type(await openEdit(user), ' Labs')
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
    const input = await openEdit(userEvent.setup(), shown)
    fireEvent.change(input, { target: { value } })
    fireEvent.blur(input)
    expect(await screen.findByText(text)).toBeInTheDocument()
  })
})
