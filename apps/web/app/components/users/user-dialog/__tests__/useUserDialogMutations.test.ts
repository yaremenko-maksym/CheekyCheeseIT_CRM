/** The writes of the user form: which requests, which lists refresh, how each one ends. */
import { createElement, type ReactNode } from 'react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { get, post, patch, navigate, sameViewer } = vi.hoisted(() => ({
  sameViewer: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),

  navigate: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ api: { get, post, patch } }))
vi.mock('@/context/auth', () => ({ isStillSignedInAs: sameViewer }))
vi.mock('sonner', () => ({ toast: {} }))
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
import { clearSnackbars, useVisibleFeedback } from '@/lib/undo-toast'
import { checkWrite, dropWrite, findWrite, mayStillRun, sendRequest } from '@/lib/user-writes'
import { said } from '@/test/feedback'

const WRITE = 'form-1'

function setup(over: Partial<Parameters<typeof useUserDialogMutations>[0]> = {}) {
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const args = {
    writeId: WRITE,
    isOpen: (): boolean => true,
    onReopen: vi.fn(),
    managerViewer: false,
    viewerId: 'admin-1',
    createdUserId: 'created-1',
    onCreated: vi.fn(),
    onProfileSaved: vi.fn(),
    onMaybeSaved: vi.fn(),
    onUnchanged: vi.fn(),
    onConflict: vi.fn(),
    onStartAgain: vi.fn(),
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
    before: { displayName: 'X', monthlySalary: '1000' },
    ...over,
  }) as unknown as EditSubmit
const text = (body: string | null, ready: boolean) => ({ body, ready, name: 'Ірина' })
const refusal = (status: number, code = 'X') =>
  Object.assign(new Error('refused'), {
    isAxiosError: true,
    response: { status, data: { statusCode: status, code, message: code } },
  })
const LISTS = [['users-admin'], ['users'], ['teams']]
const realNow = Date.now
/** So long after the send that the server is done with it (H-1). */
const later = () => vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 75_000)

