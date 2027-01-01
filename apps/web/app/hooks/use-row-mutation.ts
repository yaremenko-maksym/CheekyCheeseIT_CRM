import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'

/** What the dialog shows when the answer comes: the row that was sent, nothing, or another row. */
export type RowAtAnswer = 'open' | 'closed' | 'other'

interface RowMutationOptions<TData, TVariables> {
  mutationFn: (variables: TVariables) => Promise<TData>
  onSuccess: (data: TData, row: RowAtAnswer) => void
  onError: (error: Error, row: RowAtAnswer) => void
}

/**
 * The request of a dialog that shows one row after another. The answer belongs to the form that
 * sent it: the handlers run as they were at the press and are told what is on the screen by then,
 * so a late answer never closes another row. A new row starts without the pending state and the
 * error of the last one. A row still being sent stays pending whenever it is opened again, also
 * after another row, so it cannot be sent twice. Two fast presses send one request.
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

  /** Every row on its way: `request` knows only the last one sent. */
  // Stryker disable next-line ArrayDeclaration: equivalent — a seeded string is never the id of a row.
  const [sending, setSending] = useState<readonly (string | undefined)[]>([])
  /** The press whose state `request` shows. */
  const shown = useRef<object | null>(null)

  const request = useMutation({
    mutationFn,
    // react-query calls the handlers of the newest render: keep those of the press.
    onMutate: () => {
      const press = { sent: rowId, onSuccess, onError }
      shown.current = press
      setSending((rows) => [...rows, rowId])
      return press
    },
    onSuccess: (data, _variables, press) => press.onSuccess(data, rowAtAnswer(press.sent)),
    // `press!` below: it is missing only when `onMutate` throws, which it cannot.
    onError: (error, _variables, press) => {
      const row = rowAtAnswer(press!.sent)
      // A form that was left for another row and opened again does not show this refusal.
      press!.onError(error, row === 'open' && shown.current !== press ? 'other' : row)
    },
    onSettled: (_data, _error, _variables, press) =>
      setSending((rows) => rows.filter((row) => row !== press!.sent)),
  })

  const { reset, isPending, context } = request
  useEffect(() => {
    if (isPending && (!rowId || context?.sent === rowId)) return
    shown.current = null
    reset()
  }, [rowId, reset])

  const oneAtATime = useOneAtATime(request)
  return {
    ...oneAtATime,
    isPending: isPending || (!!rowId && sending.includes(rowId)),
  } as typeof oneAtATime
}
