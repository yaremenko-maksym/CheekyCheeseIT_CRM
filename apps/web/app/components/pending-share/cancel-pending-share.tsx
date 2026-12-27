import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { toast } from 'sonner'
import type { PendingSeniorShare, ProjectDetailDto, UserWithPermissionsResponse } from '@crm/shared'
import { api } from '@/lib/axios'
import { assertOnline, OfflineWriteError } from '@/lib/write-errors'
import { seniorShareErrorMessage } from '@/hooks/use-user-profile'
import { PENDING_QUERY_KEY } from '@/hooks/use-pending-items'
import { useAuth } from '@/context/auth'
import { useOnline } from '@/hooks/use-online'
import { PendingButton } from '@/routes/_authenticated/projects/components/PendingButton'
import { ProjectConfirm } from '@/routes/_authenticated/projects/components/ProjectConfirm'
import { sendWrite, writeKey } from '@/routes/_authenticated/projects/project-writes'
import { readProject } from '@/routes/_authenticated/projects/use-project-writer'

/**
 * task-648-fix-round-2 (SR-H-2 / SPEC-H-2 / CR-H-3 / UX-H-3(r2) / QA-HIGH-2).
 *
 * The client half of `POST …/senior-share/cancel`. Round 1 shipped the
 * endpoint and no way to reach it: five review axes independently found that
 * `cancelSeniorShareChange` had zero call sites in `apps/web`, and that the
 * only documented way to withdraw a proposal — "return the slider to the
 * active value" — was unreachable through the project form (which only sends
 * the field when it DIFFERS from the active value) and destructive on the
 * user form (which sent it unconditionally, so editing a phone killed a live
 * proposal). Round 2 removed that implicit path entirely; this is the
 * explicit one that replaces it.
 *
 * ONE module for both halves on purpose. The two surfaces differ only in the
 * URL and in which query keys go stale; everything the reviewer cared about —
 * the confirmation step, the 404/409 mapping, the toast wording, the 44px
 * touch target — is the kind of thing that drifts the moment it is written
 * twice.
 */

export type PendingShareScope = 'user' | 'project'

/** The proposed percent as the screens show it: a proposal to drop the own share carries none. */
const shownPercent = (
  pending: Pick<PendingSeniorShare, 'percent' | 'effectivePercentAfterApproval'>,
) => pending.percent ?? pending.effectivePercentAfterApproval

/** Another write of the project has to be checked first, or nobody knows what became of this one. */
class WithdrawalNotSettledError extends Error {
  constructor(readonly kind: 'blocked' | 'unknown') {
    super(kind)
  }
}
const NOT_SETTLED: Record<WithdrawalNotSettledError['kind'], MessageDescriptor> = {
  blocked: msg`Попередня зміна цього проєкту ще без відповіді. Перевірте її на сторінці проєкту.`,
  unknown: msg`Відповіді не було. Невідомо, чи пропозицію скасовано. Перевірте це на сторінці проєкту.`,
}

// task-i18n-stage3c-pr3: module-level `msg` descriptors resolved through the
// shared `@lingui/core` `i18n` singleton (not a hook) inside `useMutation`
// callbacks — same non-component pattern as `project-approval-caption.ts`.
const CANCELLED_KEEPS_PREVIOUS: MessageDescriptor = msg`Пропозицію скасовано. Діє попередній відсоток.`
const CANCELLED_KEEPS_PERCENT: MessageDescriptor = msg`Пропозицію скасовано. Діє {percent}%.`
const CANCEL_FAILED: MessageDescriptor = msg`Не вдалося скасувати пропозицію. Спробуйте ще раз трохи пізніше.`

/**
 * `UserWithPermissionsResponse` (users half) and `ProjectDetailDto` (project
 * half) both carry the post-cancel effective percent, under different names.
 * Narrowed here rather than in each caller so the toast can name the real
 * number the server settled on — the lesson COPY-M-3 recorded in round 1
 * ("name the value the server confirmed, not the one the operator clicked").
 */
function effectivePercentOf(scope: PendingShareScope, data: unknown): number | null {
  if (scope === 'user') {
    const percent = (data as UserWithPermissionsResponse | undefined)?.user?.seniorSharePercent
    return typeof percent === 'number' ? percent : null
  }
  const percent = (data as ProjectDetailDto | undefined)?.effectiveSeniorSharePercent
  return typeof percent === 'number' ? percent : null
}

