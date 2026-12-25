import { QueryClient } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: { get } }))

import type { Write } from '../user-writes'

const KEY = 'users-writes'
type Store = typeof import('../user-writes')
let store: Store
let clearSnackbars: () => void
let snackbar: typeof import('../undo-toast').snackbar

const write = (over: Partial<Write> = {}): Write => ({
  id: 'w',
  kind: 'edit',
  state: 'pending',
  userId: 'u-1',
  name: 'Ірина',
  open: false,
  holdsValues: true,
  ...over,
})
const stored = () => JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
/** What a page load does to a module store. */
const load = async () => {
  vi.resetModules()
  store = await import('../user-writes')
  ;({ clearSnackbars, snackbar } = await import('../undo-toast'))
}

beforeEach(async () => {
  vi.resetAllMocks()
  sessionStorage.clear()
  await load()
})

describe('the entries', () => {
  it('stand newest first; a new write of the same container takes the old one’s place', () => {
    const { result } = renderHook(() => store.useWrites())
    act(() => {
      store.putWrite(write({ id: 'a' }))
      store.putWrite(write({ id: 'b' }))
      store.putWrite(write({ id: 'a', state: 'failed' }))
    })
    expect(result.current.map(({ id, state }) => [id, state])).toEqual([
      ['a', 'failed'],
      ['b', 'pending'],
    ])
    act(() => store.dropWrite('a'))
    expect(result.current.map(({ id }) => id)).toEqual(['b'])
  })

  it('a patch or a drop of a settled write tells nobody', () => {
    store.putWrite(write())
    const seen = vi.fn()
    renderHook(() => seen(store.useWrites()))
    seen.mockClear()
    act(() => {
      store.patchWrite('gone', { open: true })
      store.dropWrite('gone')
    })
    expect(seen).not.toHaveBeenCalled()
    expect(store.findWrite('gone')).toBeUndefined()
  })

  it('a patch leaves the others as they are', () => {
    store.putWrite(write({ id: 'a' }))
    store.putWrite(write({ id: 'b' }))
    store.patchWrite('a', { state: 'failed' })
    expect(store.findWrite('a')?.state).toBe('failed')
    expect(store.findWrite('b')).toMatchObject({ id: 'b', state: 'pending' })
  })

  it('a snackbar of the same person leaves them alone', () => {
    store.putWrite(write())
    snackbar({ message: { id: 'saved' } })
    expect(store.findWrite('w')).toBeDefined()
  })

  it('another account sees none of them, in memory or in storage', () => {
    store.restoreWrites('admin-1')
    store.putWrite(write())
    expect(stored()).not.toBeNull()
    clearSnackbars()
    expect(store.findWrite('w')).toBeUndefined()
    expect(stored()).toBeNull()
  })
})

describe('the container of a write', () => {
  it('open and closed go into the entry; an unmount leaves only what the server can answer', () => {
    const { result, rerender, unmount } = renderHook(
      ({ open }) => store.useContainerWrite('w', open),
      { initialProps: { open: true } },
    )
    expect(result.current.isOpen.current).toBe(true)
    const onCheck = vi.fn()
    act(() => store.putWrite(write({ open: true, onOpen: vi.fn(), onRetry: vi.fn(), onCheck })))
    expect(result.current.write?.id).toBe('w')
    rerender({ open: false })
    expect(result.current.isOpen.current).toBe(false)
    expect(store.findWrite('w')?.open).toBe(false)
    rerender({ open: true })
    const { isOpen } = result.current
    unmount()
    expect(isOpen.current).toBe(false)
    expect(store.findWrite('w')).toMatchObject({ open: false, holdsValues: false, onCheck })
    expect(store.findWrite('w')?.onOpen).toBeUndefined()
    expect(store.findWrite('w')?.onRetry).toBeUndefined()
  })
})

