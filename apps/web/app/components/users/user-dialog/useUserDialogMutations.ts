import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import {
  employeeContractSchema,
  type CreateDropResponseDto,
  type UserProfileDto,
} from '@crm/shared'
import type { MessageDescriptor } from '@lingui/core'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { contractKeys } from '@/components/user-profile/contract/useEmployeeContract'
import { isStillSignedInAs } from '@/context/auth'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { api } from '@/lib/axios'
import {
  assertOnline,
  getApiErrorCode,
  getApiErrorMessage,
  hasNoAnswer,
  isUserSavedViewUnavailable,
} from '@/lib/axios-utils'
import {
  assertSamePayout,
  carriesPayout,
  PayoutMovedError,
  PayoutNotCheckedError,
} from './payout-check'
import { feedbackSession, snackbar } from '@/lib/undo-toast'
import {
  dropWrite,
  findWrite,
  mayStillRun,
  patchWrite,
  putWrite,
  readAllUsers,
  sendRequest,
  type Write,
} from '@/lib/user-writes'
import { NEVER_PARKED } from '@/lib/never-parked'
import { editOutcome } from './edit-outcome'
import type { CreateRequest, EditRequest, UserFormValue } from './requests'

/** The profile PATCH of an edit saved; the manager-share PATCH after it was refused or unanswered. */
export class ManagerShareNotSavedError extends Error {
  constructor(
    readonly original: unknown,
    /** What the server has after the profile PATCH; `null`: saved, but it could not show it. */
    readonly user: UserProfileDto | null,
  ) {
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
  if (error instanceof ManagerShareNotSavedError) return isUnknownOutcome(error.original)
  if (error instanceof PayoutNotCheckedError) return false
  return error instanceof NotSentError ? error.afterUnknown : hasNoAnswer(error)
}

export type CreateFailure = 'unknown' | 'exists' | 'email-taken' | 'address-taken' | 'refused'

/** `afterUnknown`: a resend. Then «email already exists» most likely is the first request's user. */
export function createFailure(error: unknown, afterUnknown: boolean): CreateFailure {
  if (isUnknownOutcome(error)) return 'unknown'
  const code = getApiErrorCode(error)
  if (code === 'USER_SAVED_VIEW_UNAVAILABLE') return 'exists'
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
  onProfileSaved,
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
  /**
   * The profile is saved and the form stays: `user` is what the server has now (R4-H-3), `null` when
   * it could not show it. The manager share after it is saved too, or refused, or `unanswered`.
   */
  onProfileSaved: (
    user: UserProfileDto | null,
    submit: EditSubmit,
    share: 'saved' | 'refused' | 'unanswered',
  ) => void
  /** The save has no answer: the server may hold these values. */
  onMaybeSaved: (submit: EditSubmit) => void
  /** A check found that an edit or a contract save changed nothing. */
  onUnchanged: () => void
  /** A check found other values in the fields the save changed. */
  onConflict: (submit: EditSubmit, now: UserProfileDto, payout?: boolean) => void
  /** A check found no created user: the form goes back to its first step. */
  onStartAgain: () => void
  onClose: () => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  // ut-40: `['users']` too, the key of the project and team pickers.
  const refresh = (...keys: string[]) => {
    for (const key of keys) void queryClient.invalidateQueries({ queryKey: [key] })
  }

  // The cookie may belong to someone else since the first request (another tab): ask before a write
  // that follows one.
  const assertSameViewer = async (afterUnknown = false) => {
    // After a lost answer the question itself fails, and the outcome stays unknown.
    if (!afterUnknown) assertOnline()
    const same = await isStillSignedInAs(queryClient, viewerId).catch(() => {
      throw new NotSentError(afterUnknown)
    })
    if (!same) throw new OtherViewerError()
  }
  const sentBefore = useRef(false)
  /** The first send of a form is the press itself; every later one asks who is signed in now. */
  const assertRepeated = async (afterUnknown: boolean) => {
    if (sentBefore.current) await assertSameViewer(afterUnknown)
    else assertOnline()
    sentBefore.current = true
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
  /**
   * COPY-H-6: the live share did NOT change, a proposal was opened, and the toast says so.
   * PR #1876: the profile also carries a proposal that was open before, so it is announced only when
   * this save sent the share (the request has that key only when the share changed).
   */
  const saidProposal = (user: UserProfileDto, request: EditRequest) => {
    const { pendingSeniorShare: pending, seniorSharePercent } = user
    if (!pending || request.seniorSharePercent === undefined) return false
    snackbar({
      message: msg`Збережено. Сеньйору запропоновано ${pending.percent ?? pending.effectivePercentAfterApproval}% замість чинних ${seniorSharePercent}%`,
    })
    return true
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

  /** The write is saved, only its answer could not be built: the text says so. */
  const sayNotShown = (error: unknown) => {
    if (!isOtherSession()) toast.error(getApiErrorMessage(error))
  }

  const createMutation = useMutation({
    // Offline a request fails at once: a parked one would be sent after a reconnect, maybe by
    // someone else.
    ...NEVER_PARKED,
    mutationFn: async ({ request, afterUnknown }: CreateSubmit) => {
      await assertRepeated(afterUnknown)
      if (request.kind === 'drop') {
        const res = await api.post<CreateDropResponseDto>('/users/drops', request.body)
        return { userId: res.data.user.id, teamId: res.data.teamId }
      }
      const res = await api.post<UserProfileDto>('/users', request.body)
      return { userId: res.data.id, teamId: undefined }
    },
    // On a failure only when the user may be there: no answer, or the server says so.
    onSettled: (_data, error, { afterUnknown }) => {
      const failure = error && createFailure(error, afterUnknown)
      if (!failure || failure === 'unknown' || failure === 'exists') {
        refresh('users-admin', 'users', 'teams', 'projects')
      }
    },
    onMutate: ({ request: { body } }) =>
      begin({ kind: 'create', userId: null, name: body.displayName, email: body.email }),
    onError: (error, submit) => {
      if (createFailure(error, submit.afterUnknown) === 'exists') {
        patchWrite(writeId, { state: 'exists', holdsValues: false })
        if (isUserSavedViewUnavailable(error)) sayNotShown(error)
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
        snackbar({ message: msg`Дропа створено` })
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
        snackbar({
          message:
            body.teamMode === 'JOIN_DROP_TEAM'
              ? msg`Сеньйора додано до команди дропа`
              : msg`Користувача створено`,
        })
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
      const { onOpen: form }: Partial<Write> = findWrite(writeId) ?? {}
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

  /** Its requests are followed apart from the edits of the same person. */
  const contractTarget = `contract ${createdUserId}`
  /** Both endings of the contract step save a changed text first. */
  const contractMutation = useMutation({
    ...NEVER_PARKED,
    mutationFn: async ({ body, ready }: ContractSubmit) => {
      const path = `/users/${createdUserId}/contract`
      if (body !== null) {
        await assertSameViewer()
        await sendRequest(contractTarget, () => api.patch(path, { bodyMarkdown: body }))
      }
      if (!ready) return
      await assertSameViewer().catch((error: unknown) => {
        throw error instanceof OtherViewerError ? error : new ContractNotReadyError(error)
      })
      try {
        await sendRequest(contractTarget, () => api.post(`${path}/ready`))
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
    snackbar({
      message: ready
        ? msg`Користувача створено, контракт готовий до підписання`
        : msg`Користувача створено, контракт збережено як чернетку`,
    })
  }
  const checkContract = async (submit: ContractSubmit) => {
    const early = mayStillRun(contractTarget)
    const { data } = await api.get<unknown>(`/users/${createdUserId}/contract`)
    const { status, bodyMarkdown } = employeeContractSchema.parse(data)
    const final = status !== 'DRAFT'
    // Somebody else may have made it final with another text: then this one was not saved.
    const saved = (submit.body === null || bodyMarkdown === submit.body) && (final || !submit.ready)
    return () => {
      if (saved) {
        contractSaved({ ...submit, ready: final })
        return
      }
      void queryClient.invalidateQueries({ queryKey: contractKeys.detail(String(createdUserId)) })
      if (early) {
        patchWrite(writeId, { stillRunning: true })
        return
      }
      patchWrite(writeId, { state: 'unchanged' })
      onUnchanged()
    }
  }

  const updateMutation = useMutation({
    ...NEVER_PARKED,
    // task-manager-share-slider AC 3: a changed manager share goes through the existing ADMIN-only
    // setter after the profile PATCH (no second write path).
    mutationFn: async ({ userId, request, before }: EditSubmit) => {
      const { managerSharePercent, ...data } = request
      // Never after an unknown outcome: such a form stays shut until a check has settled it.
      await assertRepeated(false)
      const session = feedbackSession()
      if (carriesPayout(data))
        await assertSamePayout(`/users/${userId}`, before).finally(() => {
          if (session !== feedbackSession()) throw new OtherViewerError()
        })
      let user: UserProfileDto | null = before
      /** The answer of a saved PATCH that the server could not show. */
      let notShown: unknown
      // After a saved profile only the share may be left to send (R4-H-3).
      if (
        managerSharePercent === undefined ||
        Object.values(data).some((one) => one !== undefined)
      ) {
        try {
          const answer = await sendRequest(userId, () =>
            api.patch<UserProfileDto>(`/users/${userId}`, data),
          )
          user = answer.data
        } catch (error) {
          // Saved behind this error: the share goes too before anything says «saved».
          if (!isUserSavedViewUnavailable(error)) throw error
          user = null
          notShown = error
        }
      }
      if (managerSharePercent !== undefined) {
        try {
          await assertSameViewer()
          await sendRequest(userId, () =>
            api.patch(`/users/${userId}/manager-share`, { managerSharePercent }),
          )
        } catch (error) {
          if (error instanceof OtherViewerError) throw error
          if (!isUserSavedViewUnavailable(error)) throw new ManagerShareNotSavedError(error, user)
          user = null
          notShown = error
        }
      }
      return { user, notShown }
    },
    // PR #1611 round 1 (CR-M-2): a failed share PATCH comes after a saved profile PATCH, so the
    // lists refresh on any outcome, not only on success.
    onSettled: (_data, _error, { userId }) => {
      refresh('users-admin', 'users', 'teams')
      void queryClient.invalidateQueries({ queryKey: ['user-profile', userId] })
    },
    onMutate: ({ userId, before }) => begin({ kind: 'edit', userId, name: before.displayName }),
    onError: (error, submit) => {
      if (error instanceof PayoutMovedError) {
        patchWrite(writeId, { state: 'conflict' })
        onConflict(submit, error.now, true)
        return
      }
      const shareOnly = error instanceof ManagerShareNotSavedError
      const unknown = isUnknownOutcome(error)
      end(error, unknown, () => checkEdited(submit, shareOnly))
      if (shareOnly) onProfileSaved(error.user, submit, unknown ? 'unanswered' : 'refused')
      else if (unknown) onMaybeSaved(submit)
    },
    onSuccess: ({ user, notShown }, submit) => {
      dropWrite(writeId)
      if (isOtherSession()) {
        onClose()
        return
      }
      if (!user) {
        sayNotShown(notShown)
        onProfileSaved(null, submit, 'saved')
        return
      }
      const { displayName } = user
      if (!saidProposal(user, submit.request)) {
        if (isOpen()) snackbar({ message: msg`Зміни збережено` })
        else report(msg`Зміни збережено: ${displayName}`, submit.userId)
      }
      onClose()
    },
  })

  /** `shareOnly`: the profile is saved, so the manager share is all there is to find out. */
  const checkEdited = async (submit: EditSubmit, shareOnly: boolean) => {
    const { userId, before } = submit
    const request = shareOnly
      ? { managerSharePercent: submit.request.managerSharePercent }
      : submit.request
    // Judged by when the values are asked for: the write may land right after they were read.
    const early = mayStillRun(userId)
    const { data } = await api.get<{ user: UserProfileDto }>(`/users/${userId}`)
    const outcome = editOutcome(request, before, data.user)
    return () => {
      if (outcome === 'saved') {
        dropWrite(writeId)
        refresh('users-admin', 'users', 'teams')
        void queryClient.invalidateQueries({ queryKey: ['user-profile', userId] })
        const { displayName } = data.user
        if (!saidProposal(data.user, request)) {
          report(msg`Зміни збережено: ${displayName}`, userId)
        }
        onClose()
        return
      }
      if (outcome === 'unchanged' && early) {
        patchWrite(writeId, { stillRunning: true })
        return
      }
      patchWrite(writeId, { state: outcome })
      if (outcome === 'conflict') {
        // «Було» of the next money question comes from there.
        void queryClient.invalidateQueries({ queryKey: ['user-profile', userId] })
        onConflict(submit, data.user)
      } else onUnchanged()
    }
  }

  return {
    createMutation: useOneAtATime(createMutation),
    contractMutation: useOneAtATime(contractMutation),
    updateMutation: useOneAtATime(updateMutation),
  }
}
