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

describe('useOneAtATime', () => {
  it('two presses before the next render send one request, and the next one goes after the answer', async () => {
    let answer = (_: string) => {}
    const send = vi.fn((_: string) => new Promise<string>((resolve) => (answer = resolve)))
    const { result } = setup(send)
    act(() => {
      result.current.mutate('a')
      result.current.mutate('b')
    })
    await waitFor(() => expect(result.current.isPending).toBe(true))
    act(() => result.current.mutate('c'))
    expect(send.mock.calls.map(([value]) => value)).toEqual(['a'])

    await act(async () => answer('ok'))
    await waitFor(() => expect(result.current.data).toBe('ok'))
    act(() => result.current.mutate('d'))
    await waitFor(() => expect(send.mock.calls.map(([value]) => value)).toEqual(['a', 'd']))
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

  it('keeps one mutate and one mutateAsync over the renders', () => {
    const { result, rerender } = setup((value) => Promise.resolve(value))
    const { mutate, mutateAsync } = result.current
    rerender()
    expect(result.current.mutate).toBe(mutate)
    expect(result.current.mutateAsync).toBe(mutateAsync)
  })
})
