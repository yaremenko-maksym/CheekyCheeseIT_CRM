/**
 * PR #1526 (ACCOUNTANT removal) — `RejoinTeamDialog` CREATE_NEW submit path.
 * The accountant picker is gone, so the payload is `{ teamMode, hrIds }` only.
 * When the workspace has exactly one active HR, that HR is preselected once the
 * HR list arrives (it loads after the dialog opens), and «Зберегти» posts it.
 * The list is `GET /teams/hr-options`: a SENIOR gets 403 from `GET /users` (backlog 554).
 *
 * Mocked at the boundaries only (axios, toast); react-query is real.
 */
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({
        data:
          url === '/teams/hr-options'
            ? [{ id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' }]
            : [],
      }),
    ),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { RejoinTeamDialog } from '../RejoinTeamDialog'

function renderDialog() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <RejoinTeamDialog open onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return qc
}

describe('RejoinTeamDialog — CREATE_NEW submit', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockClear()
    vi.mocked(toast.success).mockClear()
    vi.mocked(toast.error).mockClear()
  })

  it('the only active HR is preselected after the HR list loads and is posted', async () => {
    renderDialog()
    await waitFor(() => expect(screen.getByText('Olena HR')).toBeInTheDocument())
    expect(api.get).not.toHaveBeenCalledWith('/users')

    fireEvent.click(screen.getByTestId('rejoin-team-submit'))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/users/me/rejoin-team', {
        teamMode: 'CREATE_NEW',
        hrIds: ['11111111-1111-4111-8111-111111111111'],
      }),
    )
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('keeps the HR list under its own key of the teams family', async () => {
    const qc = renderDialog()
    await waitFor(() => expect(screen.getByText('Olena HR')).toBeInTheDocument())

    expect(qc.getQueryData(['teams', 'hr-options'])).toEqual([
      { id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' },
    ])
  })
})

describe('RejoinTeamDialog: the HR list (review of #1942)', () => {
  const NO_HR = 'HR ще немає — зверніться до адміністратора'
  const A = { id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' }
  const B = { id: '22222222-2222-4222-8222-222222222222', displayName: 'Borys HR' }
  const C = { id: '33333333-3333-4333-8333-333333333333', displayName: 'Vira HR' }
  const original = vi.mocked(api.get).getMockImplementation()!
  let hrList: () => Promise<{ data: unknown }>

  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(toast.success).mockClear()
    vi.mocked(toast.error).mockClear()
    vi.mocked(api.get).mockImplementation(((url: string) =>
      url === '/teams/hr-options' ? hrList() : Promise.resolve({ data: [] })) as typeof api.get)
  })
  afterEach(() => {
    vi.mocked(api.get).mockImplementation(original)
  })

  it('says "loading" while the list loads, and "no HR" only after an empty answer', async () => {
    let answer!: (value: { data: unknown }) => void
    hrList = () => new Promise((resolve) => (answer = resolve))
    renderDialog()
    expect(await screen.findByText('Завантаження…')).toBeInTheDocument()
    expect(screen.queryByText(NO_HR)).not.toBeInTheDocument()

    answer({ data: [] })
    expect(await screen.findByText(NO_HR)).toBeInTheDocument()
    expect(screen.queryByText('Завантаження…')).not.toBeInTheDocument()
  })

  it('says that the request failed, and the retry button loads the list', async () => {
    hrList = () => Promise.reject(new Error('offline'))
    renderDialog()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити список HR.')
    expect(screen.getByRole('dialog')).toHaveTextContent('HR. Спробувати ще раз')
    expect(screen.queryByText(NO_HR)).not.toBeInTheDocument()

    hrList = () => Promise.resolve({ data: [A] })
    fireEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }))
    expect(await screen.findByText('Olena HR')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the choice when the number of HRs changes, and drops an HR who has left', async () => {
    hrList = () => Promise.resolve({ data: [A, B] })
    const qc = renderDialog()
    fireEvent.click(await screen.findByTestId('user-dialog-hr-add-trigger'))
    fireEvent.click(await screen.findByTestId(`user-dialog-hr-option-${B.id}`))
    expect(screen.getByTestId(`user-dialog-hr-chip-${B.id}`)).toBeInTheDocument()

    hrList = () => Promise.resolve({ data: [A, B, C] })
    await qc.refetchQueries({ queryKey: ['teams', 'hr-options'] })
    fireEvent.click(screen.getByTestId('user-dialog-hr-add-trigger'))
    fireEvent.click(await screen.findByTestId(`user-dialog-hr-option-${C.id}`))
    expect(screen.getByTestId(`user-dialog-hr-chip-${B.id}`)).toBeInTheDocument()

    hrList = () => Promise.resolve({ data: [A, C] })
    await qc.refetchQueries({ queryKey: ['teams', 'hr-options'] })
    await waitFor(() =>
      expect(screen.queryByTestId(`user-dialog-hr-chip-${B.id}`)).not.toBeInTheDocument(),
    )
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() =>
      expect(api.post).toHaveBeenLastCalledWith('/users/me/rejoin-team', {
        teamMode: 'CREATE_NEW',
        hrIds: [C.id],
      }),
    )
  })

  it('another write in progress does not block Save', async () => {
    hrList = () => Promise.resolve({ data: [A] })
    const qc = renderDialog()
    await screen.findByText('Olena HR')
    vi.mocked(api.post).mockClear()
    void qc
      .getMutationCache()
      .build(qc, { mutationKey: ['other'], mutationFn: () => new Promise(() => {}) })
      .execute(undefined)
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  })

  it('a double click on Save sends one request', async () => {
    hrList = () => Promise.resolve({ data: [A] })
    renderDialog()
    await screen.findByText('Olena HR')
    vi.mocked(api.post).mockClear()
    const save = screen.getByTestId('rejoin-team-submit')
    act(() => {
      save.click()
      save.click()
    })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('after a refusal the list is read again: an archived HR leaves the choice', async () => {
    hrList = () => Promise.resolve({ data: [A, B, C] })
    renderDialog()
    fireEvent.click(await screen.findByTestId('user-dialog-hr-add-trigger'))
    fireEvent.click(await screen.findByTestId(`user-dialog-hr-option-${B.id}`))

    hrList = () => Promise.resolve({ data: [A, C] })
    vi.mocked(api.post).mockRejectedValueOnce(new Error('refused'))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    await waitFor(() =>
      expect(screen.queryByTestId(`user-dialog-hr-chip-${B.id}`)).not.toBeInTheDocument(),
    )
  })
})
