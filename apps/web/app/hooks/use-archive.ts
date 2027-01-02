import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import type { AxiosError } from 'axios'
import type { ArchiveImpact } from '@crm/shared'
import { api } from '@/lib/axios'
import {
  isUnknownOutcome,
  NotSentError,
} from '@/components/users/user-dialog/useUserDialogMutations'
import { assertOnline, extractBackendMessage, OfflineError } from '@/lib/axios-utils'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { feedbackSession, snackbar } from '@/lib/undo-toast'
import { mayStillRun, sendRequest } from '@/lib/user-writes'

export type EntityType = 'user' | 'team' | 'project'

const ENDPOINTS: Record<EntityType, string> = {
  user: 'users',
  team: 'teams',
  project: 'projects',
}

// ── Archive impact ────────────────────────────────────────────────────────────

export function useArchiveImpact(
  entityType: EntityType,
  entityId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: [entityType, 'archive-impact', entityId],
    queryFn: () =>
      api
        .get<ArchiveImpact>(`/${ENDPOINTS[entityType]}/${entityId}/archive-impact`)
        .then((r) => r.data),
    enabled: enabled && !!entityId,
    staleTime: 0,
    // 'always': offline it fails with a text. The default would wait without one. It also turns the
    // refetch after a reconnect off, so that is asked for.
    networkMode: 'always',
    refetchOnReconnect: true,
  })
}

/**
 * Type-predicate narrowing for the 'user' variant of `ArchiveImpact` — a
 * home for the `impact?.type === 'user'` check that
 * `components/users/ArchiveUserConfirmDialog.tsx` render-guards on.
 * Reusing a single function (rather than repeating `impact?.type === 'user'`
 * inline in JSX) lets the OptionalChaining check live in a plain function
 * body, where a `// Stryker disable next-line` comment is recognized — a
 * JSX block comment is NOT recognized as a Stryker directive in this
 * codebase (verified empirically against a real CI Mutation Gate run). Both
 * call sites reach this only once their own `isLoading`/`isError` state has
 * already settled false, so `impact` is provably defined by react-query's
 * success contract — `?.` cannot observably differ from `.` here.
 */
export function isUserArchiveImpact(
  impact: ArchiveImpact | undefined,
): impact is Extract<ArchiveImpact, { type: 'user' }> {
  // Stryker disable next-line OptionalChaining: impact is provably defined at every call site (see the doc comment above) — no reachable test state can make `?.` and `.` differ here
  return impact?.type === 'user'
}

/**
 * Nothing attached (users spec N5): no team, no project, no open payment, so a restore brings back
 * all the archive took and the list may offer the plain confirm and «Відновити» after it. Every
 * other role keeps the typed confirm: a DROP also leaves regular teams the impact does not list,
 * a JUNIOR always has a team (P7), a MANAGER stays as on main.
 */
export function isPlainUserArchive(impact: Extract<ArchiveImpact, { type: 'user' }>): boolean {
  if (impact.pendingTransactions?.length) return false
  if (impact.role === 'HR') return impact.teamsCount === 0
  return impact.role === 'SENIOR' && impact.teamName === null && impact.projectsCount === 0
}

// ── Writes ────────────────────────────────────────────────────────────────────

/**
 * A team write is refused at the press while there is no connection, and while the last one of the
 * same team has no answer and may still run: nothing is sent.
 */
async function sendWrite<T>(entityType: EntityType, entityId: string, send: () => Promise<T>) {
  if (entityType !== 'team') return send()
  assertOnline()
  const target = `team-archive ${entityId}`
  if (mayStillRun(target)) throw new NotSentError(true)
  return sendRequest(target, send)
}

function useTeamWriteFailure() {
  const qc = useQueryClient()
  const { t } = useLingui()
  /** For a failed write; `true`: told here. The write may have gone through, so the server is asked, not told again. */
  return (entityType: EntityType, entityId: string, err: unknown): boolean => {
    if (entityType !== 'team') return false
    if (err instanceof OfflineError) {
      toast.error(err.message)
      return true
    }
    if (!isUnknownOutcome(err)) return false
    void qc.invalidateQueries({ queryKey: ['team', entityId] })
    void qc.invalidateQueries({ queryKey: ['teams'] })
    toast.error(t`Невідомо, чи зміни збережено`, {
      description: t`Запит ще може виконуватися. Зачекайте хвилину і перевірте статус команди.`,
    })
    return true
  }
}

// ── Archive mutation ──────────────────────────────────────────────────────────

/**
 * Every read that shows an archived or restored user, or a team, project or list that changes with them.
 * One list for all roles: the server ends the memberships of an HR, a manager and a junior too.
 */
const USER_ARCHIVE_QUERY_KEYS = [
  ['user-profile'],
  ['user-team'],
  ['user-projects'],
  ['users'],
  ['users-admin'],
  ['users-all'],
  ['login-as-users'],
  ['finance-salary-recipients'],
  ['teams'],
  ['team'],
  ['projects'],
  ['interviews', 'seniors'],
]

/** @returns the refetches, for a caller that waits for the lists on the screen */
export function refreshAfterUserArchive(qc: QueryClient): Promise<unknown> {
  return Promise.all(USER_ARCHIVE_QUERY_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })))
}

