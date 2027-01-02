/**
 * use-credentials.ts — mutation-gate gap-fill (task-i18n-stage3a, Task 2).
 *
 * Before this file none of the four mutation hooks' toast text was
 * exercised by any test — component tests mock the hook module entirely, so
 * the real `onSuccess`/`onError` callbacks never ran under coverage. Pins
 * the exact uk toast text for each hook's success AND error path.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { api } from '@/lib/axios'
import { clearSnackbars } from '@/lib/undo-toast'
import { toast } from 'sonner'
import {
  useCreateCredential,
  useUpdateCredential,
  useDeleteCredential,
} from '../use-credentials'

function MutationProbe<TVariables>({
  hook,
  arg,
}: {
  hook: () => { mutate: (variables: TVariables) => void }
  arg: TVariables
}) {
  const mutation = hook()
  return (
    <button data-testid="fire" onClick={() => mutation.mutate(arg)}>
      fire
    </button>
  )
}

function renderProbe<TVariables>(
  hook: () => { mutate: (variables: TVariables) => void },
  arg: TVariables,
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <MutationProbe hook={hook} arg={arg} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
})

describe('another account signed in before the answer', () => {
  const ID = '11111111-1111-4111-8111-111111111111'
  const ROW = {
    id: ID,
    projectId: '22222222-2222-4222-8222-222222222222',
    label: 'GitHub',
    login: null,
    url: null,
    notes: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const HOOKS = [
    ['create', useCreateCredential, { label: 'GitHub', password: 'invented-one' }],
    ['update', useUpdateCredential, { id: ID, data: { label: 'GitLab' } }],
    ['delete', useDeleteCredential, ID],
  ] as const
  it.each(HOOKS.flatMap((row) => [[...row, true] as const, [...row, false] as const]))(
    '%s: nothing is said to them',
    async (_, hook, arg, done) => {
      let end!: () => void
      const answer = new Promise((resolve, reject) => {
        end = () => (done ? resolve({ data: ROW }) : reject(new Error('no')))
      })
      const sends = [api.post, api.patch, api.delete].map((send) => vi.mocked(send))
      for (const send of sends) send.mockReturnValue(answer as never)
      renderProbe<never>(() => hook('p1') as never, arg as never)
      await userEvent.click(screen.getByTestId('fire'))
      await waitFor(() => expect(sends.flatMap((send) => send.mock.calls)).toHaveLength(1))
      act(() => clearSnackbars())
      await act(async () => end())
      expect(toast.success).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
    },
  )
})

describe('useCreateCredential', () => {
  it('success toast', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {
      id: '11111111-1111-4111-8111-111111111111',
      projectId: '22222222-2222-4222-8222-222222222222',
      label: 'GitHub',
      login: 'a',
      url: null,
      notes: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } })
    renderProbe(() => useCreateCredential('proj-1'), {
      label: 'GitHub',
      login: 'a',
      password: 'b',
    })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Пароль додано'))
  })

  it('error toast names the failed action with a single sentence, no doubled backend text', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useCreateCredential('proj-1'), {
      label: 'GitHub',
      login: 'a',
      password: 'b',
    })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося додати пароль. Спробуйте ще раз'),
    )
  })
})

describe('useUpdateCredential', () => {
  it('success toast', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {
      id: '11111111-1111-4111-8111-111111111111',
      projectId: '22222222-2222-4222-8222-222222222222',
      label: 'GitHub',
      login: 'a',
      url: null,
      notes: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } })
    renderProbe(() => useUpdateCredential('proj-1'), {
      id: 'cred-1',
      data: { login: 'a', password: 'b' },
    })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Зміни збережено'))
  })

  it('error toast', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useUpdateCredential('proj-1'), {
      id: 'cred-1',
      data: { login: 'a', password: 'b' },
    })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося зберегти пароль. Спробуйте ще раз'),
    )
  })
})

describe('useDeleteCredential', () => {
  it('success toast', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe(() => useDeleteCredential('proj-1'), 'cred-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Пароль видалено'))
  })

  it('error toast', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useDeleteCredential('proj-1'), 'cred-1')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося видалити пароль. Спробуйте ще раз'),
    )
  })
})

