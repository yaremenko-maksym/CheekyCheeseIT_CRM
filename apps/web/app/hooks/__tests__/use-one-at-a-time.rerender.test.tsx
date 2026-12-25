import { renderHook } from '@testing-library/react'
import type { UseMutationResult } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { useOneAtATime } from '../use-one-at-a-time'

const mutation = (mutateAsync: (row: string) => Promise<string>) =>
  ({ mutateAsync }) as unknown as UseMutationResult<string, Error, string>

it.each(['mutate', 'mutateAsync'] as const)(
  '%s sends with the mutation of the last render',
  async (press) => {
    const first = vi.fn(() => Promise.resolve('first'))
    const second = vi.fn(() => Promise.resolve('second'))
    const { result, rerender } = renderHook(({ send }) => useOneAtATime(mutation(send)), {
      initialProps: { send: first },
    })
    rerender({ send: second })
    await result.current[press]('row')
    expect(second).toHaveBeenCalledExactlyOnceWith('row')
    expect(first).not.toHaveBeenCalled()
  },
)
