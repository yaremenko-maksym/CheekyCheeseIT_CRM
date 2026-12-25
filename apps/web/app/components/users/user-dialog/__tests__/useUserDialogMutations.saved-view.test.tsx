/** A user write that is saved but could not be shown: every UserDialog write refetches (#1880). */
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UserProfileDto } from '@crm/shared'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { SAVED_VIEW_ERROR, SAVED_VIEW_TEXT } from '@/test/saved-view-error'

vi.mock('@/lib/axios', () => ({ api: { post: vi.fn(), patch: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { useUserDialogMutations } from '../useUserDialogMutations'

const LISTS = [['users-admin'], ['users'], ['teams'], ['projects']]

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
})

function setup() {
  const queryClient = new QueryClient()
  const refresh = vi.spyOn(queryClient, 'invalidateQueries')
  const onClose = vi.fn()
  const setCurrentStep = vi.fn()
  const { result } = renderHook(
    () =>
      useUserDialogMutations({
        queryClient,
        createdUserId: 'user-1',
        setCreatedUserId: vi.fn(),
        setCurrentStep,
        setHasContract: vi.fn(),
        editingUser: { id: 'user-1' } as UserProfileDto,
        onClose,
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <I18nTestProvider>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </I18nTestProvider>
      ),
    },
  )
  const refreshed = () => refresh.mock.calls.map(([filters]) => filters?.queryKey)
  return { result, refreshed, onClose, setCurrentStep }
}

it.each([
  ['createMutation', 'post', LISTS],
  ['createDropMutation', 'post', LISTS],
  ['wizardUpdateMutation', 'patch', LISTS],
  ['updateMutation', 'patch', [['users-admin'], ['users'], ['teams'], ['user-profile', 'user-1']]],
] as const)('%s: the catalog text, and the lists refetch', async (name, method, keys) => {
  vi.mocked(api[method]).mockRejectedValue(SAVED_VIEW_ERROR)
  const { result, refreshed, onClose, setCurrentStep } = setup()

  act(() => result.current[name].mutate({} as never))

  await waitFor(() => expect(result.current[name].isError).toBe(true))
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT)
  expect(refreshed()).toEqual(keys)
  expect(onClose).not.toHaveBeenCalled()
  expect(setCurrentStep).not.toHaveBeenCalled()
})
