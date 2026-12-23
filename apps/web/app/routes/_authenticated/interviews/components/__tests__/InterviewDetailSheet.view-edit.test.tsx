/**
 * Interviews redesign stage B: the detail opens as the read view; «Редагувати» switches to the
 * edit form; a successful Save writes the card into the board and returns to the read view with
 * the form clean. The harness reads the card from the board query, as the page does.
 */
import { createRef } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import type { InterviewDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => 'desktop' }))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: [] }), patch: vi.fn(), delete: vi.fn() },
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import {
  InterviewDetailSheet,
  type InterviewDetailSheetProps,
  type LeaveInterviewDetail,
} from '../InterviewDetailSheet'

const INTERVIEW = {
  id: '00000000-0000-4000-8000-0000000000c1',
  seniorId: '00000000-0000-4000-8000-0000000000a1',
  seniorName: 'Anna',
  hrName: null,
  companyName: 'Acme',
  vacancyUrl: 'https://jobs.example/acme',
  callUrl: null,
  notesDomain: null,
  notesTechStack: 'Go',
  notesTeamSize: null,
  notesBenefits: null,
  notesPaymentType: null,
  notesSalaryReview: null,
  notesCorpTech: null,
  notesGeneral: null,
  stage: 'TECH_INTERVIEW',
  position: 0,
  createdAt: '2026-11-14T10:00:00.000Z',
} as unknown as InterviewDto

const BOARD_KEY = ['interviews', INTERVIEW.seniorId]
const SENIORS_KEY = ['interviews', 'seniors']
const BOARDS = { queryKey: ['interviews'], predicate: expect.any(Function) }

type Options = Partial<Omit<InterviewDetailSheetProps, 'interview' | 'boardQueryKey'>>

function Board(props: Required<Options>) {
  // Never settles: an invalidation refetches without replacing what the cache holds.
  const { data } = useQuery<InterviewDto[]>({
    queryKey: BOARD_KEY,
    queryFn: () => new Promise(() => {}),
    staleTime: Infinity,
  })
  const card = data?.find((c) => c.id === INTERVIEW.id)
  return card ? (
    <InterviewDetailSheet interview={card} boardQueryKey={BOARD_KEY} {...props} />
  ) : null
}

function setup(options: Options = {}) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  qc.setQueryData(BOARD_KEY, [INTERVIEW])
  qc.setQueryData(SENIORS_KEY, [])
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  const props: Required<Options> = {
    presentation: 'sheet',
    onClose: vi.fn(),
    onStageClick: vi.fn(),
    showSenior: true,
    canEdit: true,
    canMove: true,
    canDelete: true,
    canViewRecordings: false,
    leaveRef: null,
    gone: false,
    ...options,
  }
  const view = render(
    <QueryClientProvider client={qc}>
      <Board {...props} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  const rerender = (next: Options) =>
    view.rerender(
      <QueryClientProvider client={qc}>
        <Board {...props} {...next} />
      </QueryClientProvider>,
    )
  return { qc, props, invalidate, rerender, user: userEvent.setup() }
}

async function openEdit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Редагувати' }))
  return screen.findByDisplayValue('Acme')
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.delete).mockReset()
  vi.mocked(toast.error).mockClear()
  vi.mocked(toast.success).mockClear()
})

describe('InterviewDetailSheet — read view first', () => {
  it('opens on the read view; «Редагувати» shows the form', async () => {
    const { user } = setup()
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Acme')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Зберегти' })).not.toBeInTheDocument()
    await openEdit(user)
    expect(screen.getByRole('button', { name: 'Зберегти' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Редагувати' })).not.toBeInTheDocument()
  })

  it('every field of the form has its visible label', async () => {
    // catches: a field named only by its placeholder, or a select with no name at all (WCAG 1.3.1)
    const { user } = setup()
    await openEdit(user)
    expect(screen.getByRole('textbox', { name: 'Компанія' })).toBeInTheDocument()
    const fields = [...screen.getAllByRole('textbox'), ...screen.getAllByRole('combobox')]
    for (const field of fields as HTMLInputElement[]) expect(field.labels).toHaveLength(1)
  })

  it('canEdit=false has no «Редагувати»', async () => {
    setup({ canEdit: false })
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Редагувати' })).not.toBeInTheDocument()
  })

  it('the Стадія button calls onStageClick when the viewer may move', async () => {
    const { user, props } = setup()
    await user.click(await screen.findByRole('button', { name: /Стадія/ }))
    expect(props.onStageClick).toHaveBeenCalledTimes(1)
  })
})

