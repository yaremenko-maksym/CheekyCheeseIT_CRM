import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useOneAtATime } from '../use-one-at-a-time'

function setup(send: (value: string) => Promise<string>, onError = vi.fn()) {
  const client = new QueryClient()
  const { result, rerender } = renderHook(
    () => useOneAtATime(useMutation({ mutationFn: send, onError })),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  )
  return { result, rerender, onError }
}

/** Requests that are answered by hand: `answer.a()` resolves the request sent with 'a'. */
function byHand() {
  const answer: Record<string, () => void> = {}
  const send = vi.fn(
    (value: string) =>
      new Promise<string>((resolve) => (answer[value] = () => resolve(`${value} saved`))),
  )
  return { answer, send, sent: () => send.mock.calls.map(([value]) => value) }
}

describe('useOneAtATime', () => {
  it('two presses before the next render send one request, each time', async () => {
    const { answer, send, sent } = byHand()
    const { result } = setup(send)
    act(() => {
      result.current.mutate('a')
      result.current.mutate('b')
    })
    await waitFor(() => expect(result.current.isPending).toBe(true))
    await act(async () => answer.a!())
    await waitFor(() => expect(result.current.data).toBe('a saved'))
    act(() => {
      result.current.mutate('c')
      result.current.mutate('d')
    })
    await waitFor(() => expect(result.current.isPending).toBe(true))
    expect(sent()).toEqual(['a', 'c'])
  })

  it('both callers of mutateAsync get the answer of the one request', async () => {
    const send = vi.fn((value: string) => Promise.resolve(`${value} saved`))
    const { result } = setup(send)
    let answers: string[] = []
    await act(async () => {
      answers = await Promise.all([
        result.current.mutateAsync('a'),
        result.current.mutateAsync('b'),
      ])
    })
    expect(answers).toEqual(['a saved', 'a saved'])
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('the next row goes out while the first is on its way, and each caller gets its own answer', async () => {
    const { answer, send, sent } = byHand()
    const { result } = setup(send)
    let first: Promise<string>
    let second: Promise<string>
    act(() => void (first = result.current.mutateAsync('a')))
    await waitFor(() => expect(result.current.variables).toBe('a'))
    act(() => {
      second = result.current.mutateAsync('b')
      // Its own second press still joins it, although the component shows a pending call.
      void result.current.mutateAsync('b')
    })
    await waitFor(() => expect(result.current.variables).toBe('b'))
    expect(sent()).toEqual(['a', 'b'])
    await act(async () => {
      answer.b!()
      answer.a!()
      expect(await Promise.all([first!, second!])).toEqual(['a saved', 'b saved'])
    })
  })

  it('a dialog that forgets the running call (`reset`) can send the next one', async () => {
    const { send, sent } = byHand()
    const { result } = setup(send)
    act(() => result.current.mutate('a'))
    await waitFor(() => expect(result.current.isPending).toBe(true))
    act(() => result.current.reset())
    await waitFor(() => expect(result.current.isIdle).toBe(true))
    act(() => result.current.mutate('b'))
    await waitFor(() => expect(result.current.variables).toBe('b'))
    expect(sent()).toEqual(['a', 'b'])
  })

  it('the answer of the first row does not open the second press of the next one', async () => {
    const { answer, send, sent } = byHand()
    const { result } = setup(send)
    let first: Promise<string>
    act(() => void (first = result.current.mutateAsync('a')))
    await waitFor(() => expect(result.current.variables).toBe('a'))
    await act(async () => {
      result.current.mutate('b')
      answer.a!()
      await first!
      result.current.mutate('b')
    })
    expect(sent()).toEqual(['a', 'b'])
  })

  it('one handler can send one call after another', async () => {
    const send = vi.fn((value: string) => Promise.resolve(`${value} saved`))
    const { result } = setup(send)
    const answers: string[] = []
    await act(async () => {
      answers.push(await result.current.mutateAsync('a'))
      answers.push(await result.current.mutateAsync('b'))
    })
    expect(answers).toEqual(['a saved', 'b saved'])
  })

  it('after a refusal the next press works; the refusal goes to onError and to the caller that waits', async () => {
    const refusal = new Error('no')
    const send = vi.fn((_: string) => Promise.resolve('ok'))
    send.mockRejectedValueOnce(refusal).mockRejectedValueOnce(refusal)
    const { result, onError } = setup(send)
    act(() => result.current.mutate('a'))
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    await act(async () => {
      await expect(result.current.mutateAsync('b')).rejects.toBe(refusal)
    })
    act(() => result.current.mutate('c'))
    await waitFor(() => expect(result.current.data).toBe('ok'))
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('mutate still calls back', async () => {
    const { result } = setup((value) => Promise.resolve(`${value} saved`))
    const onSuccess = vi.fn()
    act(() => result.current.mutate('a', { onSuccess }))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(onSuccess.mock.calls[0]?.slice(0, 2)).toEqual(['a saved', 'a'])
  })

  it('sends by the mutation of the last render', async () => {
    const mutation = () => ({ mutateAsync: vi.fn(() => Promise.resolve('saved')) })
    const [first, second] = [mutation(), mutation()]
    const { result, rerender } = renderHook(({ by }) => useOneAtATime(by as never), {
      initialProps: { by: first },
    })
    rerender({ by: second })
    await act(async () => void (await result.current.mutateAsync('a' as never)))
    act(() => result.current.mutate('b' as never))
    expect(second.mutateAsync.mock.calls).toEqual([['a'], ['b']])
    expect(first.mutateAsync).not.toHaveBeenCalled()
  })

  it('keeps one mutate and one mutateAsync over the renders', () => {
    const { result, rerender } = setup((value) => Promise.resolve(value))
    const { mutate, mutateAsync } = result.current
    rerender()
    expect(result.current.mutate).toBe(mutate)
    expect(result.current.mutateAsync).toBe(mutateAsync)
  })
})
