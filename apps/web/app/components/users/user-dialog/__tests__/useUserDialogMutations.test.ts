/** The writes of the user form: which requests, which lists refresh, how each one ends. */
import { createElement, type ReactNode } from 'react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { post, patch, toastSuccess, navigate, sameViewer } = vi.hoisted(() => ({
  sameViewer: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  toastSuccess: vi.fn(),
  navigate: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ api: { post, patch } }))
vi.mock('@/context/auth', () => ({ isStillSignedInAs: sameViewer }))
vi.mock('sonner', () => ({ toast: { success: toastSuccess } }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

import {
  ContractNotReadyError,
  createFailure,
  isUnknownOutcome,
  ManagerShareNotSavedError,
  NotSentError,
  OtherViewerError,
  useUserDialogMutations,
  type CreateSubmit,
  type EditSubmit,
} from '../useUserDialogMutations'
import { clearSnackbars } from '@/lib/undo-toast'

function setup(over: Partial<Parameters<typeof useUserDialogMutations>[0]> = {}) {
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const args = {
    managerViewer: false,
    viewerId: 'admin-1',
    createdUserId: 'created-1',
    onCreated: vi.fn(),
    onSaved: vi.fn(),
    onMaybeSaved: vi.fn(),
    onClose: vi.fn(),
    ...over,
  }
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(I18nTestProvider, null, createElement(QueryClientProvider, { client }, children))
  const { result } = renderHook(() => useUserDialogMutations(args), { wrapper })
  const refreshed = () => invalidate.mock.calls.map(([filter]) => filter?.queryKey)
  return { args, result, refreshed, client }
}

const submit = (
  kind: 'user' | 'drop',
  body: Record<string, unknown> = {},
  over: Partial<CreateSubmit> = {},
) => ({ request: { kind, body }, afterUnknown: false, ...over }) as unknown as CreateSubmit
const edit = (request: object, over: Partial<EditSubmit> = {}) =>
  ({
    userId: 'edit-1',
    request,
    created: false,
    afterUnknown: false,
    ...over,
  }) as unknown as EditSubmit
const refusal = (status: number, code = 'X') =>
  Object.assign(new Error('refused'), {
    isAxiosError: true,
    response: { status, data: { statusCode: status, code, message: code } },
  })
const LISTS = [['users-admin'], ['users'], ['teams']]

beforeEach(async () => {
  vi.resetAllMocks()
  sameViewer.mockResolvedValue(true)
  await loadCatalog('uk')
})

describe('create', () => {
  it('a user who signs a contract: his id goes to the result, no toast, no close', async () => {
    post.mockResolvedValue({ data: { id: 'u-9' } })
    const { result, args, refreshed } = setup()
    await act(() => result.current.createMutation.mutateAsync(submit('user', { role: 'JUNIOR' })))
    expect(post).toHaveBeenCalledExactlyOnceWith('/users', { role: 'JUNIOR' })
    expect(args.onCreated).toHaveBeenCalledExactlyOnceWith(
      'u-9',
      submit('user', { role: 'JUNIOR' }),
    )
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

  // H-3: the form still guards the page at this moment, and this is its own way out.
  it('a drop with a team opens its page past the leave guard', async () => {
    post.mockResolvedValue({ data: { user: { id: 'd-1' }, team: { id: 't-1' } } })
    const { result } = setup()
    await act(() => result.current.createMutation.mutateAsync(submit('drop')))
    expect(navigate).toHaveBeenCalledExactlyOnceWith({
      to: '/team/$teamId',
      params: { teamId: 't-1' },
      ignoreBlocker: true,
    })
  })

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
  const save = (
    result: ReturnType<typeof setup>['result'],
    data: object,
    over: Partial<EditSubmit> = {},
  ) =>
    act(() => result.current.updateMutation.mutateAsync(edit(data, over)).catch((e: unknown) => e))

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

// H-4: an offline press used to be parked and sent after a reconnect, maybe by another account.
describe('who and when', () => {
  type Hook = ReturnType<typeof setup>['result']
  const WRITES: [string, (r: Hook) => Promise<unknown>][] = [
    ['create', (r) => r.current.createMutation.mutateAsync(submit('user', { role: 'HR' }))],
    ['drop', (r) => r.current.createMutation.mutateAsync(submit('drop'))],
    ['edit', (r) => r.current.updateMutation.mutateAsync(edit({ displayName: 'Y' }))],
    ['contract', (r) => r.current.contractMutation.mutateAsync({ body: 'Т', ready: true })],
  ]
  const FOLLOWING: [string, (r: Hook) => Promise<unknown>][] = [
    [
      'resent create',
      (r) => r.current.createMutation.mutateAsync(submit('user', {}, { afterUnknown: true })),
    ],
    ['resent edit', (r) => r.current.updateMutation.mutateAsync(edit({}, { afterUnknown: true }))],
    [
      'PATCH after a create',
      (r) => r.current.updateMutation.mutateAsync(edit({}, { created: true })),
    ],
    ['contract text', (r) => r.current.contractMutation.mutateAsync({ body: 'Т', ready: false })],
    ['ready mark', (r) => r.current.contractMutation.mutateAsync({ body: null, ready: true })],
  ]

  it.each(WRITES)('offline a %s fails at once and is not sent later', async (_, write) => {
    onlineManager.setOnline(false)
    try {
      post.mockRejectedValue(new Error('offline'))
      patch.mockRejectedValue(new Error('offline'))
      const { result } = setup()
      await act(() => write(result).catch(() => {}))
      const sent = post.mock.calls.length + patch.mock.calls.length
      expect(sent).toBe(1)
      onlineManager.setOnline(true)
      await act(() => Promise.resolve())
      expect(post.mock.calls.length + patch.mock.calls.length).toBe(sent)
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it.each(FOLLOWING)('%s: asks who is signed in, then sends', async (_, write) => {
    post.mockResolvedValue({ data: {} })
    patch.mockResolvedValue({ data: {} })
    const { result, client } = setup()
    await act(() => write(result))
    expect(sameViewer).toHaveBeenCalledExactlyOnceWith(client, 'admin-1')
    expect(post.mock.calls.length + patch.mock.calls.length).toBe(1)
  })

  it.each(FOLLOWING)('%s: another person is signed in, nothing is sent', async (_, write) => {
    sameViewer.mockResolvedValue(false)
    const { result, args } = setup()
    const error = await act(() => write(result).catch((e: unknown) => e))
    expect(error).toBeInstanceOf(OtherViewerError)
    expect(post).not.toHaveBeenCalled()
    expect(patch).not.toHaveBeenCalled()
    expect(args.onClose).toHaveBeenCalledOnce()
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it.each(FOLLOWING)('%s: no answer to the question, nothing is sent', async (name, write) => {
    sameViewer.mockRejectedValue(new Error('offline'))
    const { result, args } = setup()
    const error = await act(() => write(result).catch((e: unknown) => e))
    expect(post).not.toHaveBeenCalled()
    expect(patch).not.toHaveBeenCalled()
    expect(args.onClose).not.toHaveBeenCalled()
    // Only a resend leaves an earlier request in doubt.
    const cause = error instanceof ContractNotReadyError ? error.original : error
    expect(cause).toBeInstanceOf(NotSentError)
    expect(isUnknownOutcome(cause)).toBe(name.startsWith('resent'))
  })

  it('the first create and the first save of an edit ask nothing', async () => {
    post.mockResolvedValue({ data: {} })
    patch.mockResolvedValue({ data: {} })
    const { result } = setup()
    await act(() => WRITES[0]![1](result))
    await act(() => WRITES[2]![1](result))
    expect(sameViewer).not.toHaveBeenCalled()
  })

  it('the manager share is a second write: another person sends none of it', async () => {
    patch.mockResolvedValue({ data: {} })
    sameViewer.mockResolvedValue(false)
    const { result, args } = setup()
    const data = edit({ displayName: 'Y', managerSharePercent: 45 })
    const error = await act(() =>
      result.current.updateMutation.mutateAsync(data).catch((e: unknown) => e),
    )
    expect(error).toBeInstanceOf(OtherViewerError)
    expect(patch).toHaveBeenCalledExactlyOnceWith('/users/edit-1', { displayName: 'Y' })
    expect(args.onClose).toHaveBeenCalledOnce()
  })

  it.each(WRITES)('a %s answered after the account changed says nothing', async (_, write) => {
    post.mockImplementation(async () => {
      clearSnackbars()
      return { data: { id: 'x', user: { id: 'x' }, team: { id: 't' } } }
    })
    patch.mockImplementation(async () => {
      clearSnackbars()
      return { data: {} }
    })
    const { result, args } = setup()
    await act(() => write(result))
    expect(args.onClose).toHaveBeenCalledOnce()
    expect(args.onCreated).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })
})

// The baseline of the next save: what the server may hold by now.
describe('a save that may have landed', () => {
  const HTTP = (status: number) => ({ isAxiosError: true, response: { status, data: {} } })
  it.each([
    ['no answer', new Error('offline'), true],
    ['a gateway error', HTTP(504), true],
    ['a refusal', HTTP(403), false],
  ])('%s: told to the form %s', async (_, failure, told) => {
    patch.mockRejectedValue(failure)
    const { result, args } = setup()
    const data = edit({ displayName: 'Y' })
    await act(() => result.current.updateMutation.mutateAsync(data).catch(() => {}))
    expect(vi.mocked(args.onMaybeSaved).mock.calls).toEqual(told ? [[data]] : [])
  })

  it('only the manager share was refused: the profile did land', async () => {
    patch.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(HTTP(403))
    const { result, args } = setup()
    const data = edit({ displayName: 'Y', managerSharePercent: 45 })
    await act(() => result.current.updateMutation.mutateAsync(data).catch(() => {}))
    expect(args.onMaybeSaved).toHaveBeenCalledExactlyOnceWith(data)
  })
})

describe('a user created in this form', () => {
  it('a save goes back to the form: a toast, no close', async () => {
    patch.mockResolvedValue({ data: { id: 'created-1', seniorSharePercent: 40 } })
    const { result, args } = setup()
    const data = edit({ displayName: 'Y' }, { userId: 'created-1', created: true })
    await act(() => result.current.updateMutation.mutateAsync(data))
    expect(patch).toHaveBeenCalledExactlyOnceWith('/users/created-1', { displayName: 'Y' })
    expect(args.onSaved).toHaveBeenCalledExactlyOnceWith(
      { id: 'created-1', seniorSharePercent: 40 },
      data,
    )
    expect(args.onClose).not.toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Зміни збережено')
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
