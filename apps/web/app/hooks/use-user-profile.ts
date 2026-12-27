import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { UseMutationResult } from '@tanstack/react-query'
import { toast } from 'sonner'
import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import type { ProjectDetailDto, UserProfileDto, UserWithPermissionsResponse } from '@crm/shared'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { api } from '@/lib/axios'
import {
  assertOnline,
  getApiErrorMessage,
  getAxiosStatus,
  hasNoAnswer,
  isUserSavedViewUnavailable,
} from '@/lib/axios-utils'
import { dismissUndoOf, feedbackSession, snackbar } from '@/lib/undo-toast'
import { dropWrite, putWrite } from '@/lib/user-writes'
// Type-only — no runtime edge, so this does not create the ESM import cycle
// `cancel-pending-share.tsx` itself imports `seniorShareErrorMessage` FROM
// this file (see pending-share.ts's own doc for why that class of cycle is
// taken seriously here). `PendingShareScope` is the single source for the
// 'user' | 'project' branch both approve/reject below and
// `useCancelPendingShare` already share — task addendum item 2
// ("не плодить третий файл с той же scope-веткой").
import type { PendingShareScope } from '@/components/pending-share/cancel-pending-share'
// CR-M-2 (fix-round 3): the real constant, not a `['pending']` literal — a
// rename of the key must reach these two invalidations too, and a literal
// would have survived one silently (`use-project-approvals.ts` and
// `cancel-pending-share.tsx` already imported it).
import { PENDING_QUERY_KEY } from '@/hooks/use-pending-items'
import { NEVER_PARKED } from '@/lib/never-parked'

/**
 * task-648-fix-round-1 (COPY-H-4). `ApprovalsService.assertRespondable`'s two
 * generic exceptions — 404 "нет живой строки" / 409 "уже получила ответ" —
 * are shared across every subject type (project drafts, senior-share
 * proposals, …), so their message is necessarily generic Russian, not
 * senior-share-specific. This maps the STATUS to a message that names the
 * actual next step for a caller sitting on a stale share-confirmation
 * banner, rather than surfacing the backend's generic wording verbatim
 * (`getApiErrorMessage`'s Priority 1 would otherwise do exactly that —
 * `extractBackendMessage` treats it as a genuine business message, not a
 * generic HTTP reason phrase). Exported so `$projectId.tsx`'s identical
 * project-level mutations use the SAME two messages — one concept, one
 * wording, on both surfaces.
 */
/*
 * task-648-fix-round-4 (COPY-M-18). Both messages below used to name the fact
 * «подтверждение» / «процент» — the vocabulary of round 1, when that WAS the
 * canonical name (COPY-M-2). Round 3 chose «предложение» and carried it to
 * five surfaces, which left these two in the minority rather than settling
 * anything: the cancel button now routes through this helper as well, so a
 * reader who pressed «Отменить предложение» was answered «Подтверждение
 * недоступно» — one object, two words, one gesture apart.
 */
// task-i18n-stage3a (Task 2) — a plain function, called from mutation
// `onError` callbacks (this file) AND from event handlers in
// `cancel-pending-share.tsx` / `SeniorShareApprovalActions.tsx` /
// `$projectId.tsx` (wave b/c, out of this PR's perimeter — see the task
// file's "Граница с параллельными задачами") that are NOT guaranteed to run
// during render, so it cannot call `useLingui()` (React Hook rule). Reads
// the global `i18n` singleton (`@lingui/core`, the same one `translateApiError`
// in `axios-utils.ts` already uses for the identical reason) instead. The
// `fallback` parameter itself stays an opaque `string`, untranslated by this
// function — it is supplied by callers outside this PR's perimeter and
// still Russian there; `useApproveSeniorShareChange`/
// `useRejectSeniorShareChange` below (inside this file, hooks) pass an
// already-`t`-resolved fallback.
export function seniorShareErrorMessage(err: unknown, fallback?: string): string {
  const status = getAxiosStatus(err)
  if (status === 404) {
    return i18n._(
      msg`Пропозиція недоступна: вона застаріла або адресована не вам. Оновіть сторінку.`,
    )
  }
  if (status === 409) {
    return i18n._(msg`Рішення щодо цієї пропозиції вже ухвалено. Оновіть сторінку.`)
  }
  // task-648-fix-round-2 (COPY-L-6): merging four call sites onto one helper
  // in round 1 also merged their four named fallbacks into one anonymous
  // fallback. The 404/409 mapping is genuinely shared; the last-resort
  // wording is not — each caller knows which action it was attempting and
  // now says so.
  // fix-round 1 (COPY-M-2): identical to `api-error.GENERIC` in both
  // languages — this branch fires exactly when the server explained
  // nothing (no code, no message), the same situation GENERIC covers.
  return getApiErrorMessage(err, fallback ?? i18n._(msg`Не вдалося виконати дію. Спробуйте ще раз`))
}

