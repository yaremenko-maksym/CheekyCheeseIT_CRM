/**
 * Mikado leaf 9 — characterization of the drop picker + detach-confirm dialogs
 * extracted from `$projectId.tsx` into `ProjectDropDialogs.tsx`. Expected values
 * are hand-written literals (labels, URLs, testids), not derived from the code.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { keepClosing } from '@/test/slow-exit'
import type { PickerPerson } from '../components/PersonPicker'
import { ProjectDropDialogs } from '../ProjectDropDialogs'
import { checkWrite, clearWrites, writeKey } from '../project-writes'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
// Radix AvatarImage only mounts an <img> after a real image load (never in jsdom);
// swap the avatar primitives for plain elements so the avatarUrl branch is observable.
vi.mock('@/components/ui/avatar', () => ({
  Avatar: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  AvatarImage: ({ src }: { src: string }) => <img data-testid="avatar-img" src={src} alt="" />,
  AvatarFallback: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { api } from '@/lib/axios'
import { toast } from 'sonner'

const CANDIDATES: PickerPerson[] = [
  { id: 'd1', displayName: 'Іван Петренко', email: 'ivan@example.com', avatarUrl: null },
  { id: 'd2', displayName: 'Марія Шевченко', email: 'maria@example.com', avatarUrl: null },
]

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.get).mockReset()
  vi.mocked(toast.error).mockReset()
  vi.mocked(toast.success).mockReset()
  clearWrites()
})

function setup(props: Partial<React.ComponentProps<typeof ProjectDropDialogs>> = {}): {
  onCloseDropPicker: ReturnType<typeof vi.fn>
  onCloseDetachDropConfirm: ReturnType<typeof vi.fn>
  close: () => void
} {
  const onCloseDropPicker = vi.fn()
  const onCloseDetachDropConfirm = vi.fn()
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const page = (over: typeof props) => (
    <QueryClientProvider client={qc}>
      <ProjectDropDialogs
        projectId="proj-1"
        currentDropDisplayName="Олег Дроп"
        dropCandidates={CANDIDATES}
        dropPickerOpen={false}
        onCloseDropPicker={onCloseDropPicker}
        detachDropConfirmOpen={false}
        onCloseDetachDropConfirm={onCloseDetachDropConfirm}
        {...over}
      />
    </QueryClientProvider>
  )
  const { rerender } = render(page(props), { wrapper: I18nTestProvider })
  return {
    onCloseDropPicker,
    onCloseDetachDropConfirm,
    close: () => rerender(page({ ...props, dropPickerOpen: false })),
  }
}

describe('ProjectDropDialogs — picker', () => {
  it('renders nothing when both dialogs are closed', () => {
    setup()
    expect(screen.queryByTestId('attach-drop-dialog')).toBeNull()
    expect(screen.queryByTestId('detach-drop-dialog')).toBeNull()
  })

  it('lists every candidate with name, email and an assign button', () => {
    setup({ dropPickerOpen: true })
    expect(screen.getByTestId('attach-drop-dialog')).toBeTruthy()
    expect(screen.getByText('Прив’язати дропа')).toBeTruthy()
    expect(screen.getByText('Іван Петренко')).toBeTruthy()
    expect(screen.getByText('maria@example.com')).toBeTruthy()
    expect(screen.queryByText('Немає доступних дропів')).toBeNull()
    expect(screen.queryByTestId('avatar-img')).toBeNull()
    expect(screen.getByTestId('assign-drop-btn-d1').textContent).toBe('Призначити')
    expect(screen.getByTestId('assign-drop-btn-d2').getAttribute('aria-label')).toBe(
      'Призначити Марія Шевченко дропом',
    )
  })

  it('renders an avatar image only for candidates that have an avatarUrl', () => {
    setup({
      dropPickerOpen: true,
      dropCandidates: [
        { ...CANDIDATES[0]!, avatarUrl: 'https://cdn.example.com/a.png' },
        CANDIDATES[1]!,
      ],
    })
    const imgs = screen.getAllByTestId('avatar-img')
    expect(imgs).toHaveLength(1)
    expect(imgs[0]!.getAttribute('src')).toBe('https://cdn.example.com/a.png')
  })

  it('shows the empty state when there are no candidates', () => {
    setup({ dropPickerOpen: true, dropCandidates: [] })
    expect(screen.getByText('Немає доступних дропів')).toBeTruthy()
    expect(screen.queryByTestId('assign-drop-btn-d1')).toBeNull()
  })

  it('assign PATCHes { dropId } and closes BOTH dialogs on success', async () => {
    vi.mocked(api.patch).mockResolvedValue({ data: { id: 'proj-1' } })
    const { onCloseDropPicker, onCloseDetachDropConfirm } = setup({ dropPickerOpen: true })
    await userEvent.click(screen.getByTestId('assign-drop-btn-d2'))
    await waitFor(() => expect(onCloseDropPicker).toHaveBeenCalled())
    expect(api.patch).toHaveBeenCalledWith('/projects/proj-1', { dropId: 'd2' })
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Дропа прив’язано')
    expect(onCloseDetachDropConfirm).toHaveBeenCalled()
  })

  it('a list that is closing takes no second choice', () => {
    keepClosing()
    const { close } = setup({ dropPickerOpen: true })
    close()
    fireEvent.click(screen.getByTestId('assign-drop-btn-d1'))
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('while one is being assigned every button waits and only the pressed one is busy', async () => {
    vi.mocked(api.patch).mockReturnValue(new Promise(() => {}))
    setup({ dropPickerOpen: true })
    const pressed = screen.getByTestId('assign-drop-btn-d1')
    const other = screen.getByTestId('assign-drop-btn-d2')
    await userEvent.click(pressed)
    await waitFor(() => expect(pressed).toHaveAttribute('aria-busy', 'true'))
    expect(pressed).toHaveTextContent(/^Призначити$/)
    expect(other).toHaveAttribute('aria-disabled', 'true')
    expect(other).not.toHaveAttribute('aria-busy')
    await userEvent.click(other)
    expect(api.patch).toHaveBeenCalledTimes(1)
  })

  it('presses that land together send one request and leave the first button busy', async () => {
    vi.mocked(api.patch).mockReturnValue(new Promise(() => {}))
    setup({ dropPickerOpen: true })
    const pressed = screen.getByTestId('assign-drop-btn-d1')
    const other = screen.getByTestId('assign-drop-btn-d2')
    await act(async () => {
      pressed.click()
      pressed.click()
      other.click()
    })
    expect(pressed).toHaveAttribute('aria-busy', 'true')
    expect(other).not.toHaveAttribute('aria-busy')
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/projects/proj-1', { dropId: 'd1' })
  })

  it('a refusal says why, keeps the list open and frees the buttons', async () => {
    vi.mocked(api.patch).mockRejectedValue({ response: { status: 400, data: {} } })
    const { onCloseDropPicker } = setup({ dropPickerOpen: true })
    const pressed = screen.getByTestId('assign-drop-btn-d1')
    await userEvent.click(pressed)
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Не вдалося змінити дропа'))
    expect(toast.success).not.toHaveBeenCalled()
    await waitFor(() => expect(pressed).not.toHaveAttribute('aria-busy'))
    expect(pressed).not.toHaveAttribute('aria-disabled')
    expect(onCloseDropPicker).not.toHaveBeenCalled()
  })

  it.each([
    ['d1', 'saved'],
    [null, 'running'],
  ])(
    'without an answer it closes, and a check that finds the drop %s says so',
    async (dropId, verdict) => {
      vi.mocked(api.patch).mockRejectedValue(new Error('Network Error'))
      const { onCloseDropPicker } = setup({ dropPickerOpen: true })
      await userEvent.click(screen.getByTestId('assign-drop-btn-d1'))
      await waitFor(() => expect(onCloseDropPicker).toHaveBeenCalledTimes(1))
      vi.mocked(api.get).mockResolvedValue({ data: { dropId } })
      expect(await checkWrite(writeKey('viewer-1', 'proj-1'))).toBe(verdict)
      expect(api.get).toHaveBeenCalledWith('/projects/proj-1')
    },
  )

  it('Escape closes via onCloseDropPicker only', async () => {
    const { onCloseDropPicker, onCloseDetachDropConfirm } = setup({ dropPickerOpen: true })
    await userEvent.keyboard('{Escape}')
    expect(onCloseDropPicker).toHaveBeenCalledTimes(1)
    expect(onCloseDetachDropConfirm).not.toHaveBeenCalled()
  })
})

describe('ProjectDropDialogs — detach confirm', () => {
  it('shows title, current drop name and confirm/cancel labels', () => {
    setup({ detachDropConfirmOpen: true })
    expect(screen.getByTestId('detach-drop-dialog')).toBeTruthy()
    expect(screen.getByText('Відв’язати дропа?')).toBeTruthy()
    expect(screen.getByText('Олег Дроп')).toBeTruthy()
    expect(screen.getByTestId('detach-drop-confirm-btn').textContent).toBe('Відв’язати')
    expect(screen.getByText('Скасувати')).toBeTruthy()
  })

  // The recording dialog has the same Ukrainian word, but says "Unlink" in English.
  it('says Detach in English, in the title and on the button', async () => {
    await loadCatalog('en')
    setup({ detachDropConfirmOpen: true })
    expect(screen.getByText('Detach the drop?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Detach' })).toBeInTheDocument()
  })

  it('falls back to the role label when the drop name is masked/absent', () => {
    setup({ detachDropConfirmOpen: true, currentDropDisplayName: undefined })
    expect(screen.getByText('Дроп')).toBeTruthy()
  })

  it('confirm PATCHes { dropId: null } and closes both dialogs', async () => {
    vi.mocked(api.patch).mockResolvedValue({ data: { id: 'proj-1' } })
    const { onCloseDropPicker, onCloseDetachDropConfirm } = setup({ detachDropConfirmOpen: true })
    await userEvent.click(screen.getByTestId('detach-drop-confirm-btn'))
    await waitFor(() => expect(onCloseDetachDropConfirm).toHaveBeenCalled())
    expect(api.patch).toHaveBeenCalledWith('/projects/proj-1', { dropId: null })
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Дропа відв’язано')
    expect(onCloseDropPicker).toHaveBeenCalled()
  })

  it('while the answer is on its way the button is busy and the question stays', async () => {
    vi.mocked(api.patch).mockReturnValue(new Promise(() => {}))
    const { onCloseDetachDropConfirm } = setup({ detachDropConfirmOpen: true })
    const confirm = screen.getByTestId('detach-drop-confirm-btn')
    await userEvent.click(confirm)
    await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'))
    await userEvent.keyboard('{Escape}')
    expect(onCloseDetachDropConfirm).not.toHaveBeenCalled()
  })

  it('Escape closes via onCloseDetachDropConfirm only', async () => {
    const { onCloseDropPicker, onCloseDetachDropConfirm } = setup({ detachDropConfirmOpen: true })
    await userEvent.keyboard('{Escape}')
    expect(onCloseDetachDropConfirm).toHaveBeenCalledTimes(1)
    expect(onCloseDropPicker).not.toHaveBeenCalled()
  })

  it('cancel closes without any request', async () => {
    const { onCloseDetachDropConfirm } = setup({ detachDropConfirmOpen: true })
    await userEvent.click(screen.getByText('Скасувати'))
    expect(onCloseDetachDropConfirm).toHaveBeenCalledTimes(1)
    expect(api.patch).not.toHaveBeenCalled()
  })
})
