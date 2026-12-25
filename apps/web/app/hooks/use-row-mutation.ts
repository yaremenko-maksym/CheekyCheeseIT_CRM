import { useEffect, useLayoutEffect, useRef } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'

/** What the dialog shows when the answer comes: the row that was sent, nothing, or another row. */
export type RowAtAnswer = 'open' | 'closed' | 'other'

interface RowMutationOptions<TData, TVariables> {
  mutationFn: (variables: TVariables) => Promise<TData>
  onSuccess: (data: TData, row: RowAtAnswer) => void
  onError?: (error: Error, row: RowAtAnswer) => void
}

/**
 * The request of a dialog that shows one row after another. The answer belongs to the form that
 * sent it: the handlers run as they were at the press and are told what is on the screen by then,
 * so a late answer never closes another row. A new row starts without the pending state and the
 * error of the last one; a row still being sent keeps them when it is opened again. Two fast
 * presses send one request.
 */
export function useRowMutation<TData, TVariables = void>(
  rowId: string | undefined,
  { mutationFn, onSuccess, onError }: RowMutationOptions<TData, TVariables>,
) {
  const onScreen = useRef(rowId)
  useLayoutEffect(() => {
    onScreen.current = rowId
    return () => {
      onScreen.current = undefined
    }
  }, [rowId])
  const rowAtAnswer = (sent: string | undefined): RowAtAnswer => {
    if (!onScreen.current) return 'closed'
    return onScreen.current === sent ? 'open' : 'other'
  }

  const request = useMutation({
    mutationFn,
    // react-query calls the handlers of the newest render: keep those of the press.
    onMutate: () => ({ sent: rowId, onSuccess, onError }),
    onSuccess: (data, _variables, press) => press.onSuccess(data, rowAtAnswer(press.sent)),
    onError: (error, _variables, press) => press?.onError?.(error, rowAtAnswer(press.sent)),
  })

  const { reset, isPending, context } = request
  useEffect(() => {
    if (isPending && (!rowId || context?.sent === rowId)) return
    reset()
  }, [rowId, reset])

  return useOneAtATime(request)
}
