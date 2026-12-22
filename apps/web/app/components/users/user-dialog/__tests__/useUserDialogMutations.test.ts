/** The writes of the user form: which requests, which lists refresh, how each one ends. */
import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { post, patch, toastSuccess, navigate } = vi.hoisted(() => ({
  post: vi.fn(),
  patch: vi.fn(),
  toastSuccess: vi.fn(),
  navigate: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ api: { post, patch } }))
vi.mock('sonner', () => ({ toast: { success: toastSuccess } }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

import {
  ContractNotReadyError,
  createFailure,
  isUnknownOutcome,
  ManagerShareNotSavedError,
  useUserDialogMutations,
  type CreateSubmit,
} from '../useUserDialogMutations'

function setup(over: Partial<Parameters<typeof useUserDialogMutations>[0]> = {}) {
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const args = {
    managerViewer: false,
    editingId: 'edit-1',
    createdUserId: 'created-1',
    onCreated: vi.fn(),
    onClose: vi.fn(),
    ...over,
  }
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(I18nTestProvider, null, createElement(QueryClientProvider, { client }, children))
  const { result } = renderHook(() => useUserDialogMutations(args), { wrapper })
  const refreshed = () => invalidate.mock.calls.map(([filter]) => filter?.queryKey)
  return { args, result, refreshed }
}

const submit = (kind: 'user' | 'drop', body: Record<string, unknown> = {}) =>
  ({ request: { kind, body }, addresses: '', afterUnknown: false }) as unknown as CreateSubmit
const refusal = (status: number, code = 'X') =>
  Object.assign(new Error('refused'), {
    isAxiosError: true,
    response: { status, data: { statusCode: status, code, message: code } },
  })
const LISTS = [['users-admin'], ['users'], ['teams']]

beforeEach(async () => {
  vi.resetAllMocks()
  await loadCatalog('uk')
})

describe('create', () => {
  it('a user who signs a contract: his id goes to the result, no toast, no close', async () => {
    post.mockResolvedValue({ data: { id: 'u-9' } })
    const { result, args, refreshed } = setup()
    await act(() => result.current.createMutation.mutateAsync(submit('user', { role: 'JUNIOR' })))
    expect(post).toHaveBeenCalledExactlyOnceWith('/users', { role: 'JUNIOR' })
    expect(args.onCreated).toHaveBeenCalledExactlyOnceWith('u-9')
    expect(args.onClose).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(refreshed()).toEqual([...LISTS, ['projects']])
  })

  it.each([
    [false, { role: 'MANAGER' }, 'Користувача створено'],
    [true, { role: 'SENIOR', teamMode: 'CREATE_NEW' }, 'Користувача створено'],
    [true, { role: 'SENIOR', teamMode: 'JOIN_DROP_TEAM' }, 'Сеньйора додано до команди дропа'],
  ])(
    'without a contract step (manager viewer %s, %o): a toast and close',
    async (managerViewer, body, text) => {
      post.mockResolvedValue({ data: { id: 'u-9' } })
      const { result, args } = setup({ managerViewer })
      await act(() => result.current.createMutation.mutateAsync(submit('user', body)))
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith(text, { duration: 4500 })
      expect(args.onClose).toHaveBeenCalledOnce()
      expect(args.onCreated).not.toHaveBeenCalled()
      expect(navigate).not.toHaveBeenCalled()
    },
  )

  it('a drop without a team in the answer opens no page', async () => {
    post.mockResolvedValue({ data: { user: { id: 'd-1' } } })
    const { result, args } = setup()
    await act(() => result.current.createMutation.mutateAsync(submit('drop')))
    expect(post).toHaveBeenCalledExactlyOnceWith('/users/drops', {})
    expect(args.onClose).toHaveBeenCalledOnce()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('a failure refreshes the lists too: the user may be there', async () => {
    post.mockRejectedValue(refusal(500))
    const { result, args, refreshed } = setup()
    await act(() => result.current.createMutation.mutateAsync(submit('user')).catch(() => {}))
    expect(refreshed()).toEqual([...LISTS, ['projects']])
    expect(args.onClose).not.toHaveBeenCalled()
  })
})

describe('contract', () => {
  it('ready with a changed text: PATCH, then POST ready', async () => {
    const { result, args, refreshed } = setup()
    await act(() => result.current.contractMutation.mutateAsync({ body: 'Текст', ready: true }))
    expect(patch).toHaveBeenCalledExactlyOnceWith('/users/created-1/contract', {
      bodyMarkdown: 'Текст',
    })
    expect(post).toHaveBeenCalledExactlyOnceWith('/users/created-1/contract/ready')
    expect(toastSuccess).toHaveBeenCalledExactlyOnceWith(
      'Користувача створено, контракт готовий до підписання',
      { duration: 4500 },
    )
    expect(args.onClose).toHaveBeenCalledOnce()
    expect(refreshed()).toEqual([['users-admin'], ['users'], expect.arrayContaining(['created-1'])])
  })

  it('a draft with an untouched text sends nothing', async () => {
    const { result } = setup()
    await act(() => result.current.contractMutation.mutateAsync({ body: null, ready: false }))
    expect(patch).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalledExactlyOnceWith(
      'Користувача створено, контракт збережено як чернетку',
      { duration: 4500 },
    )
  })

  it('a failed «ready» is not a failed save', async () => {
    const original = refusal(409)
    post.mockRejectedValue(original)
    const { result, args } = setup()
    const error = await act(() =>
      result.current.contractMutation.mutateAsync({ body: null, ready: true }).catch((e) => e),
    )
    expect(error).toBeInstanceOf(ContractNotReadyError)
    expect(error.original).toBe(original)
    expect(args.onClose).not.toHaveBeenCalled()
  })
})

describe('edit', () => {
  const save = (result: ReturnType<typeof setup>['result'], data: object) =>
    act(() => result.current.updateMutation.mutateAsync(data).catch((e: unknown) => e))

  it('one PATCH, the lists, a toast and close', async () => {
    patch.mockResolvedValue({ data: {} })
    const { result, args, refreshed } = setup()
    await save(result, { displayName: 'Y' })
    expect(patch).toHaveBeenCalledExactlyOnceWith('/users/edit-1', { displayName: 'Y' })
    expect(refreshed()).toEqual([...LISTS, ['user-profile', 'edit-1']])
    expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Зміни збережено')
    expect(args.onClose).toHaveBeenCalledOnce()
  })

  it('a proposed senior share is announced instead of «saved»', async () => {
    patch.mockResolvedValue({
      data: { pendingSeniorShare: { percent: 40 }, seniorSharePercent: 30 },
    })
    const { result } = setup()
    await save(result, {})
    expect(toastSuccess).toHaveBeenCalledExactlyOnceWith(
      'Збережено. Сеньйору запропоновано 40% замість чинних 30%',
    )
  })

  // PR #1611 round 1 (SO-4, CR-M-2): the profile PATCH saved, the share PATCH after it failed.
  it('a failed share PATCH is told apart from a failed profile, and the lists refresh', async () => {
    const original = refusal(409)
    patch.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(original)
    const { result, args, refreshed } = setup()
    const error = await save(result, { displayName: 'Y', managerSharePercent: 45 })
    expect(patch.mock.calls).toEqual([
      ['/users/edit-1', { displayName: 'Y' }],
      ['/users/edit-1/manager-share', { managerSharePercent: 45 }],
    ])
    expect(error).toBeInstanceOf(ManagerShareNotSavedError)
    expect((error as ManagerShareNotSavedError).original).toBe(original)
    expect(refreshed()).toEqual([...LISTS, ['user-profile', 'edit-1']])
    expect(args.onClose).not.toHaveBeenCalled()
  })
})

describe('what a failed create means', () => {
  it.each([
    [new Error('no answer'), true],
    [refusal(500), true],
    [refusal(503), true],
    [refusal(499), false],
    [refusal(409), false],
  ])('%s: unknown %s', (error, unknown) => {
    expect(isUnknownOutcome(error)).toBe(unknown)
  })

  it.each([
    [refusal(502, 'USER_EMAIL_EXISTS'), true, 'unknown'],
    [refusal(409, 'USER_EMAIL_EXISTS'), false, 'email-taken'],
    [refusal(409, 'USER_EMAIL_EXISTS'), true, 'exists'],
    [refusal(409, 'EMAIL_TAKEN_BY_ANOTHER_USER'), true, 'address-taken'],
    [refusal(409, 'EMAIL_ALREADY_IN_USE'), false, 'address-taken'],
    [refusal(403, 'FORBIDDEN'), false, 'refused'],
  ])('%# after an unknown outcome %s: %s', (error, afterUnknown, meaning) => {
    expect(createFailure(error, afterUnknown)).toBe(meaning)
  })
})