export function useCancelPendingShare(
  scope: PendingShareScope,
  id: string,
  pendingPercent: number,
) {
  const qc = useQueryClient()
  const { user } = useAuth()

  const invalidate = () => {
    if (scope === 'user') {
      void qc.invalidateQueries({ queryKey: ['user-profile', id] })
      void qc.invalidateQueries({ queryKey: ['user-profile', 'me'] })
      void qc.invalidateQueries({ queryKey: ['users-admin'] })
      void qc.invalidateQueries({ queryKey: ['users'] })
    } else {
      void qc.invalidateQueries({ queryKey: ['projects', id] })
      void qc.invalidateQueries({ queryKey: ['projects'] })
    }
    // Scope-independent, like `useApproveSeniorShareChange`'s own matching
    // line: a cancelled proposal is gone from `GET /pending` for everyone,
    // and the /pending screen is where an ADMIN cancels it from
    // (task-pending-screen AC4 — "строка ушла из proposedByMe"). Without
    // this, the row stayed on screen until the next natural refetch —
    // measured live, that is how the E2E for that AC failed.
    void qc.invalidateQueries({ queryKey: PENDING_QUERY_KEY })
  }

  /** A withdrawal is one more write of its project: one at a time, and an unanswered one is checked first. */
  const withdrawFromProject = async () => {
    const result = await sendWrite(
      writeKey(user?.id, id),
      () => api.post<unknown>(`/projects/${id}/senior-share/cancel`),
      // Closed is what was asked for, but the senior may have closed it by an approval.
      () =>
        readProject(id).then(({ pendingSeniorShare: open }) =>
          open && shownPercent(open) === pendingPercent ? false : 'gone',
        ),
    )
    if (result.kind === 'saved') return result.data.data
    if (result.kind === 'refused') throw result.error
    if (result.kind === 'offline') throw new OfflineWriteError()
    throw new WithdrawalNotSettledError(result.kind)
  }

  return useMutation({
    // Never sent by itself once the connection is back: by then another proposal may be open.
    // Stryker disable next-line StringLiteral: react-query holds a write back only in the mode 'online'; an empty one sends as 'always' does
    networkMode: 'always',
    mutationFn: async () => {
      if (scope === 'project') return withdrawFromProject()
      assertOnline()
      return (await api.post<unknown>(`/users/${id}/senior-share/cancel`)).data
    },
    onSuccess: (data) => {
      const percent = effectivePercentOf(scope, data)
      toast.success(
        percent === null
          ? i18n._(CANCELLED_KEEPS_PREVIOUS)
          : i18n._(CANCELLED_KEEPS_PERCENT.id, { percent }),
      )
      invalidate()
    },
    onError: (err: unknown) => {
      // Same 404/409 mapping the approve/reject pair uses, and the same
      // refetch-on-failure (QA-MED-5, round 1): a proposal someone else
      // already resolved must not leave a live-looking button on screen.
      if (err instanceof WithdrawalNotSettledError) toast.error(i18n._(NOT_SETTLED[err.kind]))
      else toast.error(seniorShareErrorMessage(err, i18n._(CANCEL_FAILED)))
      invalidate()
    },
  })
}

/**
 * task-648-fix-round-3 (COPY-H-7 / COPY-M-14 / COPY-L-12).
 *
 * Round 2 shipped this as an icon-only `X` button next to the badge. Three
 * things were wrong with that at once, and one fix answers all three:
 *
 *  - it had no VISIBLE name, only `aria-label`/`title` — so on touch, where
 *    neither surfaces, the only irreversible control on the screen was an
 *    unlabelled cross (COPY-M-14);
 *  - `h-11 w-11` on 320 is 44px of horizontal space the project row does not
 *    have — with the badge beside it the row overflowed by ~59px (COPY-H-7);
 *  - one click withdrew a live proposal with no way back (COPY-M-14).
 *
 * So: a full-width text button BELOW the badge (vertical space is the one
 * axis 320px is not short of), and a confirmation step modelled on the
 * reject dialog the same feature already uses.
 *
 * `h-11` (44px) until `sm:` is the touch floor UX-H-1 set in round 1;
 * `w-full sm:w-auto` is what keeps it inside the viewport instead of beside
 * the badge.
 */