describe('the write of a container', () => {
  it('is its own one, also under a newer write; another id lets go of the last', () => {
    const { result, rerender } = renderHook(({ id }) => store.useContainerWrite(id, true), {
      initialProps: { id: 'w' },
    })
    act(() => {
      store.putWrite(write({ open: true }))
      store.putWrite(write({ id: 'newer' }))
    })
    expect(result.current.write?.id).toBe('w')
    rerender({ id: 'other' })
    expect(store.findWrite('w')).toMatchObject({ open: false, holdsValues: false })
  })
})

describe('a check', () => {
  it('runs once at a time, then takes its step', async () => {
    let answer!: (settle: () => void) => void
    const onCheck = vi.fn(() => new Promise<() => void>((resolve) => (answer = resolve)))
    store.putWrite(write({ state: 'unknown', onCheck, checkFailed: true }))
    const running = store.checkWrite('w')
    void store.checkWrite('w')
    expect(onCheck).toHaveBeenCalledOnce()
    expect(store.findWrite('w')).toMatchObject({ checking: true, checkFailed: false })
    const settle = vi.fn(() => store.findWrite('w')?.checking)
    answer(settle)
    await running
    expect(settle).toHaveReturnedWith(false)
  })

  it('without an answer says so, and can be asked again', async () => {
    const onCheck = vi.fn().mockRejectedValue(new Error('offline'))
    store.putWrite(write({ state: 'unknown', onCheck }))
    await store.checkWrite('w')
    expect(store.findWrite('w')).toMatchObject({
      state: 'unknown',
      checking: false,
      checkFailed: true,
    })
    await store.checkWrite('w')
    expect(onCheck).toHaveBeenCalledTimes(2)
  })

  it('changes nothing once its entry was hidden, and nothing without a question', async () => {
    const settle = vi.fn()
    store.putWrite(write({ onCheck: async () => settle }))
    const running = store.checkWrite('w')
    store.dropWrite('w')
    await running
    expect(settle).not.toHaveBeenCalled()
    store.putWrite(write())
    await store.checkWrite('w')
    await store.checkWrite('gone')
    expect(store.findWrite('w')?.checking).toBeUndefined()
  })
})

describe('a page reload', () => {
  it('keeps the kind, the user id and whether it failed: no name, no email, no value', () => {
    store.restoreWrites('admin-1')
    store.putWrite(write({ id: 'c', kind: 'create', userId: null, email: 'new@example.com' }))
    store.putWrite(write({ state: 'failed' }))
    expect(stored()).toEqual({
      viewer: 'admin-1',
      writes: [
        { kind: 'edit', userId: 'u-1', failed: true },
        { kind: 'create', userId: null, failed: false },
      ],
    })
    store.dropWrite('c')
    store.dropWrite('w')
    expect(stored()).toBeNull()
  })

  it('does not keep what an open form already said, nor a user found by a check', () => {
    store.restoreWrites('admin-1')
    store.putWrite(write({ open: true, state: 'failed' }))
    store.putWrite(write({ id: 'e', kind: 'create', state: 'exists' }))
    expect(stored()).toBeNull()
    store.putWrite(write({ open: true, state: 'pending' }))
    expect(stored().writes).toHaveLength(1)
  })

  it('brings them back once, under what is new by then', async () => {
    store.restoreWrites('admin-1')
    store.putWrite(write({ kind: 'archive' }))
    store.putWrite(write({ id: 'f', state: 'failed' }))
    await load()
    store.putWrite(write({ id: 'new' }))
    store.restoreWrites('admin-1')
    store.restoreWrites('admin-1')
    const { result } = renderHook(() => store.useWrites())
    expect(result.current.map(({ kind, state, reloaded }) => [kind, state, reloaded])).toEqual([
      ['edit', 'pending', undefined],
      ['edit', 'failed', true],
      ['archive', 'unknown', true],
    ])
    expect(result.current[1]).toMatchObject({
      userId: 'u-1',
      name: '',
      open: false,
      holdsValues: false,
    })
    expect(new Set(result.current.map(({ id }) => id)).size).toBe(3)
  })

  it.each([
    ['another person’s', JSON.stringify({ viewer: 'x', writes: [{ kind: 'edit', userId: 'u' }] })],
    ['unreadable', '{'],
  ])('%s storage restores nothing', (_, value) => {
    sessionStorage.setItem(KEY, value)
    store.restoreWrites('admin-1')
    const { result } = renderHook(() => store.useWrites())
    expect(result.current).toEqual([])
    expect(stored()).toBeNull()
  })

  it('works without storage', () => {
    store.restoreWrites('admin-1')
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => store.putWrite(write())).not.toThrow()
    expect(store.findWrite('w')).toBeDefined()
    spy.mockRestore()
  })
})

