import type { RefObject } from 'react'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { i18n } from '@lingui/core'
import { msg, select } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import type {
  PaymentRequisites,
  ProjectDetailDto,
  SetNoteDto,
  UpdateProfileDto,
  UserProfileDto,
  UserWithPermissionsResponse,
} from '@crm/shared'
import { api } from '@/lib/axios'
import { extractBackendMessage, getApiErrorMessage, getAxiosStatus } from '@/lib/axios-utils'
import { assertOnline, writeErrorMessage } from '@/lib/write-errors'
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
import { refreshAfterUserArchive } from '@/hooks/use-archive'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { PENDING_QUERY_KEY, readPendingItems } from '@/hooks/use-pending-items'
import {
  assertShownProposal,
  notSentText,
  ShareProposalUnreadError,
} from '@/components/pending-share/share-proposal'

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
  const notSent = notSentText(err)
  if (notSent !== null) return notSent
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
  return writeErrorMessage(err, fallback ?? i18n._(msg`Не вдалося виконати дію. Спробуйте ще раз`))
}

export function useUser(userId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['user-profile', userId],
    queryFn: () => api.get<UserWithPermissionsResponse>(`/users/${userId}`).then((r) => r.data),
    enabled: enabled && !!userId,
    staleTime: 30_000,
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

export function useUpdateMe() {
  const qc = useQueryClient()
  const { t } = useLingui()
  return useMutation({
    mutationKey: ['update-me'],
    mutationFn: (data: UpdateProfileDto) => api.patch('/users/me', data).then((r) => r.data),
    // On any outcome here and in the writes below: an error can follow a saved edit (USER_SAVED_VIEW_UNAVAILABLE).
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['user-profile', 'me'] })
      // Refresh /auth/me — avatar / displayName feed the global header dropdown.
      qc.invalidateQueries({ queryKey: ['auth', 'me'] })
    },
    onSuccess: () => toast.success(t`Збережено`),
    onError: (e: Error) =>
      toast.error(getApiErrorMessage(e, t`Не вдалося зберегти профіль. Спробуйте ще раз`)),
  })
}

export function useUpdateMeRequisites() {
  const qc = useQueryClient()
  const { t } = useLingui()
  return useMutation({
    mutationKey: ['update-me-requisites'],
    mutationFn: (data: PaymentRequisites) =>
      api.patch('/users/me/requisites', data).then((r) => r.data),
    // Not returned: the mutation would wait for the refetch.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['user-profile', 'me'] })
    },
    onSuccess: () => toast.success(t`Реквізити оновлено`),
    onError: (e: Error) =>
      toast.error(getApiErrorMessage(e, t`Не вдалося оновити реквізити. Спробуйте ще раз`)),
  })
}

export function useAdminSetNote(userId: string) {
  const qc = useQueryClient()
  const { t } = useLingui()
  return useMutation({
    mutationFn: (data: SetNoteDto) => api.patch(`/users/${userId}/note`, data).then((r) => r.data),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['user-profile', userId] })
    },
    onSuccess: () => toast.success(t`Нотатку збережено`),
    onError: (e: Error) => toast.error(getApiErrorMessage(e)),
  })
}

export function useArchiveUser(userId: string, archivedRole: UserProfileDto['role']) {
  const qc = useQueryClient()
  const { t } = useLingui()
  return useMutation({
    // 'always': offline it fails at once with the toast. The default would hold it and send it after the reconnect.
    networkMode: 'always',
    mutationFn: () => api.delete(`/users/${userId}`).then((r) => r.data),
    onSettled: () => refreshAfterUserArchive(qc),
    onSuccess: () =>
      toast.success(
        // Stryker disable next-line ObjectLiteral,StringLiteral: the select() macro must read these options at compile time, a changed one fails the transform before any test
        select(archivedRole, {
          SENIOR: 'Сеньйора й команду заархівовано',
          DROP: 'Дропа й команду заархівовано',
          other: 'Користувача заархівовано',
        }),
      ),
    onError: (err: unknown) => {
      toast.error(extractBackendMessage(err) ?? t`Не вдалося заархівувати. Спробуйте ще раз`)
    },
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
  return useMutation({
    mutationFn: () =>
      api
        .post<{ ok: true; delivered: boolean }>(`/users/${userId}/personal-email/resend-invite`)
        .then((r) => r.data),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['user-profile', userId] })
      // COPY-M-1 (copy-review PR #623 round 4): the API now reports whether
      // the mail actually left the process — `sendInvite` swallows delivery
      // failures (no API key, exhausted retries) and used to unconditionally
      // return `{ ok: true }`, so this toast claimed the mail was resent
      // even when nothing was sent.
      if (data.delivered) {
        toast.success(t`Запрошення надіслано на особистий email`)
      } else {
        toast.error(
          t`Запрошення не надіслано — поштовий сервіс не відповів. Спробуйте ще раз за кілька хвилин`,
        )
      }
    },
    onError: (e: Error) =>
      toast.error(getApiErrorMessage(e, t`Не вдалося надіслати запрошення. Спробуйте ще раз`)),
  })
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
  return useMutation({
    mutationFn: (personalEmail: string | null) =>
      api
        .patch<{ ok: true; delivered: boolean | null }>(`/users/${userId}/personal-email`, {
          personalEmail,
        })
        .then((r) => r.data),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['user-profile', userId] })
      if (data.delivered === null) {
        // COPY-M-13 (copy-review PR #623 round 5): this branch's own comment
        // already says a no-op resubmit can't reach here — the submit button
        // is disabled on `isNoop` (`ChangePersonalEmailDialog`) — so in
        // practice this IS the removal branch, and a generic "saved" toast
        // (the same word an admin-note edit gets) said nothing about the
        // access that was just revoked.
        toast.success(t`Особистий email видалено — увійти через нього більше не можна`)
      } else if (data.delivered) {
        toast.success(t`Запрошення надіслано на особистий email`)
      } else {
        toast.error(
          t`Запрошення не надіслано — поштовий сервіс не відповів. Спробуйте ще раз за кілька хвилин`,
        )
      }
    },
    onError: (e: Error) =>
      toast.error(getApiErrorMessage(e, t`Не вдалося змінити особистий email. Спробуйте ще раз`)),
  })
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

