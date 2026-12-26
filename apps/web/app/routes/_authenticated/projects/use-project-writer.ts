import { useLayoutEffect, useReducer, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { ProjectDetailDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { useMounted } from '@/hooks/use-mounted'
import { PENDING_QUERY_KEY } from '@/hooks/use-pending-items'
import { getApiErrorMessage } from '@/lib/axios-utils'
import {
  checkWrite,
  NEW_PROJECT,
  releaseWrite,
  sendWrite,
  useProjectWrite,
  writeKey,
  type CheckResult,
  type ProjectWrite,
  type SendRequest,
  type WriteResult,
} from './project-writes'

/**
 * Sends the writes of one project (or of the create form, `NEW_PROJECT`) and says how each one ended.
 * A caller acts on the returned result only while it is still on the screen; the cache is refreshed
 * here either way.
 */
export function useProjectWriter(projectId: string) {
  const { t } = useLingui()
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const key = writeKey(user?.id, projectId)
  const write = useProjectWrite(key)
  const mounted = useMounted()
  // The lock of a write opens with the answer, and what it was sent from closes a moment later. Until
  // that is on the screen, a second press still belongs to the first one.
  const isShowing = useRef(false)
  const [shown, show] = useReducer((times: number) => times + 1, 0)
  useLayoutEffect(
    () => () => {
      isShowing.current = false
    },
    [shown],
  )

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['projects'] })
    void queryClient.invalidateQueries({ queryKey: ['users'] })
    void queryClient.invalidateQueries({ queryKey: ['teams'] })
    void queryClient.invalidateQueries({ queryKey: PENDING_QUERY_KEY })
  }

  /** An answer may come when another page is open, so a toast names its project. */
  const about = () => {
    const project = queryClient.getQueryData<ProjectDetailDto>(['projects', projectId])
    return project ? [{ description: `${project.companyName}, ${project.name}` }] : []
  }

  /**
   * `landed` asks the server whether the write is there, for a write that got no answer. `refused`
   * is the text of a refusal without a reason, or picks the whole text; null says nothing.
   */
  const send = async <T>(
    request: SendRequest<T>,
    landed: ProjectWrite['landed'],
    refused: string | ((error: unknown) => string | null),
  ): Promise<WriteResult<T>> => {
    if (isShowing.current) return { kind: 'blocked' }
    const result = await sendWrite(key, request, landed)
    // A writer whose page has gone shows nothing, and may still send: the undo of a save does.
    if (result.kind === 'saved' && mounted.current) {
      isShowing.current = true
      // After the caller has handled the answer, so one drawing shows both.
      setTimeout(show)
    }
    if (result.kind === 'refused') {
      const text =
        typeof refused === 'string'
          ? getApiErrorMessage(result.error, refused)
          : refused(result.error)
      if (text !== null) toast.error(text, ...about())
    }
    // A refusal often means that the screen is behind the server.
    if (result.kind === 'saved' || result.kind === 'refused') refresh()
    else if (result.kind === 'offline')
      toast.error(t`Немає з’єднання. Нічого не надіслано.`, ...about())
    return result
  }

  const check = async (): Promise<CheckResult> => {
    const result = await checkWrite(key)
    if (result === 'saved') {
      refresh()
      // The create form says itself what became of the new project.
      if (projectId !== NEW_PROJECT) toast.success(t`Зміни збережено`, ...about())
    } else if (result === 'unchanged') {
      refresh()
      toast.error(t`Зміни не збереглися. Можна спробувати ще раз.`, ...about())
    } else if (result === 'gone') {
      refresh()
      toast.info(t`Цієї пропозиції вже немає. Подивіться, яка частка діє зараз.`, ...about())
    }
    return result
  }

  return {
    send,
    check,
    /** Lets the next write go after an `unseen` check. */
    release: () => {
      releaseWrite(key)
      refresh()
    },
    /** Says that a write is done. */
    saved: (text: string) => toast.success(text, ...about()),
    /** Another write of this project is not over: a new one would send nothing. */
    blocked: write !== undefined,
    state: write?.state,
  }
}

export type ProjectWriter = ReturnType<typeof useProjectWriter>

/** The project as the server has it now, past the cache. */
export const readProject = (projectId: string, timeout?: number): Promise<ProjectDetailDto> =>
  api
    .get<ProjectDetailDto>(`/projects/${projectId}`, ...(timeout ? [{ timeout }] : []))
    .then((r) => r.data)