// H-1: a second PATCH must not race one the server may still carry out.
describe('an edit nobody knows the outcome of', () => {
  const NO_ANSWER = new Error('network')
  const refusal = (status: number) => ({ isAxiosError: true, response: { status, data: {} } })
  const send = (error: unknown, of = 'u-1') =>
    store.sendRequest(of, () => Promise.reject(error)).catch(() => {})
  const START = 1_800_000_000_000
  const at = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(START + ms)
  beforeEach(() => at(0))
  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['just sent', 0, true],
    ['at 74.999 s', 74_999, true],
    ['at 75 s', 75_000, false],
    ['the clock was set back since', -1, false],
  ])('the server may still work on it: %s, %i ms', async (_, age, running) => {
    await send(NO_ANSWER)
    at(age)
    expect(store.mayStillRun('u-1')).toBe(running)
  })

  it('runs from its send, not from the failure; the answer or the error goes through', async () => {
    let seen: boolean | undefined
    const answer = store.sendRequest('u-1', async () => {
      seen = store.mayStillRun('u-1')
      return 'answer'
    })
    expect(await answer).toBe('answer')
    expect(seen).toBe(true)
    await expect(store.sendRequest('u-1', () => Promise.reject(NO_ANSWER))).rejects.toBe(NO_ANSWER)
  })

  it.each([
    ['a refusal', refusal(409), false],
    ['a server error', refusal(502), true],
    ['no answer', NO_ANSWER, true],
  ])('%s: it may still run %s', async (_, error, running) => {
    await send(error)
    expect(store.mayStillRun('u-1')).toBe(running)
    expect(store.mayStillRun('u-2')).toBe(false)
    await store.sendRequest('u-1', async () => {})
    expect(store.mayStillRun('u-1')).toBe(false)
  })

  // R4-H-1: the entry above the list is news about the request, not the request.
  it('outlives its entry, a check of it and the page', async () => {
    store.restoreWrites('admin-1')
    store.putWrite(write({ state: 'unknown', onCheck: async () => () => store.dropWrite('w') }))
    await send(NO_ANSWER)
    await store.checkWrite('w')
    expect(store.findWrite('w')).toBeUndefined()
    expect(store.mayStillRun('u-1')).toBe(true)
    await load()
    store.restoreWrites('admin-1')
    expect(store.mayStillRun('u-1')).toBe(true)
    at(75_000)
    expect(store.mayStillRun('u-1')).toBe(false)
  })

  // SR-L-2 (PR #1857): the ids of one account stayed in the tab of the next one.
  it('belongs to who sent it: for another account it is gone, from the storage too', async () => {
    store.restoreWrites('admin-1')
    let fail!: (error: unknown) => void
    const late = store.sendRequest('u-1', () => new Promise((_, reject) => (fail = reject)))
    clearSnackbars()
    store.restoreWrites('admin-2')
    expect(store.mayStillRun('u-1')).toBe(false)
    expect(sessionStorage.getItem('users-running')).toBeNull()
    await send(NO_ANSWER, 'u-1')
    // The late answer of the first account ends nothing of the second one.
    fail(refusal(403))
    await late.catch(() => {})
    expect(store.mayStillRun('u-1')).toBe(true)
    expect(Object.keys(JSON.parse(sessionStorage.getItem('users-running') ?? '{}'))).toEqual([
      'admin-2 u-1',
    ])
  })

  it('a reload under another account drops what the last page left', async () => {
    store.restoreWrites('admin-1')
    await send(NO_ANSWER)
    await load()
    store.restoreWrites('admin-10')
    expect(sessionStorage.getItem('users-running')).toBeNull()
  })

  it('leaves ids and times behind, nothing typed, and no old ones', async () => {
    store.restoreWrites('admin-1')
    await send(NO_ANSWER)
    const kept = () => JSON.parse(sessionStorage.getItem('users-running') ?? 'null')
    expect(kept()).toEqual({ 'admin-1 u-1': START })
    at(75_000)
    await send(NO_ANSWER, 'u-2')
    expect(kept()).toEqual({ 'admin-1 u-2': START + 75_000 })
    await store.sendRequest('u-2', async () => {})
    expect(kept()).toBeNull()
  })

  it('an unreadable storage, or none, holds nobody', async () => {
    sessionStorage.setItem('users-running', '{')
    await load()
    expect(store.mayStillRun('u-1')).toBe(false)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    await send(NO_ANSWER)
    expect(store.mayStillRun('u-1')).toBe(true)
  })

  it.each<[Partial<Write>, boolean]>([
    [{ state: 'pending' }, true],
    [{ state: 'unknown' }, true],
    [{ state: 'failed' }, false],
    [{ state: 'unchanged' }, false],
    [{ state: 'conflict' }, false],
    [{ kind: 'archive' }, false],
    [{ userId: 'u-2' }, false],
  ])('%j holds the next edit of u-1: %s', (over, held) => {
    expect(store.isUnsettledEdit(write(over), 'u-1')).toBe(held)
  })

  it.each<[Partial<Write>, boolean]>([
    [{ state: 'conflict' }, true],
    [{ kind: 'archive', state: 'conflict' }, false],
    [{ userId: 'u-2', state: 'conflict' }, false],
  ])('while its request may run %j holds it too: %s', async (over, held) => {
    await send(NO_ANSWER)
    expect(store.isUnsettledEdit(write(over), 'u-1')).toBe(held)
  })
})