beforeEach(async () => {
  vi.resetAllMocks()
  sameViewer.mockResolvedValue(true)
  dropWrite(WRITE)
  for (const of of ['edit-1', 'contract created-1']) await sendRequest(of, async () => {})
  clearSnackbars()
  await loadCatalog('uk')
})
afterEach(() => vi.restoreAllMocks())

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
    expect(said()).toEqual([])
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
      expect(said()).toEqual([text])
      expect(args.onClose).toHaveBeenCalledOnce()
      expect(args.onCreated).not.toHaveBeenCalled()
      expect(navigate).not.toHaveBeenCalled()
    },
  )

  // H-3: the form still guards the page at this moment, and this is its own way out.
  it('a drop with a team opens its page past the leave guard', async () => {
    post.mockResolvedValue({ data: { user: { id: 'd-1' }, teamId: 't-1' } })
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
    await act(() => result.current.contractMutation.mutateAsync(text('Текст', true)))
    expect(patch).toHaveBeenCalledExactlyOnceWith('/users/created-1/contract', {
      bodyMarkdown: 'Текст',
    })
    expect(post).toHaveBeenCalledExactlyOnceWith('/users/created-1/contract/ready')
    expect(said()).toEqual(['Користувача створено, контракт готовий до підписання'])
    expect(args.onClose).toHaveBeenCalledOnce()
    expect(refreshed()).toEqual([['users-admin'], ['users'], expect.arrayContaining(['created-1'])])
  })

  it('a draft with an untouched text sends nothing', async () => {
    const { result } = setup()
    await act(() => result.current.contractMutation.mutateAsync(text(null, false)))
    expect(patch).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    expect(said()).toEqual(['Користувача створено, контракт збережено як чернетку'])
  })

  it('a failed «ready» is not a failed save', async () => {
    const original = refusal(409)
    post.mockRejectedValue(original)
    const { result, args } = setup()
    const error = await act(() =>
      result.current.contractMutation.mutateAsync(text(null, true)).catch((e) => e),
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
    expect(said()).toEqual(['Зміни збережено'])
    expect(args.onClose).toHaveBeenCalledOnce()
  })

  // PR #1876: the proposal cases of main under their own names. The answer also carries a proposal
  // that was open before, so what this save sent decides, not the user the form was opened for.
  describe('a senior share proposal in the answer', () => {
    const answer = (percent: number) => ({
      data: { displayName: 'Y', pendingSeniorShare: { percent }, seniorSharePercent: 30 },
    })
    const before = { displayName: 'X', pendingSeniorShare: { percent: 40 } } as never

    it.each([
      ['announces a pending senior-share proposal instead of the plain toast', {}, 40],
      ['an edit that changes the open proposal announces the new percent', { before }, 45],
      ['the share sent with the same percent as the open proposal announces it', { before }, 40],
      ['a closed form announces its own proposal too', { before, closed: true }, 40],
    ])('%s', async (_, { closed = false, ...over }: { closed?: boolean; before?: never }, sent) => {
      patch.mockResolvedValue(answer(sent))
      const { result, args } = setup({ isOpen: () => !closed })
      await act(() =>
        result.current.updateMutation.mutateAsync(edit({ seniorSharePercent: sent }, over)),
      )
      expect(said()).toEqual([`Збережено. Сеньйору запропоновано ${sent}% замість чинних 30%`])
      expect(args.onClose).toHaveBeenCalledOnce()
    })

    it('an unrelated edit while an older proposal is open gets the plain toast', async () => {
      patch.mockResolvedValue(answer(40))
      const { result } = setup()
      await act(() =>
        result.current.updateMutation.mutateAsync(edit({ displayName: 'Y' }, { before })),
      )
      expect(said()).toEqual(['Зміни збережено'])
    })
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
    ['contract', (r) => r.current.contractMutation.mutateAsync(text('Т', true))],
  ]
  /** The form was sent once and refused: a definite failure is followed by a question too (H-4). */
  const sentOnce = async (r: Hook) => {
    post.mockRejectedValueOnce(refusal(409))
    await act(() => r.current.createMutation.mutateAsync(submit('user')).catch(() => {}))
    expect(sameViewer).not.toHaveBeenCalled()
    post.mockClear()
  }
  const FOLLOWING: [string, (r: Hook) => Promise<unknown>][] = [
    ['create after a refusal', (r) => r.current.createMutation.mutateAsync(submit('user'))],
    ['edit after a refusal', (r) => r.current.updateMutation.mutateAsync(edit({}))],
    [
      'resent create',
      (r) => r.current.createMutation.mutateAsync(submit('user', {}, { afterUnknown: true })),
    ],
    ['contract text', (r) => r.current.contractMutation.mutateAsync(text('Т', false))],
    ['ready mark', (r) => r.current.contractMutation.mutateAsync(text(null, true))],
  ]

  it.each(WRITES)('offline a %s fails at once and is not sent later', async (_, write) => {
    onlineManager.setOnline(false)
    try {
      post.mockRejectedValue(new Error('offline'))
      patch.mockRejectedValue(new Error('offline'))
      const { result } = setup()
      await act(() => write(result).catch(() => {}))
      const sent = post.mock.calls.length + patch.mock.calls.length
      expect(sent).toBe(0)
      onlineManager.setOnline(true)
      await act(() => Promise.resolve())
      expect(post.mock.calls.length + patch.mock.calls.length).toBe(0)
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it.each(FOLLOWING)('%s: asks who is signed in, then sends', async (_, write) => {
    post.mockResolvedValue({ data: {} })
    patch.mockResolvedValue({ data: {} })
    const { result, client } = setup()
    await sentOnce(result)
    await act(() => write(result))
    expect(sameViewer).toHaveBeenCalledExactlyOnceWith(client, 'admin-1')
    expect(post.mock.calls.length + patch.mock.calls.length).toBe(1)
  })

  it.each(FOLLOWING)('%s: another person is signed in, nothing is sent', async (_, write) => {
    sameViewer.mockResolvedValue(false)
    const { result, args } = setup()
    await sentOnce(result)
    const error = await act(() => write(result).catch((e: unknown) => e))
    expect(error).toBeInstanceOf(OtherViewerError)
    expect(post).not.toHaveBeenCalled()
    expect(patch).not.toHaveBeenCalled()
    expect(args.onClose).toHaveBeenCalledOnce()
    expect(said()).toEqual([])
  })

  it.each(FOLLOWING)('%s: no answer to the question, nothing is sent', async (name, write) => {
    sameViewer.mockRejectedValue(new Error('offline'))
    const { result, args } = setup()
    await sentOnce(result)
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
    const [create, edited] = [setup().result, setup().result]
    await act(() => WRITES[0]![1](create))
    await act(() => WRITES[2]![1](edited))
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
      return { data: { id: 'x', user: { id: 'x' }, teamId: 't' } }
    })
    patch.mockImplementation(async () => {
      clearSnackbars()
      return { data: {} }
    })
    const { result, args } = setup()
    await act(() => write(result))
    expect(args.onClose).toHaveBeenCalledOnce()
    expect(args.onCreated).not.toHaveBeenCalled()
    expect(said()).toEqual([])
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

  it.each([
    ['refused', HTTP(403), 'refused'],
    ['without an answer', new Error('offline'), 'unanswered'],
  ])(
    'a manager share %s: the answer to the profile PATCH is told to the form',
    async (_, end, share) => {
      const user = { id: 'edit-1', displayName: 'Y', telegram: 'new' }
      patch.mockResolvedValueOnce({ data: user }).mockRejectedValueOnce(end)
      const { result, args } = setup()
      const data = edit({ displayName: 'Y', managerSharePercent: 45 })
      await act(() => result.current.updateMutation.mutateAsync(data).catch(() => {}))
      expect(args.onProfileSaved).toHaveBeenCalledExactlyOnceWith(user, data, share)
      expect(args.onMaybeSaved).not.toHaveBeenCalled()
    },
  )
})

// Issue: #1872 QA-LOW-1. A second press before the next render sent the form twice.
it.each([
  ['a user', 'createMutation', post, '/users', submit('user')],
  ['a drop', 'createMutation', post, '/users/drops', submit('drop')],
  ['the contract', 'contractMutation', post, '/users/created-1/contract/ready', text(null, true)],
  ['an edit', 'updateMutation', patch, '/users/edit-1', edit({ displayName: 'Y' })],
] as const)('two fast presses for %s send one request', async (_, name, mock, url, data) => {
  mock.mockResolvedValue({ data: { id: 'new-1', user: { id: 'new-1' } } })
  const { result } = setup()
  const press = result.current[name].mutate as (one: unknown) => void
  act(() => {
    press(data)
    press(data)
  })
  await vi.waitFor(() => expect(result.current[name].isSuccess).toBe(true))
  expect(mock.mock.calls.map(([to]) => to)).toEqual([url])
})

describe('what a failed create means', () => {
  it.each([
    [new Error('no answer'), true],
    [refusal(500), true],
    [refusal(503), true],
    [refusal(500, 'USER_SAVED_VIEW_UNAVAILABLE'), false],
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

// Spec §2.9.1: an unsettled write has an entry; a closed form speaks through it.
describe('the entry of a write', () => {
  const NETWORK = new Error('offline')
  const EMAIL = 'new@example.com'
  const createData = submit('user', { email: EMAIL, displayName: 'Нова', role: 'HR' })
  const closed = { isOpen: () => false }
  type Setup = ReturnType<typeof setup>
  const KINDS: [string, string, (r: Setup) => Promise<unknown>, object][] = [
    [
      'create',
      'create',
      ({ result }) => result.current.createMutation.mutateAsync(createData),
      { userId: null, name: 'Нова', email: EMAIL },
    ],
    [
      'edit',
      'edit',
      ({ result }) => result.current.updateMutation.mutateAsync(edit({ displayName: 'Y' })),
      { userId: 'edit-1', name: 'X' },
    ],
    [
      'contract text',
      'contract',
      ({ result }) => result.current.contractMutation.mutateAsync(text('Т', false)),
      { userId: 'created-1', name: 'Ірина' },
    ],
    [
      'ready mark',
      'ready',
      ({ result }) => result.current.contractMutation.mutateAsync(text(null, true)),
      { userId: 'created-1', name: 'Ірина' },
    ],
  ]
  const run = async (view: Setup, write: (r: Setup) => Promise<unknown>) =>
    act(() => write(view).catch(() => {}))
  const snack = () => renderHook(() => useVisibleFeedback()).result.current[0]
  const check = () => act(() => checkWrite(WRITE))

  it.each(KINDS)('%s: pending with its name, gone after a success', async (_, kind, write, who) => {
    let seen: unknown
    const answer = async () => {
      seen = findWrite(WRITE)
      return { data: { id: 'u-9' } }
    }
    post.mockImplementation(answer)
    patch.mockImplementation(answer)
    const view = setup()
    await run(view, write)
    expect(seen).toMatchObject({ kind, state: 'pending', open: true, holdsValues: true, ...who })
    expect((seen as { onOpen: unknown }).onOpen).toBe(view.args.onReopen)
    expect(findWrite(WRITE)).toBeUndefined()
  })

  it.each(KINDS)('%s: a refusal is a failure, no answer is a question', async (_, kind, write) => {
    for (const [error, state] of [
      [refusal(400), 'failed'],
      [NETWORK, 'unknown'],
    ] as const) {
      post.mockRejectedValue(error)
      patch.mockRejectedValue(error)
      await run(setup(), write)
      expect(findWrite(WRITE)).toMatchObject({ kind, state })
      expect(Boolean(findWrite(WRITE)?.onCheck)).toBe(state === 'unknown')
    }
  })

  it('a saved text with a failed «ready» becomes a write of the mark', async () => {
    patch.mockResolvedValue({ data: {} })
    post.mockRejectedValue(NETWORK)
    await run(setup(), ({ result }) => result.current.contractMutation.mutateAsync(text('Т', true)))
    expect(findWrite(WRITE)).toMatchObject({ kind: 'ready', state: 'unknown' })
  })

  it('another person is signed in: no entry is left for them', async () => {
    sameViewer.mockResolvedValue(false)
    await run(setup(), KINDS[3]![2])
    expect(findWrite(WRITE)).toBeUndefined()
  })

  it('another person signs in while the payout details are read: nothing is sent', async () => {
    let read!: (value: unknown) => void
    get.mockReturnValue(new Promise((resolve) => (read = resolve)))
    const before = { displayName: 'X', walletUsdtLabel: 'old' } as never
    const sent = run(setup(), ({ result }) =>
      result.current.updateMutation.mutateAsync(edit({ walletUsdtLabel: 'new' }, { before })),
    )
    await vi.waitFor(() => expect(get).toHaveBeenCalledOnce())
    clearSnackbars()
    read({ data: { user: before } })
    await sent
    expect(patch).not.toHaveBeenCalled()
    expect(findWrite(WRITE)).toBeUndefined()
  })

  // R3-CR-L-2: the live share did not change, so the check says what the answer would have said.
  it.each([
    ['the share', { seniorSharePercent: 40 }, true],
    ['the name', { displayName: 'Y' }, false],
  ])('%s sent without an answer: the check tells of a proposal: %#', async (_, request, told) => {
    patch.mockRejectedValue(NETWORK)
    const before = { displayName: 'X', seniorSharePercent: 30 } as never
    const now = { displayName: 'Y', seniorSharePercent: 30, pendingSeniorShare: { percent: 40 } }
    get.mockResolvedValue({ data: { user: now } })
    const view = setup()
    await run(view, ({ result }) =>
      result.current.updateMutation.mutateAsync(edit(request, { before })),
    )
    await check()
    const proposal = ['Збережено. Сеньйору запропоновано 40% замість чинних 30%']
    expect(said()).toEqual(told ? proposal : ['Зміни збережено: Y'])
    expect(view.args.onClose).toHaveBeenCalledOnce()
    expect(findWrite(WRITE)).toBeUndefined()
  })

  describe('the manager share after a saved profile (H-3)', () => {
    const data = edit(
      { displayName: 'Y', managerSharePercent: 45 },
      { before: { displayName: 'X', managerSharePercent: 30 } as never },
    )
    const share = ['/users/edit-1/manager-share', { managerSharePercent: 45 }]
    const save = (view: Setup, sent = data) =>
      run(view, ({ result }) => result.current.updateMutation.mutateAsync(sent))
    const stored = (managerSharePercent: number, displayName = 'Y') =>
      get.mockResolvedValue({ data: { user: { id: 'edit-1', displayName, managerSharePercent } } })

    it.each([
      ['refused', refusal(403), 'failed'],
      ['no answer', NETWORK, 'unknown'],
    ])('%s: %s', async (_, error, state) => {
      patch.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(error)
      await save(setup())
      expect(findWrite(WRITE)?.state).toBe(state)
    })

    it('nobody could say who is signed in: it was not sent, so it is a failure', async () => {
      patch.mockResolvedValue({ data: {} })
      sameViewer.mockRejectedValue(new Error('offline'))
      await save(setup())
      expect(patch).toHaveBeenCalledOnce()
      expect(findWrite(WRITE)?.state).toBe('failed')
    })

    it.each([
      [45, undefined],
      [30, 'unchanged'],
      [50, 'conflict'],
    ])('the check reads the stored share alone: %i is %s', async (percent, state) => {
      patch.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(NETWORK)
      // The name was changed by someone else since: that says nothing about the share.
      stored(percent, 'Z')
      await save(setup())
      later()
      await check()
      expect(findWrite(WRITE)?.state).toBe(state)
    })

    it('the share alone is one request, and ends as a whole save', async () => {
      patch.mockResolvedValue({ data: {} })
      const view = setup()
      const before = { displayName: 'Y' } as never
      await save(view, edit({ displayName: undefined, managerSharePercent: 45 }, { before }))
      expect(patch.mock.calls).toEqual([share])
      expect(said()).toEqual(['Зміни збережено'])
    })

    it('refused alone: what the form had before is still what the server has', async () => {
      patch.mockRejectedValue(refusal(403))
      const view = setup()
      const sent = edit({ managerSharePercent: 45 })
      await save(view, sent)
      expect(view.args.onProfileSaved).toHaveBeenCalledExactlyOnceWith(sent.before, sent, 'refused')
    })

    it('its age counts from its own send, not from the one of the profile', async () => {
      let clock = realNow()
      vi.spyOn(Date, 'now').mockImplementation(() => clock)
      patch.mockImplementationOnce(async () => {
        clock += 60_000
        return { data: {} }
      })
      patch.mockRejectedValueOnce(NETWORK)
      stored(30)
      await save(setup())
      clock += 74_999
      await check()
      expect(findWrite(WRITE)).toMatchObject({ state: 'unknown', stillRunning: true })
      clock += 1
      await check()
      expect(findWrite(WRITE)?.state).toBe('unchanged')
    })
  })

  it.each(['user', 'drop'] as const)(
    'a %s created behind a closed form: a snackbar with the profile, nothing opens',
    async (kind) => {
      post.mockResolvedValue({ data: { id: 'u-9', user: { id: 'u-9' }, teamId: 't' } })
      const view = setup(closed)
      await run(view, ({ result }) =>
        result.current.createMutation.mutateAsync(submit(kind, { email: EMAIL })),
      )
      expect(view.args.onCreated).not.toHaveBeenCalled()
      expect(navigate).not.toHaveBeenCalled()
      const entry = snack()
      expect(entry?.message).toMatchObject({ values: { email: EMAIL } })
      act(() => entry?.action?.run())
      expect(navigate).toHaveBeenCalledWith({ to: '/profile/$userId', params: { userId: 'u-9' } })
    },
  )

  it('an edit saved behind a closed form names the person', async () => {
    patch.mockResolvedValue({ data: { displayName: 'Y' } })
    await run(setup(closed), KINDS[1]![2])
    expect(snack()?.message).toMatchObject({ values: { displayName: 'Y' } })
    expect(snack()?.action?.label.message).toBe('Відкрити профіль')
  })

  it('«exists»: a resend says the email is taken, so the first request did create', async () => {
    post.mockRejectedValue(refusal(409, 'USER_EMAIL_EXISTS'))
    await run(setup(), ({ result }) =>
      result.current.createMutation.mutateAsync({ ...createData, afterUnknown: true }),
    )
    expect(findWrite(WRITE)).toMatchObject({ state: 'exists', holdsValues: false })
  })

  describe('«Перевірити»', () => {
    it.each([
      [[{ email: 'other@example.com' }, { email: 'NEW@example.com' }], 'exists', false],
      [[{ email: 'other@example.com' }], 'unchanged', true],
    ])('a create is looked up by its email: %j is %s', async (data, state, holdsValues) => {
      post.mockRejectedValue(NETWORK)
      get.mockResolvedValue({ data })
      const { args, ...view } = setup(closed)
      await run({ args, ...view }, KINDS[0]![2])
      await check()
      expect(get).toHaveBeenCalledExactlyOnceWith('/users?archived=all')
      expect(findWrite(WRITE)).toMatchObject({ state, holdsValues })
      if (state === 'exists') return
      // «Створити знову»: the same values, from the first step.
      act(() => findWrite(WRITE)?.onOpen?.())
      expect(args.onStartAgain).toHaveBeenCalledOnce()
      expect(args.onReopen).toHaveBeenCalledOnce()
      expect(findWrite(WRITE)).toBeUndefined()
    })

    const lostEdit = async (over: Parameters<typeof setup>[0], sent: Partial<EditSubmit> = {}) => {
      patch.mockRejectedValue(NETWORK)
      const view = setup(over)
      const data = edit({ displayName: 'Y' }, sent)
      await run(view, ({ result }) => result.current.updateMutation.mutateAsync(data))
      return { ...view, data }
    }
    const profile = (displayName: string) => ({ data: { user: { displayName, id: 'edit-1' } } })

    it('an edit that landed: the lists refresh, the snackbar names it, the form closes', async () => {
      get.mockResolvedValue(profile('Y'))
      const { args, refreshed } = await lostEdit({})
      await check()
      expect(get).toHaveBeenCalledExactlyOnceWith('/users/edit-1')
      expect(findWrite(WRITE)).toBeUndefined()
      expect(refreshed().slice(4)).toEqual([...LISTS, ['user-profile', 'edit-1']])
      expect(snack()?.message).toMatchObject({ values: { displayName: 'Y' } })
      expect(args.onClose).toHaveBeenCalledOnce()
      // A check is no answer: the next edit still waits for the time (R4-H-1).
      expect(mayStillRun('edit-1')).toBe(true)
    })

    // H-1: the first PATCH may still land after the check has read the old values.
    it('«nothing saved» is not believed while the server may be at it', async () => {
      get.mockResolvedValue(profile('X'))
      const { args } = await lostEdit({})
      await check()
      expect(findWrite(WRITE)).toMatchObject({ state: 'unknown', stillRunning: true })
      expect(args.onUnchanged).not.toHaveBeenCalled()
    })

    it('the age counts at the question, not at its answer', async () => {
      get.mockImplementation(async () => {
        later()
        return profile('X')
      })
      const { args } = await lostEdit({})
      await check()
      expect(findWrite(WRITE)).toMatchObject({ state: 'unknown', stillRunning: true })
      expect(args.onUnchanged).not.toHaveBeenCalled()
    })

    it('an edit that did not land keeps the typed values for another save', async () => {
      get.mockResolvedValue(profile('X'))
      const { args } = await lostEdit({})
      later()
      await check()
      expect(findWrite(WRITE)?.state).toBe('unchanged')
      expect(args.onUnchanged).toHaveBeenCalledOnce()
      expect(args.onConflict).not.toHaveBeenCalled()
      expect(args.onClose).not.toHaveBeenCalled()
    })

    it('someone else changed the same field: a conflict, nothing is sent', async () => {
      get.mockResolvedValue(profile('Z'))
      const { args, data, refreshed } = await lostEdit({})
      await check()
      expect(findWrite(WRITE)?.state).toBe('conflict')
      expect(args.onConflict).toHaveBeenCalledExactlyOnceWith(data, profile('Z').data.user)
      expect(mayStillRun('edit-1')).toBe(true)
      // Once for the lost save, once for what the check found.
      expect(refreshed().filter((key) => key?.[0] === 'user-profile')).toHaveLength(2)
      expect(args.onUnchanged).not.toHaveBeenCalled()
      expect(patch).toHaveBeenCalledOnce()
    })

    const contract = (status: string, bodyMarkdown: string) => ({
      data: {
        id: '3f1c1c1e-1111-4111-8111-111111111111',
        userId: '3f1c1c1e-2222-4222-8222-222222222222',
        bodyMarkdown,
        status,
        sourceTemplateId: '3f1c1c1e-3333-4333-8333-333333333333',
        signedContractId: null,
        createdByUserId: '3f1c1c1e-4444-4444-8444-444444444444',
        createdAt: '2026-12-23T10:00:00.000Z',
        updatedAt: '2026-12-23T10:00:00.000Z',
      },
    })
    it.each([
      ['the text is there', text('Т', false), contract('DRAFT', 'Т'), true],
      ['the text is not there', text('Т', false), contract('DRAFT', 'старий'), false],
      ['marked ready', text(null, true), contract('READY_TO_SIGN', 'Т'), true],
      ['still a draft', text(null, true), contract('DRAFT', 'Т'), false],
      ['ready with the text', text('Т', true), contract('READY_TO_SIGN', 'Т'), true],
      ['ready with another text', text('Т', true), contract('READY_TO_SIGN', 'чужий'), false],
    ])('a contract: %s', async (_, sent, answer, saved) => {
      patch.mockRejectedValue(NETWORK)
      post.mockRejectedValue(NETWORK)
      get.mockResolvedValue(answer)
      const view = setup()
      await run(view, ({ result }) => result.current.contractMutation.mutateAsync(sent))
      await check()
      expect(get).toHaveBeenCalledExactlyOnceWith('/users/created-1/contract')
      if (!saved) {
        later()
        await check()
      }
      expect(view.args.onClose).toHaveBeenCalledTimes(saved ? 1 : 0)
      expect(said()).toHaveLength(saved ? 1 : 0)
      expect(view.args.onUnchanged).toHaveBeenCalledTimes(saved ? 0 : 1)
      expect(findWrite(WRITE)?.state).toBe(saved ? undefined : 'unchanged')
    })

    it('a saved text of a contract that is ready by now is not called a draft', async () => {
      patch.mockRejectedValue(NETWORK)
      get.mockResolvedValue(contract('READY_TO_SIGN', 'Т'))
      const view = setup()
      await run(view, ({ result }) => result.current.contractMutation.mutateAsync(text('Т', false)))
      await check()
      expect(said()).toEqual(['Користувача створено, контракт готовий до підписання'])
    })

    it('a contract checked too early is still a question', async () => {
      patch.mockRejectedValue(NETWORK)
      get.mockResolvedValue(contract('DRAFT', 'старий'))
      const view = setup()
      await run(view, ({ result }) => result.current.contractMutation.mutateAsync(text('Т', false)))
      await check()
      expect(findWrite(WRITE)).toMatchObject({ state: 'unknown', stillRunning: true })
      expect(view.args.onUnchanged).not.toHaveBeenCalled()
      expect(view.refreshed().at(-1)).toEqual(expect.arrayContaining(['created-1']))
      expect(view.refreshed()).toHaveLength(4)
      // An edit of the same person is another request, and so is the contract of another one.
      expect(mayStillRun('created-1')).toBe(false)
      expect(mayStillRun('contract created-1')).toBe(true)
    })
  })
})
