import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import type { UserProfileDto } from '@crm/shared'
import { useState } from 'react'
import { toast } from 'sonner'
import { contractKeys } from '@/components/user-profile/contract/useEmployeeContract'
import { isStillSignedInAs } from '@/context/auth'
import { api } from '@/lib/axios'
import { getApiErrorCode, getAxiosStatus } from '@/lib/axios-utils'
import { feedbackSession } from '@/lib/undo-toast'
import type { CreateRequest, EditRequest, UserFormValue } from './requests'

/** The profile PATCH of an edit saved; only the manager-share PATCH after it failed. */
export class ManagerShareNotSavedError extends Error {
  constructor(readonly original: unknown) {
    super()
  }
}

/** The contract text saved; only marking it ready failed. */
export class ContractNotReadyError extends Error {
  constructor(readonly original: unknown) {
    super()
  }
}

/** Nobody could say who is signed in now, so the request was not sent (H-4). */
export class NotSentError extends Error {
  /** `afterUnknown`: it was a resend, so the first request's outcome is still unknown. */
  constructor(readonly afterUnknown: boolean) {
    super()
  }
}

/** Another person is signed in by now: nothing was sent, and the form is not theirs. */
export class OtherViewerError extends Error {}

/**
 * No answer, or a server that failed after it may have written: neither «saved» nor «not saved».
 * A 4xx is an answer, and nothing was written.
 */
export function isUnknownOutcome(error: unknown): boolean {
  if (error instanceof NotSentError) return error.afterUnknown
  const status = getAxiosStatus(error)
  return status === undefined || status >= 500
}

export type CreateFailure = 'unknown' | 'exists' | 'email-taken' | 'address-taken' | 'refused'

/** `afterUnknown`: a resend. Then «email already exists» most likely is the first request's user. */
export function createFailure(error: unknown, afterUnknown: boolean): CreateFailure {
  if (isUnknownOutcome(error)) return 'unknown'
  const code = getApiErrorCode(error)
  if (code === 'USER_EMAIL_EXISTS') return afterUnknown ? 'exists' : 'email-taken'
  if (code === 'EMAIL_TAKEN_BY_ANOTHER_USER' || code === 'EMAIL_ALREADY_IN_USE') {
    return 'address-taken'
  }
  return 'refused'
}

export interface CreateSubmit {
  request: CreateRequest
  /** The form as it was sent: a refused address is news only while it is still in the form. */
  values: UserFormValue
  hrIds: string[]
  afterUnknown: boolean
}

export interface EditSubmit {
  userId: string
  request: EditRequest
  values: UserFormValue
  hrIds: string[]
  /** The user was created in this form: the save goes on to the next step instead of closing it. */
  created: boolean
  afterUnknown: boolean
}

/**
 * The writes of the user form: create (a user or a drop with his team), the contract of the created
 * user, and the edit. What went wrong is read from the mutation's `error` and shown in the form.
 */