export function useUser(
  userId: string | undefined,
  enabled = true,
  /** `always`: asked again on every mount, however fresh the cached answer is. */
  refetchOnMount: true | 'always' = true,
) {
  return useQuery({
    queryKey: ['user-profile', userId],
    queryFn: () => api.get<UserWithPermissionsResponse>(`/users/${userId}`).then((r) => r.data),
    enabled: enabled && !!userId,
    staleTime: 30_000,
    refetchOnMount,
  })
}

export function useMe(enabled = true) {
  return useQuery({
    queryKey: ['user-profile', 'me'],
    queryFn: () => api.get<UserWithPermissionsResponse>('/users/me').then((r) => r.data),
    enabled,
    staleTime: 30_000,
  })
}

/**
 * task-user-emails-invite (spec §5 — "Админ должен уметь выслать
 * приглашение заново"). Mirrors `useAdminSetNote`'s shape — invalidates the
 * profile query so `personalEmailCanLogin`/`personalContactVisible` (unlikely
 * to change here, but the row's `updatedAt` does) stay fresh, no optimistic
 * update (the action has no visible field to flip locally — a toast is the
 * whole UI signal).
 */
export function useResendPersonalEmailInvite(userId: string) {
  const qc = useQueryClient()
  const { t } = useLingui()
  const mutation = useMutation({
    ...NEVER_PARKED,
    mutationFn: async () => {
      assertOnline()
      const res = await api.post<{ ok: true; delivered: boolean }>(
        `/users/${userId}/personal-email/resend-invite`,
      )
      return res.data
    },
    onMutate: () => feedbackSession(),
    onSuccess: (data, _, session) => {
      if (session !== feedbackSession()) return
      qc.invalidateQueries({ queryKey: ['user-profile', userId] })
      // COPY-M-1 (copy-review PR #623 round 4): the API now reports whether
      // the mail actually left the process — `sendInvite` swallows delivery
      // failures (no API key, exhausted retries) and used to unconditionally
      // return `{ ok: true }`, so this toast claimed the mail was resent
      // even when nothing was sent.
      if (data.delivered) {
        snackbar({ message: msg`Запрошення надіслано на особистий email` })
      } else {
        toast.error(
          t`Запрошення не надіслано. Поштовий сервіс не відповів. Спробуйте ще раз за кілька хвилин`,
        )
      }
    },
    onError: (e: Error, _, session) => {
      if (session !== feedbackSession()) return
      toast.error(getApiErrorMessage(e, t`Не вдалося надіслати запрошення. Спробуйте ще раз`))
    },
  })
  return useOneAtATime(mutation)
}

/**
 * ADMIN action (security-review PR #623 round 4, owner decision — see
 * `changePersonalEmailSchema`'s doc, `@crm/shared`). Changes or removes a
 * user's personal address; the backend revokes login on whatever address
 * was there before, unconditionally — see `UsersService.changePersonalEmail`.
 * `personalEmail: null` removes it.
 */
