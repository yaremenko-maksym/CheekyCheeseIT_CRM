import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { shareAnswerKey, useOneAnswer } from '../use-user-profile'

it('one answer at a time for a proposal; a write of anything else does not hold it', async () => {
  const client = new QueryClient()
  const send = vi.fn(() => new Promise<void>(() => {}))
  const { result } = renderHook(
    () => ({
      other: useMutation({ mutationKey: ['another write'], mutationFn: send }),
      answer: useOneAnswer(
        'user',
        'u-1',
        useMutation({ mutationKey: shareAnswerKey('user', 'u-1'), mutationFn: send }),
      ),
    }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  )
  act(() => result.current.other.mutate())
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  act(() => {
    result.current.answer.mutate()
    result.current.answer.mutate()
  })
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  act(() => result.current.answer.mutate())
  await act(async () => {})
  expect(send).toHaveBeenCalledTimes(2)
})
