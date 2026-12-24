/** The wrapped mutation may come with another `mutateAsync` on a later render: the newest one is sent. */
import { act, renderHook } from '@testing-library/react'
import type { UseMutationResult } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { useOneAtATime } from '../use-one-at-a-time'

type Mutation = UseMutationResult<string, unknown, string, unknown>
const mutation = (mutateAsync: (value: string) => Promise<string>) =>
  ({ mutateAsync }) as unknown as Mutation

describe('useOneAtATime after a render with another mutateAsync', () => {
  it.each(['mutate', 'mutateAsync'] as const)('%s sends through the new one', async (name) => {
    const before = vi.fn(async () => 'before')
    const after = vi.fn(async () => 'after')
    const { result, rerender } = renderHook(({ send }) => useOneAtATime(mutation(send)), {
      initialProps: { send: before },
    })
    rerender({ send: after })
    await act(async () => void (await result.current[name]('x')))
    expect(before).not.toHaveBeenCalled()
    expect(after).toHaveBeenCalledTimes(1)
  })
})