it('a reader that is gone is not listened for any more', () => {
  const left = vi.spyOn(Set.prototype, 'delete')
  const { unmount } = renderHook(() => store.useWrites())
  const before = left.mock.calls.filter(([one]) => typeof one === 'function').length
  unmount()
  expect(left.mock.calls.filter(([one]) => typeof one === 'function')).toHaveLength(before + 1)
  left.mockRestore()
})

describe('what the server has now', () => {
  const rows = [
    { id: 'u-1', archivedAt: '2026-12-23T10:00:00Z' },
    { id: 'u-2', archivedAt: null },
  ]

  it('every user, archived ones too, also into the cached «Усі» list', async () => {
    get.mockResolvedValue({ data: rows })
    const client = new QueryClient()
    expect(await store.readAllUsers(client)).toBe(rows)
    expect(get).toHaveBeenCalledExactlyOnceWith('/users?archived=all')
    expect(client.getQueryData(['users-admin', { archived: 'all' }])).toEqual(rows)
  })

  it('an answer that comes after the account changed stays out of the new one’s cache', async () => {
    get.mockImplementation(async () => {
      clearSnackbars()
      return { data: rows }
    })
    const client = new QueryClient()
    await expect(store.readAllUsers(client)).rejects.toThrow('another session')
    expect(client.getQueryData(['users-admin', { archived: 'all' }])).toBeUndefined()
  })

  it('whether a user is archived; one who is not there is no answer', async () => {
    get.mockResolvedValue({ data: rows })
    const client = new QueryClient()
    expect(await store.readArchived(client, 'u-1')).toBe(true)
    expect(await store.readArchived(client, 'u-2')).toBe(false)
    await expect(store.readArchived(client, 'u-3')).rejects.toThrow('user not in the list')
  })
})