export function useChangePersonalEmail(userId: string) {
  const qc = useQueryClient()
  const { t } = useLingui()
  const mutation = useMutation({
    ...NEVER_PARKED,
    mutationFn: async (personalEmail: string | null) => {
      assertOnline()
      const res = await api.patch<{ ok: true; delivered: boolean | null }>(
        `/users/${userId}/personal-email`,
        { personalEmail },
      )
      return res.data
    },
    onMutate: () => feedbackSession(),
    onSuccess: (data, _, session) => {
      if (session !== feedbackSession()) return
      qc.invalidateQueries({ queryKey: ['user-profile', userId] })
      if (data.delivered === null) {
        // COPY-M-13 (copy-review PR #623 round 5): this branch's own comment
        // already says a no-op resubmit can't reach here — the submit button
        // is disabled on `isNoop` (`ChangePersonalEmailDialog`) — so in
        // practice this IS the removal branch, and a generic "saved" toast
        // (the same word an admin-note edit gets) said nothing about the
        // access that was just revoked.
        snackbar({ message: msg`Особистий email видалено. Увійти через нього більше не можна` })
      } else if (data.delivered) {
        snackbar({ message: msg`Запрошення надіслано на особистий email` })
      } else {
        toast.error(
          t`Запрошення не надіслано. Поштовий сервіс не відповів. Спробуйте ще раз за кілька хвилин`,
        )
      }
    },
    onError: (e: Error, _, session) => {
      if (session !== feedbackSession()) return
      toast.error(getApiErrorMessage(e, t`Не вдалося змінити особистий email. Спробуйте ще раз`))
    },
  })
  return useOneAtATime(mutation)
}

/**
 * task-648-fix-round-1 (COPY-M-3) + task-pending-screen addendum item 2
 * (2026-09-07: "обобщить пару из use-user-profile.ts параметром scope,
 * симметрично useCancelPendingShare"). `data` is `UserWithPermissionsResponse`
 * for `scope: 'user'`, `ProjectDetailDto` for `scope: 'project'` — narrowed
 * the same way `cancel-pending-share.tsx#effectivePercentOf` already does,
 * so the toast can always name the real number the server settled on.
 */
/**
 * COPY-L-1 (fix-round 3): the project's own name, for a toast that has to
 * survive the row it referred to disappearing. Narrowed exactly like
 * `confirmedPercentOf` below — both `approve` and `reject` return the same
 * `ProjectDetailDto` (`ProjectsService.rejectSeniorShareChange` ends in
 * `loadForResponse`).
 *
 * COPY-M-10 (#667 fix-round 4): reads `companyName`, not `name`. Round 3
 * deliberately mirrored `PendingService`'s share-row title, which at the
 * time interpolated the project's `name` — and that title was itself the
 * defect: `name` is the internal label («AI Platform v2»), while the whole
 * product identifies a project by its company («TechCorp AI») — `ProjectRow`,
 * the project row on this very screen, `ProjectApprovalActions` and both
 * project toasts. Both halves moved together; the mirror still holds.
 *
 * Returns `null` rather than throwing on a 204/`{}`: an unnamed sentence is
 * a degradation, ««undefined»» in front of the user is a defect — and the
 * same goes for an empty or non-string value, which is why both are checked
 * here rather than left to the caller's truthiness (callers compare to
 * `null`, so an empty string WOULD have reached the user as «по проекту «»»).
 *
 * Takes no `scope`: a user-scope response has no top-level `name` to find,
 * and the user-scope sentences never interpolate one — a `scope === 'user'`
 * early return here was a branch no test could ever distinguish.
 */
function projectNameOf(data: unknown): string | null {
  const name = (data as ProjectDetailDto | undefined)?.companyName
  return typeof name === 'string' && name.length > 0 ? name : null
}