export function CancelPendingShareButton({
  scope,
  id,
  subject,
  currentPercent,
  pendingPercent,
  onActed,
}: {
  scope: PendingShareScope
  id: string
  /** Whose share it is, or of which project: the question names it. */
  subject: string | undefined
  /** The share in force, named beside the proposed one in the question. `null`: not known. */
  currentPercent?: number | null
  /**
   * The proposed percent, named in the confirmation question. Always the
   * already-resolved number (`percent === null ? effectivePercentAfterApproval
   * : percent`) — this component never re-derives it, the lesson COPY-H-2 of
   * round 1 left behind.
   */
  pendingPercent: number
  /**
   * task-667-mutation-web (real defect, not just a mutation-gate assertion
   * gap): the /pending screen's OWN doc comment promises every action here
   * an INSTANT local-dismiss on success — "makes AC4's «строка исчезла»
   * instant instead of waiting on the invalidated query's round trip" — and
   * the task spec's AC4 names this exact control: "ADMIN «Отозвать» долю →
   * строка ушла из proposedByMe". `ProjectApprovalActions` and
   * `SeniorShareApprovalActions` both already take this same optional
   * callback for the same reason; this component alone was missing it, so
   * a cancel only ever cleared the row after the invalidated `/pending`
   * query's refetch actually landed, same as before task-pending-screen —
   * silent everywhere `usePendingItems` isn't refetching synchronously
   * (every unit test that mocks it, and any slow network in production).
   */
  onActed?: () => void
}) {
  return (
    <CancelPendingShare
      scope={scope}
      id={id}
      testScope={scope}
      subject={subject}
      currentPercent={currentPercent}
      pendingPercent={pendingPercent}
      onActed={onActed}
    />
  )
}

/**
 * COPY-M-14: one question in one wording for both buttons. It names the share in force and the one
 * that goes, because the reader asks «does this change what is paid today?».
 */
function CancelPendingShareConfirm({
  open,
  scope,
  subject,
  currentPercent,
  pendingPercent,
  onBack,
  onConfirm,
}: {
  open: boolean
  /** Also a test id: an indicator button and its `…-in-dialog` twin can stand on one page. */
  scope: PendingShareScope | `${PendingShareScope}-in-dialog`
  subject: string | undefined
  currentPercent: number | null | undefined
  pendingPercent: number
  onBack: () => void
  onConfirm: () => void
}) {
  const { t } = useLingui()
  return (
    <ProjectConfirm
      open={open}
      title={t`Скасувати пропозицію ${pendingPercent}%?`}
      description={t`Діюча частка не зміниться.`}
      // «Залишити», not «Скасувати»: here that word would name both answers.
      back={t`Залишити`}
      act={t`Скасувати пропозицію`}
      quiet
      testId={`cancel-pending-share-confirm-${scope}`}
      actTestId={`cancel-pending-share-confirm-button-${scope}`}
      onBack={onBack}
      onAct={onConfirm}
    >
      {currentPercent === undefined ? null : (
        <table
          className="w-full text-left text-[15px] leading-5 tabular-nums"
          data-testid={`cancel-pending-share-numbers-${scope}`}
        >
          <thead>
            <tr className="text-[13px] text-muted-foreground">
              <td className="py-1" />
              <th scope="col" className="py-1 pl-3 text-right font-normal">{t`Діюча`}</th>
              <th scope="col" className="py-1 pl-3 text-right font-normal">{t`Пропозиція`}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" className="py-1 font-normal wrap-anywhere">
                {subject === undefined ? t`Частка сеньйора` : t`Частка сеньйора, ${subject}`}
              </th>
              <td className="py-1 pl-3 text-right align-top">
                {currentPercent === null ? t`Невідомо` : `${currentPercent}%`}
              </td>
              <td className="py-1 pl-3 text-right align-top font-semibold">{pendingPercent}%</td>
            </tr>
          </tbody>
        </table>
      )}
    </ProjectConfirm>
  )
}

