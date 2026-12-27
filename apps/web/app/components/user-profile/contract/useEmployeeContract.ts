import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import type { EmployeeContractDto, EmployeeContractStatus, RevertContractBody } from '@crm/shared'
import { contractVariablesResponseSchema, employeeContractSchema } from '@crm/shared'
import { api } from '@/lib/axios'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { assertOnline, getApiErrorMessage, getAxiosStatus } from '@/lib/axios-utils'
import { NEVER_PARKED } from '@/lib/never-parked'
import { feedbackSession } from '@/lib/undo-toast'

// ─── Action state ─────────────────────────────────────────────────────────────

export interface ContractActionState {
  /** Can the body markdown be edited. */
  editable: boolean
  /** Show the "Сохранить" button (PATCH). */
  showSave: boolean
  /** Show the "Отметить готовым" button (POST /ready). DRAFT only. */
  showMarkReady: boolean
  /** Show the "Сбросить к шаблону" button (POST /reset). DRAFT only. */
  showReset: boolean
  /** Show the "Вернуть в черновик" button (POST /revert). */
  showRevert: boolean
  /** Whether the revert action is destructive (SIGNED state — deletes ToS). */
  revertDestructive: boolean
}

/**
 * Pure helper — maps contract status to the set of available UI actions.
 * Mirrors the §4 lifecycle/action matrix in the spec.
 */
export function contractActionState(status: EmployeeContractStatus): ContractActionState {
  switch (status) {
    case 'DRAFT':
      return {
        editable: true,
        showSave: true,
        showMarkReady: true,
        showReset: true,
        showRevert: false,
        revertDestructive: false,
      }
    case 'READY_TO_SIGN':
      return {
        editable: false,
        showSave: false,
        showMarkReady: false,
        showReset: false,
        showRevert: true,
        revertDestructive: false,
      }
    case 'SIGNED':
      return {
        editable: false,
        showSave: false,
        showMarkReady: false,
        showReset: false,
        showRevert: true,
        revertDestructive: true,
      }
    case 'CANCELLED':
    default:
      return {
        editable: false,
        showSave: false,
        showMarkReady: false,
        showReset: false,
        showRevert: false,
        revertDestructive: false,
      }
  }
}

// ─── Query key factory ────────────────────────────────────────────────────────

export const contractKeys = {
  detail: (userId: string) => ['employee-contract', userId] as const,
}

// ─── Query ────────────────────────────────────────────────────────────────────

/**
 * Fetches (or lazy-creates) the active employee_contract for a user.
 * ADMIN-only endpoint: GET /api/users/:id/contract.
 */
export function useEmployeeContract(userId: string | undefined) {
  return useQuery({
    queryKey: contractKeys.detail(userId ?? ''),
    queryFn: async () => {
      const res = await api.get<unknown>(`/users/${userId}/contract`)
      return employeeContractSchema.parse(res.data)
    },
    enabled: !!userId,
    staleTime: 30_000,
    retry: false,
  })
}

// ─── Mutations ────────────────────────────────────────────────────────────────

/**
 * A 409 means the contract status moved under us (CONTRACT_STATUS_CHANGED / already moved):
 * refetch so the ADMIN sees the current status instead of the stale one.
 */
async function refetchContractOn409(
  qc: ReturnType<typeof useQueryClient>,
  userId: string,
  err: unknown,
): Promise<void> {
  if (getAxiosStatus(err) === 409) {
    // Same pair as the success paths, so the post-race state matches a fresh load (SO6-L-1).
    await Promise.all([
      qc.invalidateQueries({ queryKey: contractKeys.detail(userId) }),
      qc.invalidateQueries({ queryKey: contractVariablesKeys.detail(userId) }),
    ])
  }
}

/** PATCH /api/users/:id/contract — save body markdown. DRAFT only. */
export function useSaveContractBody(userId: string) {
  const { t } = useLingui()
  const qc = useQueryClient()
  const mutation = useMutation({
    ...NEVER_PARKED,
    mutationFn: async (bodyMarkdown: string) => {
      assertOnline()
      const res = await api.patch<unknown>(`/users/${userId}/contract`, { bodyMarkdown })
      return employeeContractSchema.parse(res.data)
    },
    onMutate: () => feedbackSession(),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: contractKeys.detail(userId) })
    },
    onError: async (err: unknown, _sent, session) => {
      // SO8-M-2: refetch first, so the page already shows the current status when the toast lands.
      await refetchContractOn409(qc, userId, err)
      if (session !== feedbackSession()) return
      toast.error(getApiErrorMessage(err, t`Не вдалося зберегти контракт`))
    },
  })
  return useOneAtATime(mutation)
}

/** POST /api/users/:id/contract/ready — DRAFT → READY_TO_SIGN. */
export function useMarkContractReady(userId: string) {
  const { t } = useLingui()
  const qc = useQueryClient()
  const mutation = useMutation({
    ...NEVER_PARKED,
    mutationFn: async () => {
      assertOnline()
      const res = await api.post<unknown>(`/users/${userId}/contract/ready`)
      return employeeContractSchema.parse(res.data)
    },
    onMutate: () => feedbackSession(),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: contractKeys.detail(userId) })
    },
    onError: async (err: unknown, _sent, session) => {
      await refetchContractOn409(qc, userId, err)
      if (session !== feedbackSession()) return
      // The refusal can name several fields to fill in: the default 4 s is too short to read it.
      toast.error(getApiErrorMessage(err, t`Не вдалося позначити готовим`), { duration: 10_000 })
    },
  })
  return useOneAtATime(mutation)
}