function confirmedPercentOf(scope: PendingShareScope, data: unknown): number | null {
  if (scope === 'user') {
    const percent = (data as UserWithPermissionsResponse | undefined)?.user?.seniorSharePercent
    return typeof percent === 'number' ? percent : null
  }
  const percent = (data as ProjectDetailDto | undefined)?.effectiveSeniorSharePercent
  return typeof percent === 'number' ? percent : null
}

export const shareAnswerKey = (scope: PendingShareScope, id: string) => [
  // Stryker disable next-line StringLiteral: the first element is only a namespace; any constant keeps the key per proposal
  'senior-share-answer',
  scope,
  id,
]

/**
 * One answer at a time per proposal, read at the press: the button learns of the other answer only
 * with the next render.
 */
export function useOneAnswer<TData, TError, TVariables>(
  scope: PendingShareScope,
  id: string,
  mutation: UseMutationResult<TData, TError, TVariables>,
): UseMutationResult<TData, TError, TVariables> {
  const qc = useQueryClient()
  const mutate: typeof mutation.mutate = (...call) => {
    if (qc.isMutating({ mutationKey: shareAnswerKey(scope, id) }) === 0) mutation.mutate(...call)
  }
  return { ...mutation, mutate } as typeof mutation
}

/** While either answer is on its way, the buttons of both are dimmed. */
export function useIsAnsweringShare(scope: PendingShareScope, id: string): boolean {
  return useIsMutating({ mutationKey: shareAnswerKey(scope, id) }) > 0
}

/**
 * task-pending-share (position 5, design spec §4.3), generalized by
 * task-pending-screen addendum item 2 (2026-09-07) to cover BOTH the
 * affected SENIOR confirming their own base share % (`scope: 'user'`) and a
 * SENIOR confirming a project-level override from the `/pending` screen
 * (`scope: 'project'`, the previously-inline `$projectId.tsx`
 * `PendingShareApprovalBanner` mutation's twin — see `SeniorShareApprovalActions`,
 * the new caller this generalization exists for). Self-only by construction
 * either way (the endpoint 404s for anyone who isn't the invited approver,
 * same as `ProjectsService.approveDraft`'s pattern) — the caller only ever
 * supplies the viewer's own id, never someone else's.
 */
export function useApproveSeniorShareChange(scope: PendingShareScope, id: string) {
  const qc = useQueryClient()
  const { t } = useLingui()
  const invalidate = () => {
    if (scope === 'user') {
      qc.invalidateQueries({ queryKey: ['user-profile', id] })
      qc.invalidateQueries({ queryKey: ['user-profile', 'me'] })
    } else {
      qc.invalidateQueries({ queryKey: ['projects', id] })
      qc.invalidateQueries({ queryKey: ['projects'] })
    }
    // Both scopes can appear on the /pending screen's `mine` list.
    qc.invalidateQueries({ queryKey: PENDING_QUERY_KEY })
  }
  const mutation = useMutation({
    mutationKey: shareAnswerKey(scope, id),
    ...NEVER_PARKED,
    mutationFn: async () => {
      assertOnline()
      const response = await api.post<UserWithPermissionsResponse | ProjectDetailDto>(
        scope === 'user'
          ? `/users/${id}/senior-share/approve`
          : `/projects/${id}/senior-share/approve`,
      )
      return response.data
    },
    onMutate: () => feedbackSession(),
    onSuccess: (data, _, session) => {
      if (session !== feedbackSession()) return
      invalidate()
      const percent = confirmedPercentOf(scope, data)
      // task-648-fix-round-1 (COPY-M-3): names the ACTUAL confirmed value —
      // "новый процент подтверждён" stopped being new the instant it was
      // confirmed, and was outright false for a clear-override proposal.
      // COPY-L-1 (fix-round 3): name the OBJECT. Both sentences were lifted
      // verbatim from `$projectId.tsx`, a page about ONE project, where the
      // address said which one; on `/pending` several proposals sit next to
      // each other and the row acted on vanishes as the toast appears.
      // «Доля по умолчанию» is also exactly how the row is titled there.
      const projectName = projectNameOf(data)
      snackbar({
        message:
          percent === null
            ? msg`Пропозицію щодо частки підтверджено`
            : scope === 'user'
              ? msg`Частка за замовчуванням тепер ${percent}%`
              : projectName !== null
                ? msg`Частка в проєкті «${projectName}» тепер ${percent}%`
                : msg`Частка в проєкті тепер ${percent}%`,
      })
    },
    // task-648-fix-round-1 (QA-MED-5): refetch on failure too — a stale
    // banner/row from a proposal already resolved elsewhere (409/404) must
    // not stay clickable, showing a number that no longer means anything.
    onError: (e: unknown, _, session) => {
      if (session !== feedbackSession()) return
      toast.error(seniorShareErrorMessage(e, t`Не вдалося підтвердити. Спробуйте ще раз`))
      invalidate()
    },
  })
  return useOneAnswer(scope, id, mutation)
}

