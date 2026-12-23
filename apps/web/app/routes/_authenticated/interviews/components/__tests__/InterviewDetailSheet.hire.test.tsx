/**
 * QA-M-40 (#1724): a hire made two projects. The sheet's «Найнято» button now opens the hire
 * dialog BEFORE the move for a role that can create a project; Save sends the one move that
 * carries the project, Cancel sends nothing. The old «Створити проєкт?» confirm is gone.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { InterviewDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('../RecordingSummarySection', () => ({
  RecordingSummarySection: () => <section data-testid="recordings-section" />,
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: [] }), patch: vi.fn(), post: vi.fn() },
}))

const seen = vi.hoisted(() => ({
  hire: undefined as
    | undefined
    | {
        onClose: () => void
        companyName: string
        onHire: (project: Record<string, unknown>) => Promise<InterviewDto | null>
      },
}))

vi.mock('../CreateProjectFromHiredDialog', () => ({
  CreateProjectFromHiredDialog: (props: NonNullable<typeof seen.hire>) => {
    seen.hire = props
    return <div data-testid="create-project-from-hired-dialog-stub" />
  },
}))

import { api } from '@/lib/axios'
import { InterviewDetailSheet } from '../InterviewDetailSheet'

const INTERVIEW = {
  id: '00000000-0000-4000-8000-0000000000c1',
  seniorId: '00000000-0000-4000-8000-0000000000a1',
  seniorName: 'Anna',
  companyName: 'Acme',
  vacancyUrl: null,
  stage: 'OFFER_RECEIVED',
  position: 0,
} as unknown as InterviewDto

const PROJECT = { name: 'Proj', companyName: 'Acme', rate: 1500, currency: 'USD' }

function renderSheet(interview: InterviewDto, canCreateProject: boolean) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const ui = (shown: InterviewDto) => (
    <QueryClientProvider client={qc}>
      <InterviewDetailSheet
        interview={shown}
        open
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onDeleted={vi.fn()}
        canDelete
        canMove
        canMoveTerminal
        canCreateProject={canCreateProject}
      />
    </QueryClientProvider>
  )
  const { rerender } = render(ui(interview), { wrapper: I18nTestProvider })
  return (next: InterviewDto) => rerender(ui(next))
}

async function clickHired() {
  await screen.findByDisplayValue('Acme')
  await userEvent.setup().click(screen.getByRole('button', { name: 'Найнято' }))
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.post).mockReset()
  seen.hire = undefined
})

describe('InterviewDetailSheet — the «Найнято» button', () => {
  it('opens the hire dialog first, and Cancel sends nothing', async () => {
    renderSheet(INTERVIEW, true)
    await clickHired()
    expect(await screen.findByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()
    expect(api.patch).not.toHaveBeenCalled()

    act(() => seen.hire?.onClose())

    await waitFor(() =>
      expect(screen.queryByTestId('create-project-from-hired-dialog-stub')).not.toBeInTheDocument(),
    )
    expect(api.patch).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('Save sends one move that carries the project, and no POST /projects', async () => {
    vi.mocked(api.patch).mockResolvedValueOnce({
      data: { ...INTERVIEW, stage: 'HIRED', createdProjectId: 'p-1' },
    })
    renderSheet(INTERVIEW, true)
    await clickHired()
    await screen.findByTestId('create-project-from-hired-dialog-stub')

    let hired: InterviewDto | null | undefined
    await act(async () => {
      hired = await seen.hire?.onHire(PROJECT)
    })

    expect(hired?.createdProjectId).toBe('p-1')
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(api.patch).toHaveBeenCalledWith(`/interviews/${INTERVIEW.id}/move`, {
      stage: 'HIRED',
      position: 0,
      project: PROJECT,
    })
    expect(api.post).not.toHaveBeenCalled()
  })

  it('a failed Save answers null, so the dialog stays for the same call', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(new Error('offline'))
    renderSheet(INTERVIEW, true)
    await clickHired()
    await screen.findByTestId('create-project-from-hired-dialog-stub')

    let hired: InterviewDto | null | undefined
    await act(async () => {
      hired = await seen.hire?.onHire(PROJECT)
    })
    expect(hired).toBeNull()
    expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()
  })

  // CR-M-2 (#1746): only the "project already exists" refusal refreshes the project lists.
  it.each([
    [
      'a 409 «project exists» refreshes the project lists',
      409,
      'INTERVIEW_PROJECT_ALREADY_EXISTS',
      1,
    ],
    ['another refusal leaves them alone', 404, 'INTERVIEW_NOT_FOUND', 0],
  ])('%s, and the dialog stays open', async (_, status, code, refreshed) => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    vi.mocked(api.patch).mockRejectedValueOnce({
      response: { status, data: { statusCode: status, code, message: 'x' } },
    })
    renderSheet(INTERVIEW, true)
    await clickHired()
    await screen.findByTestId('create-project-from-hired-dialog-stub')

    let hired: InterviewDto | null | undefined
    await act(async () => {
      hired = await seen.hire?.onHire(PROJECT)
    })

    expect(hired).toBeNull()
    expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['interviews', INTERVIEW.seniorId] }),
    )
    const projectRefreshes = invalidate.mock.calls.filter(
      ([filters]) => JSON.stringify(filters) === JSON.stringify({ queryKey: ['projects'] }),
    )
    expect(projectRefreshes).toHaveLength(refreshed)
    invalidate.mockRestore()
  })

  // QA (#1746): the first Save was written but its answer was lost; the refreshed card arrives
  // hired with its project while the dialog is open. Only the user's own Cancel closes it.
  it('a lost answer, then the card hired underneath: the retry gets the 409 and the dialog stays', async () => {
    vi.mocked(api.patch)
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce({
        response: {
          status: 409,
          data: { statusCode: 409, code: 'INTERVIEW_PROJECT_ALREADY_EXISTS', message: 'x' },
        },
      })
    const showCard = renderSheet(INTERVIEW, true)
    await clickHired()
    await screen.findByTestId('create-project-from-hired-dialog-stub')

    await act(async () => {
      await seen.hire?.onHire(PROJECT)
    })
    showCard({ ...INTERVIEW, stage: 'HIRED', createdProjectId: 'p-1' } as InterviewDto)
    expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()

    let hired: InterviewDto | null | undefined
    await act(async () => {
      hired = await seen.hire?.onHire({ ...PROJECT, rate: 2000 })
    })
    expect(hired).toBeNull()
    expect(vi.mocked(api.patch).mock.calls[1]?.[1]).toEqual({
      stage: 'HIRED',
      position: 0,
      project: { ...PROJECT, rate: 2000 },
    })
    expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()

    act(() => seen.hire?.onClose())
    await waitFor(() =>
      expect(screen.queryByTestId('create-project-from-hired-dialog-stub')).not.toBeInTheDocument(),
    )
  })

  it.each([
    ['a role that cannot create a project', INTERVIEW, false],
    [
      'an interview that already has its project',
      { ...INTERVIEW, createdProjectId: 'p-0' } as InterviewDto,
      true,
    ],
  ])('%s: a plain move and no confirm afterwards', async (_, interview, canCreateProject) => {
    vi.mocked(api.patch).mockResolvedValueOnce({ data: { ...interview, stage: 'HIRED' } })
    renderSheet(interview, canCreateProject)
    await clickHired()
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith(`/interviews/${INTERVIEW.id}/move`, {
        stage: 'HIRED',
        position: 0,
      }),
    )
    expect(vi.mocked(api.patch).mock.calls[0]?.[1]).not.toHaveProperty('project', expect.anything())
    expect(screen.queryByTestId('create-project-from-hired-dialog-stub')).not.toBeInTheDocument()
    expect(screen.queryByText('Створити проєкт?')).not.toBeInTheDocument()
    expect(screen.queryByTestId('confirm-create-project-dialog')).not.toBeInTheDocument()
  })
})

describe('InterviewDetailSheet — after the move, and what the hire dialog is given', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['a move that lands in HIRED refreshes the project lists', 'HIRED', true],
    ['a move answered with another stage leaves them alone', 'OFFER_RECEIVED', false],
  ])('%s', async (_, answeredStage, refreshed) => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    vi.mocked(api.patch).mockResolvedValueOnce({ data: { ...INTERVIEW, stage: answeredStage } })
    renderSheet(INTERVIEW, false)
    await clickHired()
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['interviews'] }))
    const projectRefreshes = invalidate.mock.calls.filter(
      ([filters]) => JSON.stringify(filters) === JSON.stringify({ queryKey: ['projects'] }),
    )
    expect(projectRefreshes).toHaveLength(refreshed ? 1 : 0)
    expect(invalidate).toHaveBeenCalledTimes(refreshed ? 2 : 1)
  })

  it.each([
    ['the company typed in the form, trimmed', '  Beta  ', 'Beta'],
    ['the stored company when the form holds only spaces', '   ', 'Acme'],
  ])('%s', async (_, typed, expected) => {
    renderSheet(INTERVIEW, true)
    const company = await screen.findByDisplayValue('Acme')
    const user = userEvent.setup()
    await user.clear(company)
    await user.type(company, typed)
    await user.click(screen.getByRole('button', { name: 'Найнято' }))
    await screen.findByTestId('create-project-from-hired-dialog-stub')
    expect(seen.hire?.companyName).toBe(expected)
  })
})