/** POST /api/users/:id/contract/revert — READY_TO_SIGN | SIGNED → DRAFT. */
export function useRevertContract(userId: string) {
  const { t } = useLingui()
  const qc = useQueryClient()
  const mutation = useMutation({
    ...NEVER_PARKED,
    // `expectedStatus` = the status the page shows (the one the dialog's warning was chosen from);
    // the API refuses with 409 when the contract moved meanwhile (e.g. got signed).
    mutationFn: async (expectedStatus: RevertContractBody['expectedStatus']) => {
      assertOnline()
      const body: RevertContractBody = { expectedStatus }
      const res = await api.post<unknown>(`/users/${userId}/contract/revert`, body)
      return employeeContractSchema.parse(res.data)
    },
    onMutate: () => feedbackSession(),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: contractKeys.detail(userId) }),
        qc.invalidateQueries({ queryKey: contractVariablesKeys.detail(userId) }),
      ])
    },
    onError: async (err: unknown, _sent, session) => {
      await refetchContractOn409(qc, userId, err)
      if (session !== feedbackSession()) return
      toast.error(getApiErrorMessage(err, t`Не вдалося повернути в чернетку`))
    },
  })
  return useOneAtATime(mutation)
}

/** POST /api/users/:id/contract/reset — re-derive body from active template. DRAFT only. */
export function useResetContractToTemplate(userId: string) {
  const { t } = useLingui()
  const qc = useQueryClient()
  const mutation = useMutation({
    ...NEVER_PARKED,
    mutationFn: async () => {
      assertOnline()
      const res = await api.post<unknown>(`/users/${userId}/contract/reset`)
      return employeeContractSchema.parse(res.data)
    },
    onMutate: () => feedbackSession(),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: contractKeys.detail(userId) }),
        qc.invalidateQueries({ queryKey: contractVariablesKeys.detail(userId) }),
      ])
    },
    onError: async (err: unknown, _sent, session) => {
      await refetchContractOn409(qc, userId, err)
      if (session !== feedbackSession()) return
      toast.error(getApiErrorMessage(err, t`Не вдалося скинути до шаблону`))
    },
  })
  return useOneAtATime(mutation)
}

// ─── PDF blob fetch ───────────────────────────────────────────────────────────

/**
 * Returns a function that fetches the PDF blob on demand and creates an object URL.
 * The caller is responsible for revoking the URL when done.
 * Throttle: 20 req/min — backend returns 429 if exceeded.
 */
export async function fetchContractPdfBlob(
  userId: string,
  signal?: AbortSignal,
): Promise<{ blobUrl: string; revoke: () => void }> {
  const config = signal
    ? { responseType: 'blob' as const, signal }
    : { responseType: 'blob' as const }
  const res = await api.get<Blob>(`/users/${userId}/contract/pdf`, config)
  const blobUrl = URL.createObjectURL(res.data as Blob)
  return { blobUrl, revoke: () => URL.revokeObjectURL(blobUrl) }
}

// ─── Screen 2: contract variables ────────────────────────────────────────────

export const contractVariablesKeys = {
  detail: (userId: string) => ['contract-variables', userId] as const,
}

/**
 * GET /api/users/:id/contract/variables
 * Resolves all {{token}} occurrences in the contract body with per-token metadata.
 * Used by the Screen 2 "fill variables" form.
 */
export function useContractVariables(userId: string) {
  return useQuery({
    queryKey: contractVariablesKeys.detail(userId),
    queryFn: async () => {
      const res = await api.get<unknown>(`/users/${userId}/contract/variables`)
      return contractVariablesResponseSchema.parse(res.data)
    },
    enabled: !!userId,
    staleTime: 30_000,
    retry: false,
  })
}

/**
 * PATCH /api/users/:id/contract/custom-values
 * Save admin-supplied values for custom template variables. DRAFT only.
 * On success: invalidates both the contract query and variables query.
 */
export function useSaveContractCustomValues(userId: string) {
  const { t } = useLingui()
  const qc = useQueryClient()
  const mutation = useMutation({
    ...NEVER_PARKED,
    mutationFn: async (customValues: Record<string, string>) => {
      assertOnline()
      const res = await api.patch<unknown>(`/users/${userId}/contract/custom-values`, {
        customValues,
      })
      return employeeContractSchema.parse(res.data)
    },
    onMutate: () => feedbackSession(),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: contractKeys.detail(userId) }),
        qc.invalidateQueries({ queryKey: contractVariablesKeys.detail(userId) }),
      ])
    },
    onError: async (err: unknown, _sent, session) => {
      // SO9-M-1: DRAFT-only write — on a 409 refetch first, then toast (same order as the other hooks).
      await refetchContractOn409(qc, userId, err)
      if (session !== feedbackSession()) return
      toast.error(getApiErrorMessage(err, t`Не вдалося зберегти значення змінних`))
    },
  })
  return useOneAtATime(mutation)
}

// ─── Re-export shared type for convenience ────────────────────────────────────

export type { EmployeeContractDto }