/** Rejection counterpart of `useApproveSeniorShareChange` — reason required (design spec §3 decision 3). Same `scope` generalization, same reasoning. */
export function useRejectSeniorShareChange(scope: PendingShareScope, id: string) {
  const qc = useQueryClient()
  const { t } = useLingui()
  const invalidate = () => {
    if (scope === 'user') {
      qc.invalidateQueries({ queryKey: ['user-profile', id] })
      qc.invalidateQueries({ queryKey: ['user-profile', 'me'] })
    } else {
      qc.invalidateQueries({ queryKey: ['projects', id] })
      qc.invalidateQueries({ queryKey: ['projects'] })
    }
    qc.invalidateQueries({ queryKey: PENDING_QUERY_KEY })
  }
  const mutation = useMutation({
    mutationKey: shareAnswerKey(scope, id),
    ...NEVER_PARKED,
    // Stryker disable next-line ArrowFunction: the mutated node here is the WHOLE `mutationFn` value — `onSuccess` below takes no argument (a rejection has no confirmed percent to name), so the resolved response body is never read by anything downstream.
    mutationFn: async (reason: string) => {
      assertOnline()
      const response = await api.post<unknown>(
        scope === 'user'
          ? `/users/${id}/senior-share/reject`
          : `/projects/${id}/senior-share/reject`,
        { reason },
      )
      return response.data
    },
    onMutate: () => feedbackSession(),
    onSuccess: (data, _, session) => {
      if (session !== feedbackSession()) return
      invalidate()
      // task-648-fix-round-5 (COPY-M-20) kept ONE sentence for both scopes,
      // because the only two callers then were pages about a single subject.
      // COPY-L-1 (fix-round 3): on `/pending` the subject is no longer
      // implied — the reject endpoint returns the updated `ProjectDetailDto`,
      // so the project can be named from the same response. The tail
      // ("previous percentage applies, admin will see the reason") is
      // unchanged in meaning (task-i18n-stage3a, Task 2 — translated to uk).
      // fix-round 1 (COPY-M-5): three WHOLE messages, not a shared `{tail}`
      // fragment spliced into three prefixes — a spliced fragment starts
      // lowercase and the en translator never sees the full sentence, so the
      // two languages agreeing on grammar was accidental.
      const projectName = projectNameOf(data)
      snackbar({
        message:
          scope === 'user'
            ? msg`Частка за замовчуванням: пропозицію відхилено, лишається попередня. Адміністратор побачить причину`
            : projectName !== null
              ? msg`Частка в проєкті «${projectName}»: пропозицію відхилено, лишається попередня. Адміністратор побачить причину`
              : msg`Пропозицію відхилено, лишається попередня частка. Адміністратор побачить причину`,
      })
    },
    onError: (e: unknown, _, session) => {
      if (session !== feedbackSession()) return
      toast.error(seniorShareErrorMessage(e, t`Не вдалося відхилити. Спробуйте ще раз`))
      invalidate()
    },
  })
  return useOneAnswer(scope, id, mutation)
}

