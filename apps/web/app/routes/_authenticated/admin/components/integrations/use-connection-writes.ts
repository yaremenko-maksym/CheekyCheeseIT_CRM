import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { hasNoAnswer } from '@/lib/axios-utils'
import {
  MEETING_RECORDER_CONNECTIONS_QUERY_KEY,
  meetingRecorderApi,
} from '@/lib/meeting-recorder-api'

export function useRefreshConnections(): () => Promise<void> {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: MEETING_RECORDER_CONNECTIONS_QUERY_KEY })
}

/**
 * Tells how a write failed. `true`: nobody knows whether it was done, so the list is read again and
 * the caller closes its dialog, for the list to be looked at before another try.
 */
export function useConnectionFailure(): (
  error: unknown,
  refused: string,
  unknown?: string,
) => boolean {
  const { t } = useLingui()
  const refresh = useRefreshConnections()
  return (
    error,
    refused,
    unknown = t`Невідомо, чи зміну збережено. Перевірте підключення у списку`,
  ) => {
    if (!hasNoAnswer(error)) {
      toast.error(refused)
      return false
    }
    toast.warning(unknown)
    void refresh()
    return true
  }
}

/**
 * The writes without a secret in them. A write that carries one never becomes a mutation: the
 * library would keep its variables, its answer or its failed request in the cache.
 */
export function useUpdateConnection() {
  const refresh = useRefreshConnections()
  return useOneAtATime(
    useMutation({
      // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
      networkMode: 'always',
      mutationFn: ({ id, ...body }: { id: string; name?: string; enabled?: boolean }) =>
        meetingRecorderApi.updateConnection(id, body),
      onSuccess: refresh,
    }),
  )
}

export function useResetPairing() {
  const refresh = useRefreshConnections()
  return useOneAtATime(
    useMutation({
      // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
      networkMode: 'always',
      mutationFn: (id: string) => meetingRecorderApi.resetConnectionPairing(id),
      onSuccess: refresh,
    }),
  )
}
