/** A write that is saved while its answer could not be built (#1880): never «not saved». */
import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UserProfileDto } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { SAVED_VIEW_ERROR, SAVED_VIEW_TEXT } from '@/test/saved-view-error'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }))
vi.mock('@/context/auth', () => ({ isStillSignedInAs: () => Promise.resolve(true) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { clearSnackbars } from '@/lib/undo-toast'
import { dropWrite, findWrite, mayStillRun } from '@/lib/user-writes'
import {
  ManagerShareNotSavedError,
  useUserDialogMutations,
  type CreateSubmit,
  type EditSubmit,
} from '../useUserDialogMutations'
import { said } from '@/test/feedback'

const WRITE = 'form-1'
const LISTS = [['users-admin'], ['users'], ['teams']]

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  dropWrite(WRITE)
})

function setup() {
  const queryClient = new QueryClient()
  const refresh = vi.spyOn(queryClient, 'invalidateQueries')
  const args = {
    writeId: WRITE,
    isOpen: () => true,
    onReopen: vi.fn(),
    managerViewer: false,
    viewerId: 'admin-1',
    createdUserId: null,
    onCreated: vi.fn(),
    onProfileSaved: vi.fn(),
    onMaybeSaved: vi.fn(),
    onUnchanged: vi.fn(),
    onConflict: vi.fn(),
    onStartAgain: vi.fn(),
    onClose: vi.fn(),
  }
  const { result } = renderHook(() => useUserDialogMutations(args), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <I18nTestProvider>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </I18nTestProvider>
    ),
  })
  const refreshed = () => refresh.mock.calls.map(([filters]) => filters?.queryKey)
  return { args, result, refreshed }
}

const create = (kind: 'user' | 'drop') =>
  ({ request: { kind, body: { email: 'a@b.c' } }, afterUnknown: false }) as unknown as CreateSubmit
const edit = (request: object) =>
  ({ userId: 'user-1', request, before: { displayName: 'X' } }) as unknown as EditSubmit

describe('create', () => {
  it.each([['user'], ['drop']] as const)(
    'a %s: the catalog text, the lists refetch, the form says that he is there',
    async (kind) => {
      vi.mocked(api.post).mockRejectedValue(SAVED_VIEW_ERROR)
      const { result, args, refreshed } = setup()

      act(() => result.current.createMutation.mutate(create(kind)))

      await waitFor(() => expect(result.current.createMutation.isError).toBe(true))
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT)
      expect(refreshed()).toEqual([...LISTS, ['projects']])
      expect(findWrite(WRITE)).toMatchObject({ state: 'exists', holdsValues: false })
      expect(args.onClose).not.toHaveBeenCalled()
      expect(args.onCreated).not.toHaveBeenCalled()
    },
  )

  it('another refusal does not refetch the lists', async () => {
    vi.mocked(api.post).mockRejectedValue({ response: { status: 403, data: {} } })
    const { result, refreshed } = setup()

    act(() => result.current.createMutation.mutate(create('user')))

    await waitFor(() => expect(result.current.createMutation.isError).toBe(true))
    expect(toast.error).not.toHaveBeenCalled()
    expect(refreshed()).toEqual([])
  })

  it('the account changed meanwhile: the text is not for the new one', async () => {
    let fail!: (error: unknown) => void
    vi.mocked(api.post).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    const { result } = setup()
    act(() => result.current.createMutation.mutate(create('user')))
    await waitFor(() => expect(api.post).toHaveBeenCalled())
    act(() => clearSnackbars())
    act(() => fail(SAVED_VIEW_ERROR))
    await waitFor(() => expect(result.current.createMutation.isError).toBe(true))
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('edit with a changed manager share', () => {
  const OTHER_ERROR = {
    response: { status: 404, data: { statusCode: 404, code: 'USER_NOT_FOUND', message: 'x' } },
  }
  const PROFILE = ['/users/user-1', { displayName: 'Y' }]
  const SHARE = ['/users/user-1/manager-share', { managerSharePercent: 45 }]
  const data = edit({ displayName: 'Y', managerSharePercent: 45 })
  const save = async (...outcomes: (object | null)[]) => {
    for (const error of outcomes) {
      if (error) vi.mocked(api.patch).mockRejectedValueOnce(error)
      else vi.mocked(api.patch).mockResolvedValueOnce({ data: { id: 'user-1' } as UserProfileDto })
    }
    const all = setup()
    const { updateMutation } = all.result.current
    await act(() => updateMutation.mutateAsync(data).catch(() => {}))
    expect(said()).toEqual([])
    expect(all.args.onClose).not.toHaveBeenCalled()
    return { ...all, sent: vi.mocked(api.patch).mock.calls }
  }

  it.each([
    ['the profile only', [SAVED_VIEW_ERROR, null]],
    ['both', [SAVED_VIEW_ERROR, SAVED_VIEW_ERROR]],
    ['the share only', [null, SAVED_VIEW_ERROR]],
  ])('both are saved, this code from %s: the saved text, the form stays', async (_, outcomes) => {
    const { args, refreshed, sent } = await save(...outcomes)
    expect(sent).toEqual([PROFILE, SHARE])
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT)
    expect(args.onProfileSaved).toHaveBeenCalledExactlyOnceWith(null, data, 'saved')
    expect(args.onMaybeSaved).not.toHaveBeenCalled()
    expect(refreshed()).toEqual([...LISTS, ['user-profile', 'user-1']])
    expect(findWrite(WRITE)).toBeUndefined()
    // It is settled: the next save need not wait for it.
    expect(mayStillRun('user-1')).toBe(false)
  })

  it('the profile answers this code, the share fails: the error of the share', async () => {
    const { args, result, sent } = await save(SAVED_VIEW_ERROR, OTHER_ERROR)
    expect(sent).toEqual([PROFILE, SHARE])
    await waitFor(() =>
      expect(result.current.updateMutation.error).toBeInstanceOf(ManagerShareNotSavedError),
    )
    expect(args.onProfileSaved).toHaveBeenCalledExactlyOnceWith(null, data, 'refused')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('the profile fails with another error: the share is not sent', async () => {
    const { args, sent } = await save(OTHER_ERROR)
    expect(sent).toEqual([PROFILE])
    expect(args.onProfileSaved).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })
})