/** One answer at a time per proposal: while either is on its way, the opposite one must not follow. */
export function useIsAnsweringShare(scope: PendingShareScope, id: string): boolean {
  return useIsMutating({ mutationKey: shareAnswerKey(scope, id) }) > 0
}

/** The proposal on the screen. A profile knows the percent only, a row of the decisions also the id. */
export interface ShownShareProposal {
  percent: number
  approvalId?: string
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
export function useApproveSeniorShareChange(
  scope: PendingShareScope,
  id: string,
  shown: ShownShareProposal,
  /** True while the caller is on the screen and says an unread proposal itself, with a retry. */
  saysUnread?: RefObject<boolean | null>,
) {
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
  return useMutation({
    // Stryker disable next-line ArrowFunction: `.then((r) => r.data)`'s resolved value IS consumed now (onSuccess reads the confirmed percent for the toast — task-648-fix-round-1 COPY-M-3), so this directive only needs to cover the narrower "the callback identity itself" mutant, not "the value is never read".
    mutationKey: shareAnswerKey(scope, id),
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async () => {
      assertOnline()
      await assertShownProposal(readPendingItems, ({ mine }) => {
        const now = mine
          .filter((item) => item.kind === 'SHARE_APPROVAL')
          .find(
            (item) =>
              item.subjectType === (scope === 'user' ? 'USER' : 'PROJECT') && item.subjectId === id,
          )
        return (
          now?.pendingPercent === shown.percent &&
          (shown.approvalId === undefined || now.approvalId === shown.approvalId)
        )
      })
      const response = await api.post<UserWithPermissionsResponse | ProjectDetailDto>(
        scope === 'user'
          ? `/users/${id}/senior-share/approve`
          : `/projects/${id}/senior-share/approve`,
      )
      return response.data
    },
    onSuccess: (data) => {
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
      toast.success(
        percent === null
          ? t`Пропозицію щодо частки підтверджено`
          : scope === 'user'
            ? t`Частка за замовчуванням тепер ${percent}%`
            : projectName !== null
              ? t`Частка в проєкті «${projectName}» тепер ${percent}%`
              : t`Частка в проєкті тепер ${percent}%`,
      )
    },
    // task-648-fix-round-1 (QA-MED-5): refetch on failure too — a stale
    // banner/row from a proposal already resolved elsewhere (409/404) must
    // not stay clickable, showing a number that no longer means anything.
    onError: (e: unknown) => {
      if (!(e instanceof ShareProposalUnreadError && saysUnread?.current))
        toast.error(seniorShareErrorMessage(e, t`Не вдалося підтвердити. Спробуйте ще раз`))
      invalidate()
    },
  })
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
  return useMutation({
    // Stryker disable next-line ArrowFunction: the mutated node here is the WHOLE `mutationFn` value — `onSuccess` below takes no argument (a rejection has no confirmed percent to name), so the resolved response body is never read by anything downstream.
    mutationKey: shareAnswerKey(scope, id),
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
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
    onSuccess: (data) => {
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
      toast.success(
        scope === 'user'
          ? t`Частка за замовчуванням: пропозицію відхилено. Лишається попередня, адміністратор побачить причину.`
          : projectName !== null
            ? t`Частка в проєкті «${projectName}»: пропозицію відхилено. Лишається попередня, адміністратор побачить причину.`
            : t`Пропозицію відхилено. Лишається попередня частка, адміністратор побачить причину.`,
      )
    },
    onError: (e: unknown) => {
      toast.error(seniorShareErrorMessage(e, t`Не вдалося відхилити. Спробуйте ще раз`))
      invalidate()
    },
  })
}

/** `role`: a SENIOR and a DROP come back together with their team. */
export function useUnarchiveUser(userId: string, role: UserProfileDto['role']) {
  const qc = useQueryClient()
  // Local binding named `t`/`msg` would shadow the `@lingui/react/macro` `t`
  // and `@lingui/core/macro` `msg` imports used elsewhere in this file —
  // `toastMessage` instead.
  const { t } = useLingui()
  const mutation = useMutation({
    // 'always': offline it fails at once with the toast. The default would hold it and send it after the reconnect.
    networkMode: 'always',
    mutationFn: () => api.post(`/users/${userId}/unarchive`).then((r) => r.data),
    onSettled: () => refreshAfterUserArchive(qc),
    onSuccess: () => {
      const toastMessage =
        role === 'SENIOR'
          ? t`Сеньйора та команду відновлено`
          : role === 'DROP'
            ? t`Дропа та команду відновлено`
            : t`Користувача відновлено`
      toast.success(toastMessage)
    },
    onError: (e: Error) =>
      toast.error(getApiErrorMessage(e, t`Не вдалося відновити користувача. Спробуйте ще раз`)),
  })
  return useOneAtATime(mutation)
}