describe('InterviewDetailSheet — save', () => {
  it('sends today’s body, then returns to a clean read view that shows the saved values', async () => {
    const saved = { ...INTERVIEW, companyName: 'Acme Labs', notesTechStack: 'Rust' }
    vi.mocked(api.patch).mockResolvedValueOnce({ data: saved })
    const { user, props, invalidate } = setup()
    const company = await openEdit(user)
    await user.type(company, ' Labs ')
    const stack = screen.getByDisplayValue('Go')
    await user.clear(stack)
    await user.type(stack, 'Rust')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.patch).mock.calls[0]).toEqual([
      `/interviews/${INTERVIEW.id}`,
      {
        companyName: 'Acme Labs',
        vacancyUrl: 'https://jobs.example/acme',
        notesDomain: null,
        notesTechStack: 'Rust',
        notesTeamSize: null,
        notesBenefits: null,
        notesPaymentType: null,
        notesSalaryReview: null,
        notesCorpTech: null,
        notesGeneral: null,
      },
    ])
    expect(await screen.findByRole('heading', { name: 'Acme Labs' })).toBeInTheDocument()
    expect(screen.getByText('Rust')).toBeInTheDocument()
    expect(toast.success).toHaveBeenCalledWith('Співбесіду збережено')
    expect(invalidate).toHaveBeenCalledWith(BOARDS)

    // The form is clean: re-entering edit shows the saved values with Save disabled.
    await user.click(screen.getByRole('button', { name: 'Редагувати' }))
    expect(await screen.findByDisplayValue('Acme Labs')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Зберегти' })).toBeDisabled()
    // Closing asks nothing.
    await user.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('confirm-unsaved-dialog')).not.toBeInTheDocument()
  })

  it('a failed save stays in edit mode with the typed values', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce({ isAxiosError: true, message: 'Network Error' })
    const { user } = setup()
    await user.type(await openEdit(user), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(screen.getByDisplayValue('Acme Labs')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Зберегти' })).toBeEnabled()
  })

  it('«Скасувати» discards the typed values and returns to the read view', async () => {
    const { user } = setup()
    await user.type(await openEdit(user), ' Labs')
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeInTheDocument()
    expect(screen.queryByTestId('confirm-unsaved-dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Редагувати' }))
    expect(await screen.findByDisplayValue('Acme')).toBeInTheDocument()
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('closing a dirty form asks first; «Не зберігати» closes', async () => {
    const { user, props } = setup()
    await user.type(await openEdit(user), ' Labs')
    await user.keyboard('{Escape}')
    const confirm = await screen.findByTestId('confirm-unsaved-dialog')
    expect(props.onClose).not.toHaveBeenCalled()
    await user.click(within(confirm).getByTestId('discard-button'))
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('a switch from the page: a clean detail lets it through, a dirty form asks first', async () => {
    const leaveRef = createRef<LeaveInterviewDetail>()
    const next = vi.fn()
    const { user, props } = setup({ presentation: 'inline', leaveRef })
    const company = await openEdit(user)
    act(() => leaveRef.current?.(next))
    expect(next).toHaveBeenCalledTimes(1)

    await user.type(company, ' Labs')
    act(() => leaveRef.current?.(next))
    const confirm = await screen.findByTestId('confirm-unsaved-dialog')
    expect(next).toHaveBeenCalledTimes(1)
    await user.click(within(confirm).getByTestId('discard-button'))
    expect(next).toHaveBeenCalledTimes(2)
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('«Зберегти» in that question saves, then lets the switch through', async () => {
    vi.mocked(api.patch).mockResolvedValueOnce({ data: { ...INTERVIEW, companyName: 'Acme Labs' } })
    const leaveRef = createRef<LeaveInterviewDetail>()
    const next = vi.fn()
    const { user, props } = setup({ presentation: 'inline', leaveRef })
    await user.type(await openEdit(user), ' Labs')
    act(() => leaveRef.current?.(next))
    const confirm = await screen.findByTestId('confirm-unsaved-dialog')
    await user.click(within(confirm).getByRole('button', { name: 'Зберегти' }))
    await waitFor(() => expect(next).toHaveBeenCalledTimes(1))
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(props.onClose).not.toHaveBeenCalled()
  })
})

describe('InterviewDetailSheet — the question, a gone card and the focus', () => {
  it('Escape on the question goes back to the form with the typed text', async () => {
    const leaveRef = createRef<LeaveInterviewDetail>()
    const next = vi.fn()
    const { user, props } = setup({ presentation: 'inline', leaveRef })
    await user.type(await openEdit(user), ' Labs')
    act(() => leaveRef.current?.(next))
    await screen.findByTestId('confirm-unsaved-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByTestId('confirm-unsaved-dialog')).not.toBeInTheDocument(),
    )
    expect(screen.getByDisplayValue('Acme Labs')).toBeInTheDocument()
    expect(next).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('a gone card closes a read view', async () => {
    const { props, rerender } = setup()
    await screen.findByRole('heading', { name: 'Acme' })
    expect(props.onClose).not.toHaveBeenCalled()
    rerender({ gone: true })
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('a gone card keeps a dirty form open until «Скасувати»', async () => {
    const { user, props, rerender } = setup()
    await user.type(await openEdit(user), ' Labs')
    rerender({ gone: true })
    expect(props.onClose).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('Acme Labs')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('a mode switch in the inline panel keeps the focus inside it', async () => {
    const { user } = setup({ presentation: 'inline' })
    await openEdit(user)
    expect(screen.getByTestId('interview-detail-sheet')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(screen.getByTestId('interview-detail-sheet')).toHaveFocus()
  })
})

describe('InterviewDetailSheet — delete', () => {
  async function confirmDelete(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: 'Видалити співбесіду' }))
    const dialog = await screen.findByTestId('confirm-delete-dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Видалити' }))
  }

  it('a delete closes the sheet and invalidates the boards only', async () => {
    vi.mocked(api.delete).mockResolvedValueOnce({ data: undefined })
    const { user, props, invalidate } = setup()
    await confirmDelete(user)
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
    expect(api.delete).toHaveBeenCalledWith(`/interviews/${INTERVIEW.id}`)
    expect(invalidate.mock.calls).toEqual([[BOARDS]])
  })

  it('a failed delete keeps the confirm open', async () => {
    vi.mocked(api.delete).mockRejectedValueOnce({ isAxiosError: true, message: 'Network Error' })
    const { user, props } = setup()
    await confirmDelete(user)
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(
        within(screen.getByTestId('confirm-delete-dialog')).getByRole('button', {
          name: 'Видалити',
        }),
      ).toBeEnabled(),
    )
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('Escape on the open confirm closes the confirm, not the sheet', async () => {
    const { user, props } = setup()
    await user.click(await screen.findByRole('button', { name: 'Видалити співбесіду' }))
    await screen.findByTestId('confirm-delete-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByTestId('confirm-delete-dialog')).not.toBeInTheDocument(),
    )
    expect(props.onClose).not.toHaveBeenCalled()
  })
})

describe('InterviewDetailSheet — presentation', () => {
  it('inline renders a non-modal aside with its own close button', async () => {
    const { user, props } = setup({ presentation: 'inline' })
    const aside = await screen.findByRole('complementary', { name: 'Співбесіда' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(within(aside).getByTestId('interview-detail-sheet')).toBeInTheDocument()
    await user.click(within(aside).getByRole('button', { name: 'Закрити' }))
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('the sheet presentation is a dialog titled «Співбесіда»', async () => {
    setup()
    const dialog = await screen.findByRole('dialog', { name: 'Співбесіда' })
    expect(within(dialog).getByTestId('interview-detail-sheet')).toBeInTheDocument()
  })

  it('the sheet opens with the focus on its content, not on the close button', async () => {
    setup()
    const content = await screen.findByTestId('interview-detail-sheet')
    await waitFor(() => expect(content).toHaveFocus())
  })

  it.each([
    ['sheet', 'inline'],
    ['inline', 'sheet'],
  ] as const)('%s → %s keeps the edit mode and the typed values', async (from, to) => {
    const { user, rerender } = setup({ presentation: from })
    await user.type(await openEdit(user), ' Labs')
    rerender({ presentation: to })
    expect(await screen.findByDisplayValue('Acme Labs')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Зберегти' })).toBeEnabled()
  })

  it('a presentation swap does not refetch the recordings (staleTime 0)', async () => {
    const recordingsUrl = `/interviews/${INTERVIEW.id}/recordings`
    const listCalls = () => vi.mocked(api.get).mock.calls.filter(([url]) => url === recordingsUrl)
    vi.mocked(api.get).mockClear()
    const { rerender } = setup({ canViewRecordings: true })
    expect(await screen.findByText('Для цієї співбесіди записів немає')).toBeInTheDocument()
    expect(listCalls()).toHaveLength(1)
    rerender({ presentation: 'inline', canViewRecordings: true })
    expect(await screen.findByText('Для цієї співбесіди записів немає')).toBeInTheDocument()
    rerender({ presentation: 'sheet', canViewRecordings: true })
    expect(await screen.findByText('Для цієї співбесіди записів немає')).toBeInTheDocument()
    expect(listCalls()).toHaveLength(1)
  })
})

describe('InterviewDetailSheet — card switch', () => {
  it('a different card resets the mode and the form; Save targets the new id only', async () => {
    const other = {
      ...INTERVIEW,
      id: '00000000-0000-4000-8000-0000000000c2',
      companyName: 'Globex',
    } as InterviewDto
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(BOARD_KEY, [INTERVIEW, other])
    const props = {
      boardQueryKey: BOARD_KEY,
      presentation: 'inline' as const,
      onClose: vi.fn(),
      onStageClick: vi.fn(),
      showSenior: true,
      canEdit: true,
      canMove: true,
      canDelete: true,
      canViewRecordings: false,
    }
    const tree = (card: InterviewDto) => (
      <QueryClientProvider client={qc}>
        <InterviewDetailSheet interview={card} {...props} />
      </QueryClientProvider>
    )
    const view = render(tree(INTERVIEW), { wrapper: I18nTestProvider })
    const user = userEvent.setup()
    const company = await openEdit(user)
    await user.clear(company)
    await user.type(company, 'Typed for A')

    view.rerender(tree(other))

    expect(await screen.findByRole('heading', { name: 'Globex' })).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Typed for A')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Зберегти' })).not.toBeInTheDocument()
    expect(api.patch).not.toHaveBeenCalled()
  })
})