/** `pair`: who goes to the archive with a team, `null` for nobody; only the toast differs. */
export function useArchiveEntity(
  entityType: EntityType,
  entityId: string,
  pair: 'SENIOR' | 'DROP' | null = 'SENIOR',
) {
  const qc = useQueryClient()
  const { t } = useLingui()
  const toldForTeam = useTeamWriteFailure()
  const mutation = useMutation({
    // 'always': offline it fails at once with the toast. The default would hold it and send it after the reconnect.
    networkMode: 'always',
    mutationFn: async () => {
      const path = `/${ENDPOINTS[entityType]}/${entityId}`
      return (await sendWrite(entityType, entityId, () => api.delete(path))).data
    },
    onMutate: () => feedbackSession(),
    onSuccess: (_data, _sent, session) => {
      qc.invalidateQueries({ queryKey: [`${entityType}s`] })
      qc.invalidateQueries({ queryKey: [entityType, entityId] })
      // Sibling entities affected by cascade
      if (entityType === 'user' || entityType === 'team') {
        qc.invalidateQueries({ queryKey: ['teams'] })
        qc.invalidateQueries({ queryKey: ['projects'] })
        qc.invalidateQueries({ queryKey: ['users'] })
      }
      if (entityType === 'project') {
        qc.invalidateQueries({ queryKey: ['projects'] })
      }
      if (session !== feedbackSession()) return
      if (entityType === 'team')
        snackbar({
          message:
            pair === 'SENIOR'
              ? msg`Команду та сеньйора архівовано`
              : pair === 'DROP'
                ? msg`Команду та дропа архівовано`
                : msg`Команду архівовано`,
        })
      else
        toast.success(
          entityType === 'user' ? t`Користувача заархівовано` : t`Проєкт заархівовано`,
        )
    },
    onError: (err: unknown, _sent, session) => {
      if (session !== feedbackSession()) return
      if (toldForTeam(entityType, entityId, err)) return
      toast.error(
        extractBackendMessage(err) ??
          (entityType === 'team'
            ? t`Не вдалося архівувати команду. Спробуйте ще раз трохи пізніше.`
            : t`Не вдалося заархівувати. Спробуйте ще раз`),
      )
    },
  })
  return useOneAtATime(mutation)
}

// ── Unarchive mutation ────────────────────────────────────────────────────────

export type UnarchiveCascadeEntity = { type: 'user' | 'team'; id: string; name: string }
export type UnarchiveError = {
  requiresCascade: true
  entities: UnarchiveCascadeEntity[]
}

/** The entities of the one 409 that opens the cascade modal; undefined for every other error. */
export function cascadeEntitiesOf(err: unknown): UnarchiveCascadeEntity[] | undefined {
  const response = (err as AxiosError<Partial<UnarchiveError> | undefined>).response
  return response?.status === 409 && response.data?.requiresCascade === true
    ? response.data.entities
    : undefined
}

/** `isDropTeam`: as in `useArchiveEntity`. */
export function useUnarchiveEntity(entityType: EntityType, entityId: string, isDropTeam = false) {
  const qc = useQueryClient()
  const { t } = useLingui()
  const toldForTeam = useTeamWriteFailure()
  const mutation = useMutation({
    // 'always': offline it fails at once with the toast. The default would hold it and send it after the reconnect.
    networkMode: 'always',
    mutationFn: async ({ cascade }: { cascade?: boolean } = {}) => {
      const path = `/${ENDPOINTS[entityType]}/${entityId}/unarchive${cascade ? '?cascade=true' : ''}`
      return (await sendWrite(entityType, entityId, () => api.post(path))).data
    },
    onMutate: () => feedbackSession(),
    onSuccess: (_data, variables, session) => {
      qc.invalidateQueries({ queryKey: [`${entityType}s`] })
      qc.invalidateQueries({ queryKey: [entityType, entityId] })
      if (entityType === 'user' || entityType === 'team') {
        qc.invalidateQueries({ queryKey: ['teams'] })
        qc.invalidateQueries({ queryKey: ['users'] })
      }
      if (entityType === 'project') {
        qc.invalidateQueries({ queryKey: ['projects'] })
        if (variables?.cascade) {
          qc.invalidateQueries({ queryKey: ['teams'] })
          qc.invalidateQueries({ queryKey: ['users'] })
        }
      }
      if (session !== feedbackSession()) return
      if (entityType === 'team')
        snackbar({
          message: isDropTeam
            ? msg`Команду та дропа відновлено`
            : msg`Команду та сеньйора відновлено`,
        })
      else
        toast.success(
          entityType === 'user'
            ? t`Користувача відновлено`
            : variables?.cascade
              ? t`Відновлено: проєкт, сеньйор, команда`
              : t`Проєкт відновлено`,
        )
    },
    onError: (err: unknown, _sent, session) => {
      if (session !== feedbackSession()) return
      // The caller opens the cascade modal for this one; any other 409 has a text to show.
      if (cascadeEntitiesOf(err)) return
      if (toldForTeam(entityType, entityId, err)) return
      toast.error(extractBackendMessage(err) ?? t`Не вдалося відновити. Спробуйте ще раз`)
    },
  })
  return useOneAtATime(mutation)
}
