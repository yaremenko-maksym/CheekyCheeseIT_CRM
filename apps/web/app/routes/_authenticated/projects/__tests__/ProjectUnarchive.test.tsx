/**
 * Mikado leaf 4 — characterization of the two components extracted from
 * `$projectId.tsx` into `ProjectUnarchive.tsx`. They were reachable only from
 * Playwright; the mutation gate runs the unit suite only, so this file pins the
 * CURRENT behavior (labels, request URLs, 409-cascade hand-off, modal close).
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import type { UnarchiveCascadeEntity } from '@/hooks/use-archive'
import { PROJECT_HEADING_ID } from '../constants'
import { checkWrite, clearWrites, writeKey } from '../project-writes'
import { UnansweredWrite } from '../components/UnansweredWrite'
import { useProjectWriter } from '../use-project-writer'
import { ProjectCascadeUnarchiveModal, ProjectUnarchiveHeaderButton } from '../ProjectUnarchive'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }) }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'

const PROJECT_ID = 'b0000000-0000-4000-8000-000000000001'
const ENTITIES: UnarchiveCascadeEntity[] = [
  { type: 'user', id: 'u1', name: 'Олексій Коваленко' },
  { type: 'team', id: 't1', name: 'Команда Альфа' },
]

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.post).mockReset()
  clearWrites()
  vi.mocked(toast.success).mockReset()
  vi.mocked(toast.error).mockReset()
})

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  })
}

function axiosError(status: number, data: unknown) {
  return Object.assign(new Error('request failed'), { response: { status, data } })
}

describe('ProjectUnarchiveHeaderButton', () => {
  function renderButton(onCascadeRequired = vi.fn()) {
    wrap(
      <ProjectUnarchiveHeaderButton projectId={PROJECT_ID} onCascadeRequired={onCascadeRequired} />,
    )
    return onCascadeRequired
  }

  it('renders the «Відновити» button, enabled, with its testid', () => {
    renderButton()
    const btn = screen.getByTestId('project-unarchive-button')
    expect(btn).toHaveTextContent('Відновити')
    expect(btn).toBeEnabled()
  })

  it('click POSTs the plain unarchive URL (no cascade) and does not hand off on success', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: {} })
    const onCascade = renderButton()
    await userEvent.click(screen.getByTestId('project-unarchive-button'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Проєкт відновлено'))
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith(`/projects/${PROJECT_ID}/unarchive`)
    expect(onCascade).not.toHaveBeenCalled()
    // The button is there until the project is read again: a second press restores nothing more.
    await waitFor(() =>
      expect(screen.getByTestId('project-unarchive-button')).not.toHaveAttribute('aria-busy'),
    )
    await userEvent.click(screen.getByTestId('project-unarchive-button'))
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('the focus goes to the heading when the pressed button leaves', async () => {
    const heading = document.createElement('h1')
    heading.id = PROJECT_HEADING_ID
    heading.tabIndex = -1
    document.body.append(heading)
    const { unmount } = wrap(
      <ProjectUnarchiveHeaderButton projectId={PROJECT_ID} onCascadeRequired={vi.fn()} />,
    )
    act(() => screen.getByTestId('project-unarchive-button').focus())
    unmount()
    await waitFor(() => expect(heading).toHaveFocus())
    heading.remove()
  })

  it('is busy while the request is pending', async () => {
    vi.mocked(api.post).mockReturnValue(new Promise(() => {}))
    renderButton()
    await userEvent.click(screen.getByTestId('project-unarchive-button'))
    await waitFor(() =>
      expect(screen.getByTestId('project-unarchive-button')).toHaveAttribute('aria-busy', 'true'),
    )
  })

  it('409 + requiresCascade lifts the entities to the parent, without an error toast', async () => {
    vi.mocked(api.post).mockRejectedValue(
      axiosError(409, { requiresCascade: true, entities: ENTITIES }),
    )
    const onCascade = renderButton()
    await userEvent.click(screen.getByTestId('project-unarchive-button'))
    await waitFor(() => expect(onCascade).toHaveBeenCalledWith(ENTITIES))
    expect(onCascade).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('409 without requiresCascade does not hand off and shows the error toast', async () => {
    vi.mocked(api.post).mockRejectedValue({
      response: { status: 409, data: { requiresCascade: false } },
    })
    const onCascade = renderButton()
    await userEvent.click(screen.getByTestId('project-unarchive-button'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith('Не вдалося відновити. Спробуйте ще раз'),
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(onCascade).not.toHaveBeenCalled()
  })

  it('a press without an answer hands nothing off and blocks the next one until a check', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('Network Error'))
    const onCascade = renderButton()
    const button = screen.getByTestId('project-unarchive-button')
    await userEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'))
    expect(toast.error).not.toHaveBeenCalled()
    expect(onCascade).not.toHaveBeenCalled()
    const key = writeKey('viewer-1', PROJECT_ID)
    vi.mocked(api.get).mockResolvedValue({ data: { archivedAt: '2026-01-01T00:00:00.000Z' } })
    expect(await checkWrite(key)).toBe('running')
    vi.mocked(api.get).mockResolvedValue({ data: { archivedAt: null } })
    expect(await checkWrite(key)).toBe('saved')
    expect(api.get).toHaveBeenCalledWith(`/projects/${PROJECT_ID}`)
  })

  it('409 with an empty body neither throws nor hands off', async () => {
    vi.mocked(api.post).mockRejectedValue(axiosError(409, undefined))
    const onCascade = renderButton()
    await userEvent.click(screen.getByTestId('project-unarchive-button'))
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByTestId('project-unarchive-button')).toBeEnabled())
    expect(onCascade).not.toHaveBeenCalled()
  })

  it('a non-409 failure does not hand off and shows the error toast', async () => {
    vi.mocked(api.post).mockRejectedValue(
      axiosError(404, {
        requiresCascade: true,
        entities: ENTITIES,
        statusCode: 404,
        code: 'PROJECT_NOT_FOUND',
        message: 'boom',
      }),
    )
    const onCascade = renderButton()
    await userEvent.click(screen.getByTestId('project-unarchive-button'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Проєкт не знайдено'))
    expect(onCascade).not.toHaveBeenCalled()
  })
})

describe('ProjectCascadeUnarchiveModal', () => {
  function renderModal(onClose = vi.fn()) {
    wrap(
      <ProjectCascadeUnarchiveModal
        projectId={PROJECT_ID}
        projectName="Проєкт Ікс"
        entities={ENTITIES}
        onClose={onClose}
      />,
    )
    return onClose
  }

  it('lists the project name and every cascade entity with its type label', () => {
    renderModal()
    expect(screen.getByText('Відновити пов’язане')).toBeInTheDocument()
    expect(screen.getByTestId('cascade-unarchive-dialog')).toHaveTextContent(
      'Для відновлення проєкту Проєкт Ікс потрібно також відновити пару:',
    )
    expect(screen.getByTestId('cascade-entity-user')).toHaveTextContent('Користувач (сеньйор)')
    expect(screen.getByTestId('cascade-entity-user')).toHaveTextContent('Олексій Коваленко')
    expect(screen.getByTestId('cascade-entity-team')).toHaveTextContent(/^Команда\s*Команда Альфа$/)
    expect(screen.getByTestId('cascade-unarchive-confirm')).toHaveTextContent('Відновити все')
  })

  it('confirm POSTs with ?cascade=true, then closes', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: {} })
    const refresh = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    const onClose = renderModal()
    await userEvent.click(screen.getByTestId('cascade-unarchive-confirm'))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(refresh).toHaveBeenCalledWith({ queryKey: ['teams'] })
    refresh.mockRestore()
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith(`/projects/${PROJECT_ID}/unarchive?cascade=true`)
    expect(toast.success).toHaveBeenCalledWith('Відновлено: проєкт, сеньйор, команда')
  })

  it('a restore found only by a later check refreshes the teams too', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('Network Error'))
    const refresh = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    function Notice() {
      return <UnansweredWrite writer={useProjectWriter(PROJECT_ID)} />
    }
    wrap(
      <>
        <Notice />
        <ProjectCascadeUnarchiveModal
          projectId={PROJECT_ID}
          projectName="Проєкт Ікс"
          entities={ENTITIES}
          onClose={vi.fn()}
        />
      </>,
    )
    await userEvent.click(screen.getByTestId('cascade-unarchive-confirm'))
    vi.mocked(api.get).mockResolvedValue({ data: { archivedAt: null } })
    fireEvent.click(await screen.findByText('Перевірити'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Зміни збережено'))
    expect(refresh).toHaveBeenCalledWith({ queryKey: ['teams'] })
    refresh.mockRestore()
  })

  it('a refused confirm keeps the modal open, shows one toast and leaves no unhandled rejection', async () => {
    vi.mocked(api.post).mockRejectedValue(axiosError(409, undefined))
    const onClose = renderModal()
    await userEvent.click(screen.getByTestId('cascade-unarchive-confirm'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('cancel closes without sending any request', async () => {
    const onClose = renderModal()
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('while the request is pending the confirm is busy and keeps its words', async () => {
    vi.mocked(api.post).mockReturnValue(new Promise(() => {}))
    const onClose = renderModal()
    const confirm = screen.getByTestId('cascade-unarchive-confirm')
    await userEvent.click(confirm)
    await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'))
    expect(confirm).toHaveTextContent('Відновити все')
    await userEvent.click(confirm)
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('without an answer it closes: the page says so', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('Network Error'))
    const onClose = renderModal()
    await userEvent.click(screen.getByTestId('cascade-unarchive-confirm'))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(toast.success).not.toHaveBeenCalled()
  })
})
