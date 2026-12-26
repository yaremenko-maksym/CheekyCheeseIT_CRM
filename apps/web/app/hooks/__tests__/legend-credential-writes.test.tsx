/** Every write of the legend and the credentials when the server cannot be reached. */
import { act, renderHook, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { request, toast } = vi.hoisted(() => ({
  request: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({
  api: { get: request, put: request, post: request, patch: request, delete: request },
}))
vi.mock('sonner', () => ({ toast }))

import {
  useCreateCredential,
  useDeleteCredential,
  useUpdateCredential,
  useUpdateUserCredential,
} from '../use-credentials'
import { useAddLegendEntry, useUpsertLegend } from '../use-legend'

type Mutation = { mutate: (variables: never) => void }
const update = { id: 'c-1', data: { label: 'Mail' } }
const WRITES: [string, () => Mutation, unknown, unknown[]][] = [
  [
    'legend',
    () => useUpsertLegend('p-1'),
    { values: { fullName: 'Test Person' }, from: null },
    ['legend', 'p-1'],
  ],
  ['legend entry', () => useAddLegendEntry('p-1'), { text: 'Call' }, ['legend', 'p-1']],
  [
    'new credential',
    () => useCreateCredential('p-1'),
    { label: 'Mail', password: 'not-a-real-one' },
    ['credentials', 'p-1'],
  ],
  ['credential', () => useUpdateCredential('p-1'), update, ['credentials', 'p-1']],
  ['deleted credential', () => useDeleteCredential('p-1'), 'c-1', ['credentials', 'p-1']],
  [
    'credential of a user',
    () => useUpdateUserCredential('u-1'),
    update,
    ['user-credentials', 'u-1'],
  ],
]

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
})
afterEach(() => {
  vi.restoreAllMocks()
  onlineManager.setOnline(true)
})

describe.each(WRITES)('%s', (what, hook, variables, list) => {
  function fire() {
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    )
    const { result } = renderHook(hook, { wrapper })
    act(() => result.current.mutate(variables as never))
    return invalidate
  }

  it('a press made offline sends nothing, says so, and is not sent on reconnect', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onlineManager.setOnline(false)
    fire()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Немає з’єднання. Нічого не надіслано.'),
    )
    act(() => onlineManager.setOnline(true))
    expect(request).not.toHaveBeenCalled()
  })

  it('without an answer it claims neither and reads the list again', async () => {
    // The legend is read first; the write after it is the one without an answer.
    const reads = what === 'legend' ? 1 : 0
    if (reads) request.mockResolvedValueOnce({ data: null })
    request.mockRejectedValue(new AxiosError('Network Error'))
    const invalidate = fire()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Сервер не підтвердив запис. Перевірте, чи він зберігся, перш ніж надсилати ще раз.',
      ),
    )
    expect(request).toHaveBeenCalledTimes(reads + 1)
    expect(toast.success).not.toHaveBeenCalled()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: list })
  })
})
