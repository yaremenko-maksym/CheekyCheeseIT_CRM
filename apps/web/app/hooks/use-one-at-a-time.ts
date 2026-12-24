import { useCallback, useRef } from 'react'
import type { UseMutationResult } from '@tanstack/react-query'

/**
 * One request for two fast presses. `isPending` reaches a button only with the next render, so a
 * press that comes before it must be stopped here: while a call runs, `mutate` does nothing and
 * `mutateAsync` gives the answer of the running call.
 */
export function useOneAtATime<TData, TError, TVariables, TContext>(
  mutation: UseMutationResult<TData, TError, TVariables, TContext>,
): UseMutationResult<TData, TError, TVariables, TContext> {
  const running = useRef<Promise<TData> | null>(null)
  const send = mutation.mutateAsync
  const mutateAsync = useCallback<typeof send>(
    (...call) => {
      running.current ??= send(...call).finally(() => {
        running.current = null
      })
      return running.current
    },
    [send],
  )
  const mutate = useCallback<typeof mutation.mutate>(
    (...call) => {
      // The refusal is told by the mutation's own `onError`.
      if (!running.current) mutateAsync(...call).catch(() => {})
    },
    [mutateAsync],
  )
  return { ...mutation, mutate, mutateAsync } as typeof mutation
}
