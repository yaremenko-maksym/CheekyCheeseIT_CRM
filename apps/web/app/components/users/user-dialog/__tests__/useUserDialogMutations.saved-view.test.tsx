/** A user write that is saved but could not be shown: every UserDialog write refetches on this code only (#1880). */
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UserProfileDto } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
  vi.mocked(api.patch).mockReset()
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

it.each(['createMutation', 'createDropMutation', 'wizardUpdateMutation'] as const)(
  '%s: another error does not refetch the lists',
  async (name) => {
    vi.mocked(api.post).mockRejectedValue({})
    vi.mocked(api.patch).mockRejectedValue({})
    const { result, refreshed } = setup()

    act(() => result.current[name].mutate({} as never))

    await waitFor(() => expect(result.current[name].isError).toBe(true))
    expect(toast.error).toHaveBeenCalledOnce()
    expect(refreshed()).toEqual([])
  },
)

describe('updateMutation with a changed manager share', () => {
  const OTHER_ERROR = {
    response: { status: 404, data: { statusCode: 404, code: 'USER_NOT_FOUND', message: 'x' } },
  }
  const PROFILE = ['/users/user-1', { displayName: 'Y' }]
  const SHARE = ['/users/user-1/manager-share', { managerSharePercent: 45 }]
  const save = async () => {
    const { result, onClose } = setup()
    act(() =>
      result.current.updateMutation.mutate({ displayName: 'Y', managerSharePercent: 45 } as never),
    )
    await waitFor(() => expect(result.current.updateMutation.isError).toBe(true))
    expect(toast.success).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    return vi.mocked(api.patch).mock.calls
  }

  it.each([
    ['the profile only', [SAVED_VIEW_ERROR, null]],
    ['both', [SAVED_VIEW_ERROR, SAVED_VIEW_ERROR]],
    ['the share only', [null, SAVED_VIEW_ERROR]],
  ])('both are saved, this code from %s: the saved text', async (_name, outcomes) => {
    for (const err of outcomes) {
      if (err) vi.mocked(api.patch).mockRejectedValueOnce(err)
      else vi.mocked(api.patch).mockResolvedValueOnce({ data: {} })
    }
    expect(await save()).toEqual([PROFILE, SHARE])
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT)
  })

  it('the profile answers this code, the share fails: the error of the share', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(SAVED_VIEW_ERROR).mockRejectedValueOnce(OTHER_ERROR)
    expect(await save()).toEqual([PROFILE, SHARE])
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      'Профіль збережено, але частку менеджера не збережено',
      { description: 'Користувача не знайдено' },
    )
  })

  it('the profile fails with another error: the share is not sent', async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(OTHER_ERROR)
    expect(await save()).toEqual([PROFILE])
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Користувача не знайдено')
  })
})
