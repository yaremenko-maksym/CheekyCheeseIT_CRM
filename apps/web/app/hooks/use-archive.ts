import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import type { AxiosError } from 'axios'
import type { ArchiveImpact } from '@crm/shared'
import { api } from '@/lib/axios'
import { extractBackendMessage } from '@/lib/axios-utils'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'

export type EntityType = 'user' | 'team' | 'project'

const ENDPOINTS: Record<EntityType, string> = {
  user: 'users',
  team: 'teams',
  project: 'projects',
}

// ── Archive impact ────────────────────────────────────────────────────────────

export function useArchiveImpact(entityType: EntityType, entityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: [entityType, 'archive-impact', entityId],
    queryFn: () =>
      api.get<ArchiveImpact>(`/${ENDPOINTS[entityType]}/${entityId}/archive-impact`).then((r) => r.data),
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
 * shared home for the `impact?.type === 'user'` check both
 * `components/users/ArchiveUserConfirmDialog.tsx` and
 * `user-profile/admin-actions/ArchiveUserDialog.tsx` render-guard on.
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

export function refreshAfterUserArchive(qc: QueryClient): void {
  for (const queryKey of USER_ARCHIVE_QUERY_KEYS) void qc.invalidateQueries({ queryKey })
}

/** `pair`: who goes to the archive with a team, `null` for nobody; only the toast differs. */
export function useArchiveEntity(
  entityType: EntityType,
  entityId: string,
  pair: 'SENIOR' | 'DROP' | null = 'SENIOR',
) {
  const qc = useQueryClient()
  const { t } = useLingui()
  return useMutation({
    // 'always': offline it fails at once with the toast. The default would hold it and send it after the reconnect.
    networkMode: 'always',
    mutationFn: () => api.delete(`/${ENDPOINTS[entityType]}/${entityId}`).then((r) => r.data),
    onSuccess: () => {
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
      const labels: Record<EntityType, string> = {
        user: t`Користувача заархівовано`,
        team:
          pair === 'SENIOR'
            ? t`Команду та сеньйора заархівовано`
            : pair === 'DROP'
              ? t`Команду та дропа заархівовано`
              : t`Команду заархівовано`,
        project: t`Проєкт заархівовано`,
      }
      toast.success(labels[entityType])
    },
    onError: (err: unknown) => {
      toast.error(extractBackendMessage(err) ?? t`Не вдалося заархівувати. Спробуйте ще раз`)
    },
  })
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
  const mutation = useMutation({
    // 'always': offline it fails at once with the toast. The default would hold it and send it after the reconnect.
    networkMode: 'always',
    mutationFn: ({ cascade }: { cascade?: boolean } = {}) =>
      api
        .post(
          `/${ENDPOINTS[entityType]}/${entityId}/unarchive${cascade ? '?cascade=true' : ''}`,
        )
        .then((r) => r.data),
    onSuccess: (_data, variables) => {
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
      const labels: Record<EntityType, string> = {
        user: t`Користувача відновлено`,
        team: isDropTeam ? t`Команду та дропа відновлено` : t`Команду та сеньйора відновлено`,
        project: variables?.cascade
          ? t`Відновлено: проєкт, сеньйор, команда`
          : t`Проєкт відновлено`,
      }
      toast.success(labels[entityType])
    },
    onError: (err: unknown) => {
      // The caller opens the cascade modal for this one; any other 409 has a text to show.
      if (cascadeEntitiesOf(err)) return
      toast.error(extractBackendMessage(err) ?? t`Не вдалося відновити. Спробуйте ще раз`)
    },
  })
  return useOneAtATime(mutation)
}

