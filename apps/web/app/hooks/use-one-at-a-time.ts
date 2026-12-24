import { useCallback, useLayoutEffect, useRef } from 'react'
import type { UseMutationResult } from '@tanstack/react-query'

/**
 * One request for two fast presses. `isPending` reaches a button only with the next render, so a
 * press that comes before it is stopped here: it joins the call just sent. Once the component has
 * rendered that call, its own `isPending` decides about the next press: a dialog that stays mounted
 * can send the next row while the first one is still on its way.
 */
export function useOneAtATime<TData, TError, TVariables, TContext>(
  mutation: UseMutationResult<TData, TError, TVariables, TContext>,
): UseMutationResult<TData, TError, TVariables, TContext> {
  /** The call the component has not rendered yet. */
  const unseen = useRef<Promise<TData> | null>(null)
  // Every render reads the newest state of the mutation.
  useLayoutEffect(() => {
    unseen.current = null
  })
  const send = mutation.mutateAsync
  const mutateAsync = useCallback<typeof send>(
    (...call) => {
      if (unseen.current) return unseen.current
      const sent = send(...call).finally(() => {
        // Answered before the render: whoever waited for it may send the next one right away.
        if (unseen.current === sent) unseen.current = null
      })
      unseen.current = sent
      return sent
    },
    // Stryker disable next-line ArrayDeclaration: react-query keeps one `mutateAsync` for the life of the component
    [send],
  )
  const mutate = useCallback<typeof mutation.mutate>(
    (...call) => {
      // The refusal is told by the mutation's own `onError`.
      mutateAsync(...call).catch(() => {})
    },
    // Stryker disable next-line ArrayDeclaration: `mutateAsync` above never changes
    [mutateAsync],
  )
  return { ...mutation, mutate, mutateAsync } as typeof mutation
}
