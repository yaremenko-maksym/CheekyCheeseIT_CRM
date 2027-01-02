import { useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { SessionUser } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { getApiErrorMessage } from '@/lib/axios-utils'
import {
  checkWrite,
  sendWrite,
  useOpenWrites,
  type CheckResult,
  type ObjectWrite,
  type WriteResult,
} from '@/lib/object-writes'

export interface WriteRequest<T> {
  /** The id of the object, or a fixed word for one that does not exist yet. */
  id: string
  /** What the notice of an unanswered write calls the object. */
  label: string
  send: () => Promise<T>
  /** Asks the server whether the write is there, for a write that got no answer. */
  landed: () => Promise<boolean>
  /** The text of a refusal without a reason of its own. */
  refused: string
  /** The text when another write of the object is not over; without it such a press is silent. */
  held?: string
}

/** One object of a form or a card: whether it can be written now, and the way to settle it. */
export interface ObjectWriter {
  state: ObjectWrite['state'] | undefined
  blocked: boolean
  check: () => Promise<CheckResult>
}

/** Whether the account that opened this screen still holds the session. */
export function useSameViewer(): () => boolean {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  return () => {
    const now = queryClient.getQueryData<SessionUser | null>(['auth', 'me'])
    return now === undefined || now?.id === user?.id
  }
}

/**
 * Sends the writes of the objects of one `scope` ("vacancy") and says how each one ended. A caller
 * acts on the returned result only while its form is still open; `refresh` runs either way, unless
 * another account took the session meanwhile: its cache and its screen are not for this answer.
 */
export function useObjectWriter(scope: string, refresh: () => void) {
  const { t } = useLingui()
  const { user } = useAuth()
  const sameViewer = useSameViewer()
  const prefix = `${user?.id} ${scope} `
  const open = useOpenWrites().filter((write) => write.key.startsWith(prefix))

  const send = async <T>(request: WriteRequest<T>): Promise<WriteResult<T>> => {
    // An undo can be pressed after the session changed under the open page.
    if (!sameViewer()) return { kind: 'blocked' }
    const { id, label, landed } = request
    const result = await sendWrite({ key: prefix + id, label, landed }, request.send)
    if (!sameViewer()) return { kind: 'blocked' }
    if (result.kind === 'refused') toast.error(getApiErrorMessage(result.error, request.refused))
    else if (result.kind === 'offline') toast.error(t`Немає з’єднання. Нічого не надіслано.`)
    else if (result.kind === 'blocked' && request.held) toast.error(request.held)
    // A refusal often means that the screen is behind the server.
    if (result.kind === 'saved' || result.kind === 'refused') refresh()
    return result
  }

  const check = async (id: string): Promise<CheckResult> => {
    const result = await checkWrite(prefix + id)
    if (!sameViewer()) return result
    if (result === 'saved') toast.success(t`Зміни збережено`)
    else if (result === 'unchanged') {
      toast.error(t`Зміни не збереглися. Можна спробувати ще раз.`)
    } else return result
    refresh()
    return result
  }

  const of = (id: string): ObjectWriter => {
    const write = open.find((one) => one.key === prefix + id)
    return { state: write?.state, blocked: write !== undefined, check: () => check(id) }
  }

  return {
    send,
    of,
    /** The objects whose last write got no answer. */
    unanswered: open
      .filter((write) => write.state !== 'pending')
      .map(({ key, label }) => ({ id: key.slice(prefix.length), label })),
  }
}