/** The undo of an archive that somebody has taken back or repeated since: nothing was sent. */
class ArchivedAnewError extends Error {}
/** Nobody could say when the person was archived, or somebody else asks by now: no restore was sent. */
class ArchiveNotReadError extends Error {}

/** `made`: when the archive was made that is to be taken back. */
async function assertSameArchive(userId: string, made: string): Promise<void> {
  const { user } = await api
    .get<UserWithPermissionsResponse>(`/users/${userId}`)
    .then(({ data }) => data)
    .catch(() => {
      throw new ArchiveNotReadError()
    })
  // shortcut: a change in the milliseconds between this read and the restore is not seen.
  if (user.archivedAt?.toString() !== made) throw new ArchivedAnewError()
}

// Stryker disable next-line StringLiteral: the first element is only a namespace; any constant keeps the per-user key
const unarchiveUserKey = (userId: string) => ['user-unarchive', userId]

/**
 * The restore write and its side effects, shared by the profile menu and the Users list.
 * `role`: a SENIOR and a DROP come back together with their team.
 */
function useUnarchiveOptions(
  userId: string,
  role: UserProfileDto['role'] | undefined,
  /** Who came back, where the page does not say it. */
  name?: string,
) {
  const qc = useQueryClient()
  // Local binding named `t`/`msg` would shadow the `@lingui/react/macro` `t`
  // and `@lingui/core/macro` `msg` imports used elsewhere in this file —
  // `message` instead.
  const { t } = useLingui()
  return {
    mutationFn: () => api.post(`/users/${userId}/unarchive`).then((r) => r.data),
    // At the start: the archive snackbar must not send a second restore behind this one.
    onMutate: () => {
      dismissUndoOf(userId)
      return feedbackSession()
    },
    /**
     * On any outcome: an error can follow a saved restore (USER_SAVED_VIEW_UNAVAILABLE).
     * @returns the Users list refetch, for a caller that waits for it
     */
    refresh: () => {
      qc.invalidateQueries({ queryKey: ['user-profile', userId] })
      qc.invalidateQueries({ queryKey: ['users'] })
      const listRefetch = qc.invalidateQueries({ queryKey: ['users-admin'] })
      if (role === 'SENIOR' || role === 'DROP') {
        qc.invalidateQueries({ queryKey: ['teams'] })
      }
      return listRefetch
    },
    onSuccess: () => {
      const message = name
        ? role === 'SENIOR'
          ? msg`Сеньйора та команду відновлено: ${name}`
          : role === 'DROP'
            ? msg`Дропа та команду відновлено: ${name}`
            : msg`Користувача відновлено: ${name}`
        : role === 'SENIOR'
          ? msg`Сеньйора та команду відновлено`
          : role === 'DROP'
            ? msg`Дропа та команду відновлено`
            : msg`Користувача відновлено`
      snackbar({ message })
    },
    onError: (e: Error) =>
      toast.error(getApiErrorMessage(e, t`Не вдалося відновити користувача. Спробуйте ще раз`)),
  }
}

/**
 * One restore at a time per user: the pending state is read from the mutation cache by user, so
 * every control shares it and a second request is never sent while one is pending.
 */
function useOneRestore(
  userId: string,
  options: Pick<ReturnType<typeof useUnarchiveOptions>, 'mutationFn'> & {
    onMutate: () => unknown
    onSuccess: (data: unknown, variables: void, session: unknown) => unknown
    onError: (error: Error, variables: void, session: unknown) => void
    onSettled: () => unknown
  },
) {
  const qc = useQueryClient()
  const mutationKey = unarchiveUserKey(userId)
  // Offline a restore fails at once: a parked one would be sent after a reconnect, maybe by someone
  // else.
  const { mutate } = useMutation({ ...options, mutationKey, ...NEVER_PARKED })
  const isPending = useIsMutating({ mutationKey }) > 0
  return {
    isPending,
    mutate: () => {
      if (qc.isMutating({ mutationKey }) === 0) mutate()
    },
  }
}

