/**
 * use-credentials.ts — mutation-gate gap-fill (task-i18n-stage3a, Task 2).
 *
 * Before this file none of the four mutation hooks' toast text was
 * exercised by any test — component tests mock the hook module entirely, so
 * the real `onSuccess`/`onError` callbacks never ran under coverage. Pins
 * the exact uk toast text for each hook's success AND error path.
 */
import { render, screen, waitFor } from '@testing-library/react'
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
import { toast } from 'sonner'
import {
  useCreateCredential,
  useUpdateCredential,
  useDeleteCredential,
  useUpdateUserCredential,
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
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <MutationProbe hook={hook} arg={arg} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  return qc
}

const SAVED = {
  id: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  label: 'GitHub',
  login: 'a',
  url: null,
  notes: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
})

describe('useCreateCredential', () => {
  it('success toast', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: {
        id: '11111111-1111-4111-8111-111111111111',
        projectId: '22222222-2222-4222-8222-222222222222',
        label: 'GitHub',
        login: 'a',
        url: null,
        notes: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    })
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
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: {
        id: '11111111-1111-4111-8111-111111111111',
        projectId: '22222222-2222-4222-8222-222222222222',
        label: 'GitHub',
        login: 'a',
        url: null,
        notes: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    })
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

describe('useUpdateUserCredential', () => {
  it('success toast', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: {
        id: '11111111-1111-4111-8111-111111111111',
        projectId: '22222222-2222-4222-8222-222222222222',
        label: 'GitHub',
        login: 'a',
        url: null,
        notes: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    })
    renderProbe(() => useUpdateUserCredential('user-1'), {
      id: 'cred-1',
      data: { login: 'a', password: 'b' },
    })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Зміни збережено'))
  })

  it('error toast', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useUpdateUserCredential('user-1'), {
      id: 'cred-1',
      data: { login: 'a', password: 'b' },
    })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося зберегти пароль. Спробуйте ще раз'),
    )
  })
})

it('a changed password of a person goes to its address, and only the list of that person is read again', async () => {
  vi.mocked(api.patch).mockResolvedValue({ data: SAVED })
  const qc = renderProbe(() => useUpdateUserCredential('user-1'), {
    id: 'cred-1',
    data: { login: 'a' },
  })
  const read = vi.spyOn(qc, 'invalidateQueries')
  await userEvent.click(screen.getByTestId('fire'))
  await waitFor(() => expect(toast.success).toHaveBeenCalled())
  expect(api.patch).toHaveBeenCalledExactlyOnceWith('/users/user-1/credentials/cred-1', {
    login: 'a',
  })
  expect(read).toHaveBeenCalledExactlyOnceWith({ queryKey: ['user-credentials', 'user-1'] })
})

describe('an answer that is not a password is not taken for a saved one', () => {
  const data = { label: 'GitHub', login: 'a', password: 'b' }
  it('a new one', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: {} })
    renderProbe(() => useCreateCredential('proj-1'), data)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(toast.success).not.toHaveBeenCalled()
  })
  it.each([
    ['of a project', () => useUpdateCredential('proj-1')],
    ['of a person', () => useUpdateUserCredential('user-1')],
  ])('a changed one %s', async (_, hook) => {
    vi.mocked(api.patch).mockResolvedValue({ data: {} })
    renderProbe(hook, { id: 'cred-1', data })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(toast.success).not.toHaveBeenCalled()
  })
})
