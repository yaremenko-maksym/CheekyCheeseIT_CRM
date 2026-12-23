import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { employeeContractSchema, type UserProfileDto } from '@crm/shared'
import type { MessageDescriptor } from '@lingui/core'
import { useState } from 'react'
import { toast } from 'sonner'
import { contractKeys } from '@/components/user-profile/contract/useEmployeeContract'
import { isStillSignedInAs } from '@/context/auth'
import { api } from '@/lib/axios'
import { getApiErrorCode, hasNoAnswer } from '@/lib/axios-utils'
import { feedbackSession, snackbar } from '@/lib/undo-toast'
import {
  dropWrite,
  findWrite,
  patchWrite,
  putWrite,
  readAllUsers,
  type Write,
} from '@/lib/user-writes'
import { editOutcome } from './edit-outcome'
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

export function isUnknownOutcome(error: unknown): boolean {
  return error instanceof NotSentError ? error.afterUnknown : hasNoAnswer(error)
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
  /** What the server had, as far as the form knew. */
  before: UserProfileDto
  values: UserFormValue
  hrIds: string[]
  /** The user was created in this form: the save goes on to the next step instead of closing it. */
  created: boolean
  afterUnknown: boolean
}

export interface ContractSubmit {
  body: string | null
  ready: boolean
  name: string
}

/**
 * The writes of the user form: create (a user or a drop with his team), the contract of the created
 * user, and the edit. What went wrong is read from the mutation's `error` and shown in the form;
 * once the form is closed, its entry in `lib/user-writes.ts` says it above the list.
 */
