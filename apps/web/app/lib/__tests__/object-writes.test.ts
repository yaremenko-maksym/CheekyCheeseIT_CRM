import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkWrite,
  clearWrites,
  sendWrite,
  SERVER_LIMIT_MS,
  useOpenWrites,
} from '@/lib/object-writes'

const http = (status: number) => ({ response: { status } })
const lost = () => Promise.reject(new Error('Network Error'))
const write = (key = 'a', landed: () => Promise<boolean> = () => Promise.resolve(true)) => ({
  key,
  label: `Object ${key}`,
  landed,
})
const notDone = () => Promise.resolve(false)
const states = () =>
  renderHook(() => useOpenWrites()).result.current.map(({ key, state }) => [key, state])

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => (resolve = yes))
  return { promise, resolve }
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
})
afterEach(() => {
  clearWrites()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('sendWrite', () => {
  it('one press is one request: a second one sends nothing until the first is over', async () => {
    const first = deferred<string>()
    const second = vi.fn()
    const saved = sendWrite(write(), () => first.promise)
    expect(states()).toEqual([['a', 'pending']])
    expect(await sendWrite(write(), second)).toEqual({ kind: 'blocked' })
    expect(second).not.toHaveBeenCalled()
    first.resolve('answer')
    expect(await saved).toEqual({ kind: 'saved', data: 'answer' })
    expect(states()).toEqual([])
  })

  it('another object is free meanwhile', async () => {
    void sendWrite(write('a'), () => new Promise(() => {}))
    expect(await sendWrite(write('b'), () => Promise.resolve(1))).toEqual({
      kind: 'saved',
      data: 1,
    })
    expect(states()).toEqual([['a', 'pending']])
  })

  it('a refusal is an answer: the next press may be sent', async () => {
    const error = http(409)
    expect(await sendWrite(write(), () => Promise.reject(error))).toEqual({
      kind: 'refused',
      error,
    })
    expect(states()).toEqual([])
  })

  it.each([
    ['no answer', new Error('Network Error')],
    ['a failure of the server', http(502)],
  ])('%s is neither success nor failure, and blocks the next write', async (_, error) => {
    expect(await sendWrite(write(), () => Promise.reject(error))).toEqual({ kind: 'unknown' })
    expect(states()).toEqual([['a', 'unknown']])
    expect(await sendWrite(write(), vi.fn())).toEqual({ kind: 'blocked' })
  })

  it('offline: nothing is sent and nothing is blocked', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const send = vi.fn()
    expect(await sendWrite(write(), send)).toEqual({ kind: 'offline' })
    expect(send).not.toHaveBeenCalled()
    expect(states()).toEqual([])
  })
})

describe('checkWrite', () => {
  it('the server carries the write: saved, and the block is lifted', async () => {
    await sendWrite(write(), lost)
    expect(await checkWrite('a')).toBe('saved')
    expect(states()).toEqual([])
  })

  it('not yet, and the server may still be busy: the block stays', async () => {
    await sendWrite(write('a', notDone), lost)
    vi.advanceTimersByTime(SERVER_LIMIT_MS - 1)
    expect(await checkWrite('a')).toBe('running')
    expect(states()).toEqual([['a', 'unknown']])
  })

  it('not there, and the time of the server is over: nothing was saved', async () => {
    await sendWrite(write('a', notDone), lost)
    vi.advanceTimersByTime(SERVER_LIMIT_MS)
    expect(await checkWrite('a')).toBe('unchanged')
    expect(states()).toEqual([])
  })

  it('a read asked for before the limit proves nothing when it comes after it', async () => {
    const read = deferred<boolean>()
    await sendWrite(
      write('a', () => read.promise),
      lost,
    )
    vi.advanceTimersByTime(SERVER_LIMIT_MS - 1)
    const checked = checkWrite('a')
    expect(states()).toEqual([['a', 'checking']])
    expect(await checkWrite('a')).toBe('running')
    vi.advanceTimersByTime(10)
    read.resolve(false)
    expect(await checked).toBe('running')
  })

  it('a read that fails leaves everything as it was', async () => {
    await sendWrite(write('a', lost), lost)
    vi.advanceTimersByTime(SERVER_LIMIT_MS)
    expect(await checkWrite('a')).toBe('failed')
    expect(states()).toEqual([['a', 'unknown']])
  })

  it('nothing to check: a write on its way or none at all', async () => {
    expect(await checkWrite('a')).toBe('running')
    void sendWrite(write(), () => new Promise(() => {}))
    expect(await checkWrite('a')).toBe('running')
    expect(states()).toEqual([['a', 'pending']])
  })
})

it('a mounted screen hears about every change', async () => {
  const { result } = renderHook(() => useOpenWrites())
  await act(async () => void (await sendWrite(write(), lost)))
  expect(result.current).toMatchObject([{ key: 'a', state: 'unknown', label: 'Object a' }])
  act(() => clearWrites())
  expect(result.current).toEqual([])
})
