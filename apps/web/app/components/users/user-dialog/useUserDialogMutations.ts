import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import type { UserProfileDto } from '@crm/shared'
import { toast } from 'sonner'
import { contractKeys } from '@/components/user-profile/contract/useEmployeeContract'
import { api } from '@/lib/axios'
import { getApiErrorCode, getAxiosStatus } from '@/lib/axios-utils'
import type { CreateRequest, EditRequest } from './requests'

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

/**
 * No answer, or a server that failed after it may have written: neither «saved» nor «not saved».
 * A 4xx is an answer, and nothing was written.
 */
export function isUnknownOutcome(error: unknown): boolean {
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
  /** The addresses as typed: a refusal of them is news only while they are in the form. */
  addresses: string
  afterUnknown: boolean
}

/**
 * The writes of the user form: create (a user or a drop with his team), the contract of the created
 * user, and the edit. What went wrong is read from the mutation's `error` and shown in the form.
 */
export function useUserDialogMutations({
  managerViewer,
  editingId,
  createdUserId,
  onCreated,
  onClose,
}: {
  /** A MANAGER creates: he has no contract step, so his create ends with a toast. */
  managerViewer: boolean
  editingId: string | undefined
  createdUserId: string | null
  /** Not called for a create that ends with a toast. */
  onCreated: (userId: string) => void
  onClose: () => void
}) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  // ut-40: `['users']` too, the key of the project and team pickers.
  const refresh = (...keys: string[]) => {
    for (const key of keys) void queryClient.invalidateQueries({ queryKey: [key] })
  }

  const createMutation = useMutation({
    mutationFn: async ({ request }: CreateSubmit) => {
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
    onSuccess: ({ userId, teamId }, { request }) => {
      if (request.kind === 'drop') {
        toast.success(t`Дропа створено`, { duration: 4500 })
        onClose()
        if (teamId) void navigate({ to: '/team/$teamId', params: { teamId } })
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
      onCreated(userId)
    },
  })

  /** Both endings of the contract step save a changed text first. */
  const contractMutation = useMutation({
    mutationFn: async ({ body, ready }: { body: string | null; ready: boolean }) => {
      const path = `/users/${createdUserId}/contract`
      if (body !== null) await api.patch(path, { bodyMarkdown: body })
      if (!ready) return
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
    onSuccess: (_, { ready }) => {
      toast.success(
        ready
          ? t`Користувача створено, контракт готовий до підписання`
          : t`Користувача створено, контракт збережено як чернетку`,
        { duration: 4500 },
      )
      onClose()
    },
  })

  const updateMutation = useMutation({
    // task-manager-share-slider AC 3: a changed manager share goes through the existing ADMIN-only
    // setter after the profile PATCH (no second write path).
    mutationFn: async ({ managerSharePercent, ...data }: EditRequest) => {
      const res = await api.patch<UserProfileDto>(`/users/${editingId}`, data)
      if (managerSharePercent !== undefined) {
        try {
          await api.patch(`/users/${editingId}/manager-share`, { managerSharePercent })
        } catch (error) {
          throw new ManagerShareNotSavedError(error)
        }
      }
      return res.data
    },
    // PR #1611 round 1 (CR-M-2): a failed share PATCH comes after a saved profile PATCH, so the
    // lists refresh on any outcome, not only on success.
    onSettled: () => {
      refresh('users-admin', 'users', 'teams')
      void queryClient.invalidateQueries({ queryKey: ['user-profile', editingId] })
    },
    onSuccess: ({ pendingSeniorShare: pending, seniorSharePercent }) => {
      // COPY-H-6: the live share did NOT change, a proposal was opened, and the toast says so.
      toast.success(
        pending
          ? t`Збережено. Сеньйору запропоновано ${pending.percent}% замість чинних ${seniorSharePercent}%`
          : t`Зміни збережено`,
      )
      onClose()
    },
  })

  return { createMutation, contractMutation, updateMutation }
}