/** The button and its question, the same beside the indicator and inside the edit forms. */
function CancelPendingShare({
  scope,
  id,
  testScope,
  subject,
  currentPercent,
  pendingPercent,
  onActed,
}: {
  scope: PendingShareScope
  id: string
  testScope: PendingShareScope | `${PendingShareScope}-in-dialog`
  subject: string | undefined
  currentPercent: number | null | undefined
  pendingPercent: number
  onActed?: (() => void) | undefined
}) {
  const { t } = useLingui()
  const online = useOnline()
  const [asking, setAsking] = useState(false)
  const cancel = useCancelPendingShare(scope, id, pendingPercent)
  return (
    <>
      <PendingButton
        variant="outline"
        className="w-full sm:w-auto lg:pointer-fine:h-8"
        pending={cancel.isPending}
        blocked={!online}
        onClick={() => setAsking(true)}
        data-testid={`cancel-pending-share-${testScope}`}
      >
        {t`Скасувати пропозицію`}
      </PendingButton>
      <CancelPendingShareConfirm
        open={asking}
        scope={testScope}
        subject={subject}
        currentPercent={currentPercent}
        pendingPercent={pendingPercent}
        onBack={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false)
          cancel.mutate(undefined, { onSuccess: () => onActed?.() })
        }}
      />
    </>
  )
}

/**
 * task-648-fix-round-3 (COPY-H-8). Who is READING this indicator — the person
 * the proposal waits on, or anyone else who may see it.
 *
 * The gate used to be the ROUTE (`mode === 'self'` on the profile half), so a
 * senior who reached their own profile through `/profile/$userId` — an admin
 * sends them the link, or they arrive from a team list — was told about
 * themselves in the third person and given no buttons, while the project half
 * asked the right question (`approverId === me.id`) two files away. One
 * helper, both surfaces, so the two cannot drift again.
 *
 * `null` means "nothing pending" — distinct from `'observer'`, which means
 * "something is pending and you are not the one who must answer".
 */
export type PendingShareAudience = 'approver' | 'observer'

export function pendingShareAudience(
  viewerId: string | null | undefined,
  pending: Pick<PendingSeniorShare, 'approverId'> | null | undefined,
): PendingShareAudience | null {
  if (!pending) return null
  // No `viewerId != null` guard: `approverId` is a non-nullable uuid on the
  // schema, so a null/undefined viewer already compares false. The guard was
  // a branch no legal input could distinguish — the mutation gate is what
  // said so, by flipping it and having every test still pass.
  return viewerId === pending.approverId ? 'approver' : 'observer'
}

/**
 * UX-H-3(r2), the finding's "более важное место": the edit dialogs. An ADMIN
 * who opens the form to "fix" the percent was shown a slider holding the
 * ACTIVE value and nothing at all about the proposal already awaiting an
 * answer — so the natural gesture (type a new number, save) silently
 * superseded a live proposal the operator never knew existed.
 *
 * Rendered into the hint slot both forms already have, so it appears exactly
 * where the reader is looking when they touch the field.
 */
export function PendingShareEditNotice({
  scope,
  id,
  currentPercent,
  pendingPercent,
  approverName,
  testId,
}: {
  scope: PendingShareScope
  id: string
  /** The share in force, named beside the proposed one in the question. `null`: not known. */
  currentPercent?: number | null
  /** The proposed percent. Already resolved by the server for the project
   * half's "clear the override" case (`effectivePercentAfterApproval`), so
   * this component never guesses a number. */
  pendingPercent: number
  approverName: string
  testId?: string
}) {
  return (
    <div
      className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2"
      data-testid={testId ?? `pending-share-edit-notice-${scope}`}
    >
      {/* task-648-fix-round-4 (COPY-M-17). Round 3 moved «ждёт подтверждения»
          onto the NAME, which fixed the colon defect but opened a grammatical
          one: that slot is genitive, and the name arrives from the database in
          the nominative. On Latin script it passes unnoticed — «ждёт
          подтверждения Oleksiy Kovalenko» — and on Cyrillic it does not:
          «ждёт подтверждения Олексій Коваленко» is wrong out loud. CRM names
          are typed by a human, so that breaks when, not if.
          The indicator on the same screen already carries a frame that needs
          no case at all — «Подтверждает <имя>» — so this reuses it instead of
          inventing a second way to name one person. One fact, one frame. */}
      <p className="text-xs">
        <Trans>
          Запропоновано <span className="font-medium tabular-nums">{pendingPercent}%</span>.
          Підтверджує {approverName}. Нове значення замінить пропозицію.
        </Trans>
      </p>
      <CancelPendingShare
        scope={scope}
        id={id}
        testScope={`${scope}-in-dialog`}
        subject={approverName}
        currentPercent={currentPercent}
        pendingPercent={pendingPercent}
      />
    </div>
  )
}
