import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useRowMutation } from '../use-row-mutation'

type Answer = { resolve: (value: string) => void; reject: (error: Error) => void }

let answers: Answer[] = []
const send = vi.fn(
  (_text: string) =>
    new Promise<string>((resolve, reject) => {
      answers.push({ resolve, reject })
    }),
)
const onSuccess = vi.fn()
const onError = vi.fn()

beforeEach(() => {
  answers = []
  vi.clearAllMocks()
})

function renderRow(row: string | undefined) {
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(
    ({ row }: { row: string | undefined }) =>
      useRowMutation<string, string>(row, {
        mutationFn: send,
        // The form that sent the request is the first argument.
        onSuccess: (data, at) => onSuccess(row, data, at),
        onError: (error, at) => onError(row, error.message, at),
      }),
    { initialProps: { row }, wrapper },
  )
}

async function press(result: ReturnType<typeof renderRow>['result'], text = 'x') {
  act(() => result.current.mutate(text))
  await waitFor(() => expect(result.current.isPending).toBe(true))
}

describe('useRowMutation', () => {
  it.each([
    ['open', 'A'],
    ['closed', undefined],
    ['other', 'B'],
  ] as const)('tells the form that sent the request that it is %s by then', async (at, next) => {
    const { result, rerender } = renderRow('A')
    await press(result)
    rerender({ row: next })
    await act(async () => answers[0]!.resolve('done'))
    expect(onSuccess).toHaveBeenCalledExactlyOnceWith('A', 'done', at)
    expect(onError).not.toHaveBeenCalled()
  })

  it.each([
    ['open', 'A'],
    ['closed', undefined],
    ['other', 'B'],
  ] as const)('tells a refusal the same way: %s', async (at, next) => {
    const { result, rerender } = renderRow('A')
    await press(result)
    rerender({ row: next })
    await act(async () => answers[0]!.reject(new Error('refused')))
    expect(onError).toHaveBeenCalledExactlyOnceWith('A', 'refused', at)
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('says closed when the dialog has left the page', async () => {
    const { result, unmount } = renderRow('A')
    await press(result)
    unmount()
    await act(async () => answers[0]!.resolve('done'))
    expect(onSuccess).toHaveBeenCalledExactlyOnceWith('A', 'done', 'closed')
  })

  it('the next row can be sent while the first is on its way, each answer reaches its own form', async () => {
    const { result, rerender } = renderRow('A')
    await press(result, 'first')
    rerender({ row: 'B' })
    await waitFor(() => expect(result.current.isPending).toBe(false))
    await press(result, 'second')
    expect(send.mock.calls.map(([text]) => text)).toEqual(['first', 'second'])

    await act(async () => answers[0]!.resolve('one'))
    expect(result.current.isPending).toBe(true)
    await act(async () => answers[1]!.resolve('two'))
    expect(onSuccess.mock.calls).toEqual([
      ['A', 'one', 'other'],
      ['B', 'two', 'open'],
    ])
  })

  it('a row closed and opened again while it is being sent is still being sent', async () => {
    const { result, rerender } = renderRow('A')
    await press(result)
    rerender({ row: undefined })
    rerender({ row: 'A' })
    expect(result.current.isPending).toBe(true)
    await act(async () => answers[0]!.resolve('done'))
    expect(onSuccess).toHaveBeenCalledExactlyOnceWith('A', 'done', 'open')
  })

  it('a row opened again after another row is still being sent, and the other one is free', async () => {
    const { result, rerender } = renderRow('A')
    await press(result)
    rerender({ row: 'B' })
    await waitFor(() => expect(result.current.isPending).toBe(false))
    rerender({ row: 'A' })
    await waitFor(() => expect(result.current.isPending).toBe(true))
    await act(async () => answers[0]!.resolve('done'))
    expect(onSuccess).toHaveBeenCalledExactlyOnceWith('A', 'done', 'open')
    expect(result.current.isPending).toBe(false)
  })

  it('a refusal of a row left for another and opened again is told as of another form', async () => {
    const { result, rerender } = renderRow('A')
    await press(result)
    rerender({ row: 'B' })
    rerender({ row: 'A' })
    await act(async () => answers[0]!.reject(new Error('refused')))
    expect(onError).toHaveBeenCalledExactlyOnceWith('A', 'refused', 'other')
    expect(result.current.isPending).toBe(false)
    expect(result.current.isError).toBe(false)
  })

  it('a row left for another and then closed is closed at the refusal, not another form', async () => {
    const { result, rerender } = renderRow('A')
    await press(result)
    rerender({ row: 'B' })
    rerender({ row: undefined })
    await act(async () => answers[0]!.reject(new Error('refused')))
    expect(onError).toHaveBeenCalledExactlyOnceWith('A', 'refused', 'closed')
  })

  it('a form closed and opened again before the refusal shows it', async () => {
    const { result, rerender } = renderRow('A')
    await press(result)
    rerender({ row: undefined })
    rerender({ row: 'A' })
    await act(async () => answers[0]!.reject(new Error('refused')))
    expect(onError).toHaveBeenCalledExactlyOnceWith('A', 'refused', 'open')
    await waitFor(() => expect(result.current.isError).toBe(true))
  })

  it('the answer of one row does not free another one that is still being sent', async () => {
    const { result, rerender } = renderRow('A')
    await press(result)
    rerender({ row: 'B' })
    await waitFor(() => expect(result.current.isPending).toBe(false))
    await press(result)
    rerender({ row: 'C' })
    await act(async () => answers[0]!.resolve('one'))
    expect(result.current.isPending).toBe(false)
    rerender({ row: 'B' })
    expect(result.current.isPending).toBe(true)
    rerender({ row: 'A' })
    expect(result.current.isPending).toBe(false)
  })

  it('another row in the same tick as the press does not break the form', () => {
    const { result, rerender } = renderRow('A')
    act(() => result.current.mutate('x'))
    expect(() => rerender({ row: 'B' })).not.toThrow()
  })

  it('a refusal that came while the form was closed is not shown when it opens again', async () => {
    const { result, rerender } = renderRow('A')
    await press(result)
    rerender({ row: undefined })
    await act(async () => answers[0]!.reject(new Error('refused')))
    rerender({ row: 'A' })
    await waitFor(() => expect(result.current.isError).toBe(false))
  })

  it('a new row starts without the error of the last one', async () => {
    const { result, rerender } = renderRow('A')
    await press(result)
    await act(async () => answers[0]!.reject(new Error('refused')))
    await waitFor(() => expect(result.current.isError).toBe(true))
    rerender({ row: 'B' })
    await waitFor(() => expect(result.current.isError).toBe(false))
  })

  it('two presses before the next render send one request', async () => {
    const { result } = renderRow('A')
    act(() => {
      result.current.mutate('x')
      result.current.mutate('x')
    })
    await waitFor(() => expect(result.current.isPending).toBe(true))
    expect(send).toHaveBeenCalledTimes(1)
  })
})
