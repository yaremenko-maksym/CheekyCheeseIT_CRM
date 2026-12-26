import { useEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { useSectionSave } from '@/components/user-profile/SectionEditPanel'
import { isUnknownOutcome } from '@/components/users/user-dialog/useUserDialogMutations'
import { api } from '@/lib/axios'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { NEVER_PARKED } from '@/lib/never-parked'
import { feedbackSession } from '@/lib/undo-toast'
import { mayStillRun } from '@/lib/user-writes'

const REMOVE_UNKNOWN = {
  title: msg`Невідомо, чи учасника виключено`,
  description: msg`Запит ще може виконуватися. Зачекайте хвилину і перевірте список учасників.`,
}
const LEAVE_UNKNOWN = {
  title: msg`Невідомо, чи ви вийшли з команди`,
  description: msg`Запит ще може виконуватися. Зачекайте хвилину і оновіть сторінку.`,
}

/**
 * «Виключити з команди». ADMIN gets «Скасувати»: adding the same person again brings the
 * membership back. An HR who removed themselves has no access to the team any more, so theirs has
 * no way back and is asked about first. `onLeft` then takes them out of the team, if they are
 * still in it: whoever went on to another page stays there.
 *
 * `removing`: whose removal is on its way, until the team comes without them.
 */
export function useRemoveMember(
  teamId: string,
  members: readonly { userId: string }[] | undefined,
  onLeft: () => void,
) {
  const { t } = useLingui()
  const section = useSectionSave()
  const here = useRef(false)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const [removing, setRemoving] = useState<readonly string[]>([])
  /** The same people, known before the next render: the second press of a double one comes sooner. */
  const sent = useRef(new Set<string>())
  const over = (userId: string) => {
    sent.current.delete(userId)
    setRemoving((ids) => ids.filter((id) => id !== userId))
  }
  useEffect(() => {
    if (!members) return
    for (const id of removing) if (!members.some(({ userId }) => userId === id)) over(id)
  }, [members, removing])

  const sayUnknown = (self: boolean) => section.sayUnknown(self ? LEAVE_UNKNOWN : REMOVE_UNKNOWN)
  const mutation = useMutation({
    ...NEVER_PARKED,
    mutationFn: ({ userId, self }: { userId: string; self: boolean }) =>
      section.save({
        target: targetOf(teamId, userId),
        send: () => api.delete(`/teams/${teamId}/members/${userId}`),
        // Brought back before the list came without them: it never will.
        undo: self
          ? undefined
          : () => api.post(`/teams/${teamId}/members`, { userId }).finally(() => over(userId)),
        undone: msg`Учасника повернуто`,
        saved: self ? msg`Ви вийшли з команди` : msg`Учасника виключено`,
        refresh: [['team', teamId], ['teams']],
      }),
    onMutate: feedbackSession,
    onSuccess: (_done, { self }, session) => {
      if (self && here.current && session === feedbackSession()) onLeft()
    },
    onError: (error, { userId, self }) => {
      over(userId)
      if (isUnknownOutcome(error)) sayUnknown(self)
      else
        toast.error(
          getApiErrorMessage(
            error,
            t`Не вдалося виключити учасника. Спробуйте ще раз трохи пізніше.`,
          ),
        )
    },
  })
  const remove = (member: { userId: string; self: boolean }) => {
    // Pressed again while it runs: it is the same removal.
    if (sent.current.has(member.userId)) return
    // The last request for this person may still be on its way: a second one must not race it.
    if (mayStillRun(targetOf(teamId, member.userId))) sayUnknown(member.self)
    else {
      sent.current.add(member.userId)
      setRemoving((ids) => [...ids, member.userId])
      mutation.mutate(member)
    }
  }
  return { remove, removing }
}

const targetOf = (teamId: string, userId: string) => `team-member ${teamId} ${userId}`