/** The profile menu's restore: pending for the write alone, as before the Users list was rebuilt. */
export function useUnarchiveUser(userId: string, role: UserProfileDto['role']) {
  const { refresh, onSuccess, onError, ...options } = useUnarchiveOptions(userId, role)
  return useOneRestore(userId, {
    ...options,
    onSuccess: (_data, _, session) => {
      if (session === feedbackSession()) onSuccess()
    },
    onError: (error, _, session) => {
      if (session === feedbackSession()) onError(error)
    },
    onSettled: () => {
      void refresh()
    },
  })
}

/**
 * The one restore entry of a user for every control of the Users list that offers it (desktop row,
 * touch row, row sheet): the pending state is read from the mutation cache by user, so it is shared
 * by every mounted control and survives a row that unmounts and mounts again, and a second request
 * is never sent while one is pending. Pending lasts until the Users list has refetched.
 *
 * The cached lists take the new status from the successful write first: if the refetch then fails,
 * nothing offers a second restore. The list on the screen keeps the row (`use-restored-rows.ts`).
 *
 * A failure stays above the list until it is settled (`lib/user-writes.ts`), not in a toast: the
 * control may be gone with its row.
 */
export function useGuardedUnarchive(
  userId: string,
  opts: {
    name: string
    role?: UserProfileDto['role']
    /** Before the person leaves the cached archive: the list that shows them keeps the row. */
    onRestored?: () => void
    /** For an undo: when its archive was made, if that is known. */
    archivedAt?: () => string | undefined
  },
) {
  const qc = useQueryClient()
  const { i18n } = useLingui()
  const { mutationFn, onMutate, onSuccess, onError, refresh } = useUnarchiveOptions(
    userId,
    opts.role,
    opts.name,
  )
  const writeId = `restore-${userId}`
  const markRestored = () => {
    opts.onRestored?.()
    dropWrite(writeId)
    for (const query of qc.getQueryCache().findAll({ queryKey: ['users-admin'] })) {
      const rows = query.state.data
      if (!Array.isArray(rows)) continue
      const archiveOnly =
        (query.queryKey[1] as { archived?: string } | undefined)?.archived === 'true'
      qc.setQueryData(
        query.queryKey,
        archiveOnly
          ? rows.filter((row: { id: string }) => row.id !== userId)
          : rows.map((row: { id: string }) =>
              row.id === userId ? { ...row, archivedAt: null } : row,
            ),
      )
    }
  }
  const restore = useOneRestore(userId, {
    mutationFn: async () => {
      const made = opts.archivedAt?.()
      const session = feedbackSession()
      if (made) await assertSameArchive(userId, made)
      if (session !== feedbackSession()) throw new ArchiveNotReadError()
      return mutationFn()
    },
    onMutate,
    onError: (error, _, session) => {
      // The account changed meanwhile: the name is not for the new one.
      if (session !== feedbackSession()) return
      if (error instanceof ArchivedAnewError) {
        const { name } = opts
        toast.error(
          i18n._(msg`Нічого не змінено: користувача ${name} тим часом відновили або архівували ще раз`),
        )
        return
      }
      if (isUserSavedViewUnavailable(error)) {
        markRestored()
        onError(error)
        return
      }
      putWrite({
        id: writeId,
        kind: 'restore',
        state:
          !(error instanceof ArchiveNotReadError) && hasNoAnswer(error) ? 'unknown' : 'failed',
        userId,
        name: opts.name,
        open: false,
        holdsValues: false,
        onRetry: () => {
          dropWrite(writeId)
          restore.mutate()
        },
      })
    },
    onSuccess: (_data, _, session) => {
      // As above.
      if (session !== feedbackSession()) return
      markRestored()
      onSuccess()
    },
    // Returned, so the write stays pending until the mounted Users list has the server's answer.
    onSettled: refresh,
  })
  return restore
}