export function useUserDialogMutations({
  writeId,
  isOpen,
  onReopen,
  managerViewer,
  viewerId,
  createdUserId,
  onCreated,
  onSaved,
  onMaybeSaved,
  onUnchanged,
  onConflict,
  onStartAgain,
  onClose,
}: {
  writeId: string
  isOpen: () => boolean
  /** Brings the closed form back, with everything typed in it. */
  onReopen: () => void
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
  /** A check found that an edit or a contract save changed nothing. */
  onUnchanged: () => void
  /** A check found other values in the fields the save changed. */
  onConflict: (submit: EditSubmit, now: UserProfileDto) => void
  /** A check found no created user: the form goes back to its first step. */
  onStartAgain: () => void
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
  const begin = (write: Pick<Write, 'kind' | 'userId' | 'name' | 'email'>) =>
    putWrite({
      ...write,
      id: writeId,
      state: 'pending',
      open: isOpen(),
      holdsValues: true,
      onOpen: onReopen,
    })
  const end = (error: unknown, unknown: boolean, onCheck: Write['onCheck']) => {
    if (error instanceof OtherViewerError) {
      dropWrite(writeId)
      onClose()
    } else patchWrite(writeId, unknown ? { state: 'unknown', onCheck } : { state: 'failed' })
  }
  /** Says how a write ended to someone who has closed the form. */
  const report = (message: MessageDescriptor, userId: string) =>
    snackbar({
      message,
      action: {
        label: msg`Відкрити профіль`,
        run: () => void navigate({ to: '/profile/$userId', params: { userId } }),
      },
    })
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
    onMutate: ({ request: { body } }) =>
      begin({ kind: 'create', userId: null, name: body.displayName, email: body.email }),
    onError: (error, submit) => {
      if (createFailure(error, submit.afterUnknown) === 'exists') {
        patchWrite(writeId, { state: 'exists', holdsValues: false })
      } else end(error, isUnknownOutcome(error), () => checkCreated(submit))
    },
    onSuccess: ({ userId, teamId }, submit) => {
      const { request } = submit
      dropWrite(writeId)
      if (isOtherSession()) {
        onClose()
        return
      }
      if (!isOpen()) {
        const { email } = request.body
        report(msg`Користувача ${email} створено`, userId)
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

  const checkCreated = async ({ request: { body } }: CreateSubmit) => {
    const users = await readAllUsers(queryClient)
    const email = body.email.toLowerCase()
    const there = users.some((user) => user.email.toLowerCase() === email)
    return () => {
      // Stryker disable next-line OptionalChaining: `checkWrite` calls this only while the entry is there
      const form = findWrite(writeId)?.onOpen
      patchWrite(
        writeId,
        there
          ? { state: 'exists', holdsValues: false }
          : {
              state: 'unchanged',
              onOpen:
                form &&
                (() => {
                  onStartAgain()
                  dropWrite(writeId)
                  form()
                }),
            },
      )
    }
  }

  /** Both endings of the contract step save a changed text first. */
  const contractMutation = useMutation({
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async ({ body, ready }: ContractSubmit) => {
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
    onMutate: ({ body, name }) =>
      begin({ kind: body === null ? 'ready' : 'contract', userId: createdUserId, name }),
    onError: (error, submit) => {
      const ready = error instanceof ContractNotReadyError
      if (ready) patchWrite(writeId, { kind: 'ready' })
      end(error, isUnknownOutcome(ready ? error.original : error), () => checkContract(submit))
    },
    onSuccess: (_, submit) => contractSaved(submit),
  })
  const contractSaved = ({ ready }: ContractSubmit) => {
    dropWrite(writeId)
    onClose()
    if (isOtherSession()) return
    toast.success(
      ready
        ? t`Користувача створено, контракт готовий до підписання`
        : t`Користувача створено, контракт збережено як чернетку`,
      { duration: 4500 },
    )
  }
  const checkContract = async (submit: ContractSubmit) => {
    const { data } = await api.get<unknown>(`/users/${createdUserId}/contract`)
    const { status, bodyMarkdown } = employeeContractSchema.parse(data)
    const saved = submit.ready ? status !== 'DRAFT' : bodyMarkdown === submit.body
    return () => {
      if (saved) {
        contractSaved(submit)
        return
      }
      patchWrite(writeId, { state: 'unchanged' })
      onUnchanged()
    }
  }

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
    onMutate: ({ userId, before }) => begin({ kind: 'edit', userId, name: before.displayName }),
    onError: (error, submit) => {
      // The profile is saved, so there is nothing to find out: the next save sends the share again.
      const shareOnly = error instanceof ManagerShareNotSavedError
      const unknown = !shareOnly && isUnknownOutcome(error)
      end(error, unknown, () => checkEdited(submit))
      if (shareOnly || unknown) onMaybeSaved(submit)
    },
    onSuccess: (user, submit) => {
      dropWrite(writeId)
      if (isOtherSession()) {
        onClose()
        return
      }
      const { pendingSeniorShare: pending, seniorSharePercent, displayName } = user
      // COPY-H-6: the live share did NOT change, a proposal was opened, and the toast says so.
      if (pending) {
        toast.success(
          t`Збережено. Сеньйору запропоновано ${pending.percent}% замість чинних ${seniorSharePercent}%`,
        )
      } else if (isOpen()) toast.success(t`Зміни збережено`)
      else report(msg`Зміни збережено: ${displayName}`, submit.userId)
      if (submit.created) onSaved(user, submit)
      else onClose()
    },
  })

  const checkEdited = async (submit: EditSubmit) => {
    const { userId, request, before } = submit
    const { data } = await api.get<{ user: UserProfileDto }>(`/users/${userId}`)
    const outcome = editOutcome(request, before, data.user)
    return () => {
      if (outcome === 'saved') {
        dropWrite(writeId)
        refresh('users-admin', 'users', 'teams')
        void queryClient.invalidateQueries({ queryKey: ['user-profile', userId] })
        const { displayName } = data.user
        report(msg`Зміни збережено: ${displayName}`, userId)
        if (submit.created && isOpen()) {
          updateMutation.reset()
          onSaved(data.user, submit)
        } else onClose()
        return
      }
      patchWrite(writeId, { state: outcome })
      if (outcome === 'conflict') onConflict(submit, data.user)
      else onUnchanged()
    }
  }

  return { createMutation, contractMutation, updateMutation }
}