export function useUserDialogMutations({
  managerViewer,
  viewerId,
  createdUserId,
  onCreated,
  onSaved,
  onMaybeSaved,
  onClose,
}: {
  /** A MANAGER creates: he has no contract step, so his create ends with a toast. */
  managerViewer: boolean
  /** Who the form was opened by. */
  viewerId: string | undefined
  createdUserId: string | null
  /** Not called for a create that ends with a toast. */
  onCreated: (userId: string, submit: CreateSubmit) => void
  /** A save of the user created in this form. */
  onSaved: (user: UserProfileDto, submit: EditSubmit) => void
  /** The save has no answer, or only its second write failed: the server may hold these values. */
  onMaybeSaved: (submit: EditSubmit) => void
  onClose: () => void
}) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  // ut-40: `['users']` too, the key of the project and team pickers.
  const refresh = (...keys: string[]) => {
    for (const key of keys) void queryClient.invalidateQueries({ queryKey: [key] })
  }

  // The cookie may belong to someone else since the first request (another tab): ask before a write
  // that follows one.
  const assertSameViewer = async (afterUnknown = false) => {
    const same = await isStillSignedInAs(queryClient, viewerId).catch(() => {
      throw new NotSentError(afterUnknown)
    })
    if (!same) throw new OtherViewerError()
  }
  const closeForOther = (error: unknown) => {
    if (error instanceof OtherViewerError) onClose()
  }
  /** The account changed while the request was under way: its outcome is not for the new one. */
  const [session] = useState(feedbackSession)
  const isOtherSession = () => session !== feedbackSession()

  const createMutation = useMutation({
    // Offline a request fails at once: a parked one would be sent after a reconnect, maybe by
    // someone else.
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async ({ request, afterUnknown }: CreateSubmit) => {
      if (afterUnknown) await assertSameViewer(afterUnknown)
      if (request.kind === 'drop') {
        const res = await api.post<{ user: UserProfileDto; team?: { id: string } }>(
          '/users/drops',
          request.body,
        )
        return { userId: res.data.user.id, teamId: res.data.team?.id }
      }
      const res = await api.post<UserProfileDto>('/users', request.body)
      return { userId: res.data.id, teamId: undefined }
    },
    // On a failure too: the user may be there (no answer), or be someone else's row (409).
    onSettled: () => refresh('users-admin', 'users', 'teams', 'projects'),
    onError: closeForOther,
    onSuccess: ({ userId, teamId }, submit) => {
      const { request } = submit
      if (isOtherSession()) {
        onClose()
        return
      }
      if (request.kind === 'drop') {
        toast.success(t`Дропа створено`, { duration: 4500 })
        onClose()
        // The form still guards the page here: its own way out is not a leave to ask about.
        if (teamId) {
          void navigate({ to: '/team/$teamId', params: { teamId }, ignoreBlocker: true })
        }
        return
      }
      const { body } = request
      // task-manager-share-slider AC 8: a MANAGER signs no contract, so his create ends here too.
      if (managerViewer || body.role === 'MANAGER') {
        toast.success(
          body.teamMode === 'JOIN_DROP_TEAM'
            ? t`Сеньйора додано до команди дропа`
            : t`Користувача створено`,
          { duration: 4500 },
        )
        onClose()
        return
      }
      onCreated(userId, submit)
    },
  })

  /** Both endings of the contract step save a changed text first. */
  const contractMutation = useMutation({
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async ({ body, ready }: { body: string | null; ready: boolean }) => {
      const path = `/users/${createdUserId}/contract`
      if (body !== null) {
        await assertSameViewer()
        await api.patch(path, { bodyMarkdown: body })
      }
      if (!ready) return
      await assertSameViewer().catch((error: unknown) => {
        throw error instanceof NotSentError ? new ContractNotReadyError(error) : error
      })
      try {
        await api.post(`${path}/ready`)
      } catch (error) {
        throw new ContractNotReadyError(error)
      }
    },
    onSettled: () => {
      refresh('users-admin', 'users')
      void queryClient.invalidateQueries({ queryKey: contractKeys.detail(String(createdUserId)) })
    },
    onError: closeForOther,
    onSuccess: (_, { ready }) => {
      onClose()
      if (isOtherSession()) return
      toast.success(
        ready
          ? t`Користувача створено, контракт готовий до підписання`
          : t`Користувача створено, контракт збережено як чернетку`,
        { duration: 4500 },
      )
    },
  })

  const updateMutation = useMutation({
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    // task-manager-share-slider AC 3: a changed manager share goes through the existing ADMIN-only
    // setter after the profile PATCH (no second write path).
    mutationFn: async ({ userId, request, created, afterUnknown }: EditSubmit) => {
      const { managerSharePercent, ...data } = request
      if (created || afterUnknown) await assertSameViewer(afterUnknown)
      const res = await api.patch<UserProfileDto>(`/users/${userId}`, data)
      if (managerSharePercent !== undefined) {
        try {
          await assertSameViewer()
          await api.patch(`/users/${userId}/manager-share`, { managerSharePercent })
        } catch (error) {
          throw error instanceof OtherViewerError ? error : new ManagerShareNotSavedError(error)
        }
      }
      return res.data
    },
    // PR #1611 round 1 (CR-M-2): a failed share PATCH comes after a saved profile PATCH, so the
    // lists refresh on any outcome, not only on success.
    onSettled: (_data, _error, { userId }) => {
      refresh('users-admin', 'users', 'teams')
      void queryClient.invalidateQueries({ queryKey: ['user-profile', userId] })
    },
    onError: (error, submit) => {
      closeForOther(error)
      if (error instanceof ManagerShareNotSavedError || isUnknownOutcome(error))
        onMaybeSaved(submit)
    },
    onSuccess: (user, submit) => {
      if (isOtherSession()) {
        onClose()
        return
      }
      const { pendingSeniorShare: pending, seniorSharePercent } = user
      // COPY-H-6: the live share did NOT change, a proposal was opened, and the toast says so.
      toast.success(
        pending
          ? t`Збережено. Сеньйору запропоновано ${pending.percent}% замість чинних ${seniorSharePercent}%`
          : t`Зміни збережено`,
      )
      if (submit.created) onSaved(user, submit)
      else onClose()
    },
  })

  return { createMutation, contractMutation, updateMutation }
}
