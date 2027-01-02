import { i18n, type MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { ProjectDto } from '@crm/shared'
import { api } from '@/lib/axios'
import {
  getApiErrorCode,
  getAxiosStatus,
  getUserFacingErrorMessage,
  hasNoAnswer,
} from '@/lib/axios-utils'
import { PENDING_QUERY_KEY } from '@/hooks/use-pending-items'

/**
 * task-project-status-filter-ui. Cache key for the "default" (non-archived)
 * project list — backs the /projects page's Активные/Ждут решения/
 * Отклонённые tabs (bucketed client-side by `project.status`, see
 * routes/_authenticated/projects/index.tsx).
 *
 * `'active'` (not `'false'`) matches the label the /projects page has used
 * for this exact query since before this task — kept identical on purpose,
 * not reinvented.
 */
export const PROJECTS_DEFAULT_QUERY_KEY = ['projects', { archived: 'active' }] as const

/**
 * task-project-status-filter-ui. `POST /projects/:id/approve` and `/reject`
 * (PR #630) already exist with no `@Roles` restriction — the server itself
 * verifies the caller is an invited approver (senior/drop), 404 otherwise.
 * These hooks are the ONE place either mutation is called from, reused by
 * both surfaces the task requires (design spec §Что сделать item 3):
 *   - the small inline actions on the project's own ProjectRow card
 *     (`ProjectApprovalActions`, reachable by ADMIN/SENIOR who can open
 *     /projects at all)
 *   - `PendingProjectApprovalsPanel` on DropDashboard/SeniorDashboard — the
 *     DROP-reachable "запись согласования" surface (DROP has no route
 *     access to /projects at all, see useRoleGuard on that route)
 *   - the `/pending` screen's own PROJECT_APPROVAL rows (task-pending-screen)
 *
 * task-pending-screen: was invalidating `PENDING_APPROVALS_QUERY_KEY`
 * (`['approvals', 'pending']`) — that key, and the `usePendingProjectApprovals`
 * hook that owned it, are gone (SR-L-6: `PendingProjectApprovalsPanel` now
 * reads `GET /pending` via `usePendingItems()`, same as the `/pending`
 * screen). Invalidating `PENDING_QUERY_KEY` here is what keeps BOTH of those
 * surfaces in sync with a project approve/reject — same reasoning as before,
 * pointed at the query key that is actually live now.
 */
/** Offline before sending: nothing left the browser, so nothing needs checking. */
export class OfflineDecisionError extends Error {}

/**
 * Both decisions run with `networkMode: 'always'` and this check. TanStack's default pauses a mutation
 * while offline and sends it by itself on reconnect, when the viewer may no longer mean it.
 */
function assertOnline(): void {
  if (!navigator.onLine) throw new OfflineDecisionError()
}

/**
 * COPY-H-1 (PR #646 fix-round 2). The backend's own 404 message
 * ("Согласование не найдено или уже погашено" — `ApprovalsService.
 * loadLiveRowForUpdate`) reaches the user verbatim via
 * `getUserFacingErrorMessage`'s priority-1 backend-message passthrough —
 * three defects at once: "Согласование" is a name for the same concept the
 * rest of this UI calls "подтверждение" (tab, badge, button all agree; the
 * backend disagrees); "погашено" is the Расчёт/settle term this project's
 * glossary (`CONTEXT.md`) lists under `_Избегать_` for anything that is not
 * an actual payout — this is neither; and it names no next step. Mapped to
 * an own, actionable string here instead — the backend message stays
 * accurate for logs/support, this is what the USER sees.
 *
 * task-i18n-stage3c-pr3: resolved through the shared `@lingui/core` `i18n`
 * singleton (not a hook) — same non-component pattern as
 * `project-approval-caption.ts` — since this function is called from
 * mutation `onError` callbacks, not from render.
 */
const UNANSWERED: MessageDescriptor = msg`Відповіді від сервера немає. Перевіряємо, чи збережено ваше рішення.`

const NOTHING_SENT: MessageDescriptor = msg`Немає з’єднання. Нічого не надіслано.`

const CONFIRMATION_UNAVAILABLE: MessageDescriptor = msg`Підтвердження недоступне: воно застаріло або адресоване не вам. Оновіть сторінку.`

export function projectDecisionErrorMessage(err: unknown): string {
  if (err instanceof OfflineDecisionError) return i18n._(NOTHING_SENT)
  if (getAxiosStatus(err) === 404) {
    return i18n._(CONFIRMATION_UNAVAILABLE)
  }
  return getUserFacingErrorMessage(err)
}

/** An «already decided» 409 is no error: the row it came from only leaves. */
function sayDecisionError(err: unknown): void {
  if (isAlreadyRespondedError(err)) return
  // Neither saved nor refused as far as we know: the list fetched again shows which.
  if (isUnansweredError(err)) toast.warning(i18n._(UNANSWERED))
  else toast.error(projectDecisionErrorMessage(err))
}

/** What an answer says. In the options of the hooks, so it is said also when the row has left. */
export const approveAnswer = (companyName: string) => ({
  onSuccess: (project: Pick<ProjectDto, 'status' | 'dropApprovalPending'>) => {
    toast.success(
      i18n._(
        project.status === 'ACTIVE'
          ? msg`Проєкт «${companyName}» підтверджено`
          : // COPY-M-8: names the side that is still to answer, in the words of the caption.
            project.dropApprovalPending
            ? msg`Ви підтвердили. Чекаємо дропа`
            : msg`Ви підтвердили. Чекаємо сеньйора`,
      ),
    )
  },
  onError: sayDecisionError,
})
export const rejectAnswer = {
  onSuccess: () => {
    toast.success(i18n._(msg`Проєкт відхилено, адміністратор побачить причину`))
  },
  onError: sayDecisionError,
}

export function useApproveProjectDraft(companyName: string) {
  const qc = useQueryClient()
  return useMutation({
    ...approveAnswer(companyName),
    // Stryker disable next-line StringLiteral: react-query holds a write back only in the mode 'online'; an empty one sends as 'always' does
    networkMode: 'always',
    mutationFn: async (projectId: string) => {
      assertOnline()
      return (await api.post<ProjectDto>(`/projects/${projectId}/approve`)).data
    },
    // Invalidate on success AND on an "already responded" 409 (see
    // isAlreadyRespondedError below) — it means the shared project list is
    // now stale, so the card AND the dashboard widget/`/pending` screen
    // self-correct on the very next render instead of continuing to show a
    // resolved item as still awaiting a decision.
    onSettled: (_data, error) => {
      if (!error || isAlreadyRespondedError(error) || isUnansweredError(error)) {
        void qc.invalidateQueries({ queryKey: ['projects'] })
        void qc.invalidateQueries({ queryKey: PENDING_QUERY_KEY })
      }
    },
  })
}

export function useRejectProjectDraft() {
  const qc = useQueryClient()
  return useMutation({
    ...rejectAnswer,
    // Stryker disable next-line StringLiteral: react-query holds a write back only in the mode 'online'; an empty one sends as 'always' does
    networkMode: 'always',
    mutationFn: async ({ projectId, reason }: { projectId: string; reason: string }) => {
      assertOnline()
      return (await api.post<ProjectDto>(`/projects/${projectId}/reject`, { reason })).data
    },
    onSettled: (_data, error) => {
      if (!error || isAlreadyRespondedError(error) || isUnansweredError(error)) {
        void qc.invalidateQueries({ queryKey: ['projects'] })
        void qc.invalidateQueries({ queryKey: PENDING_QUERY_KEY })
      }
    },
  })
}

/**
 * SR-M-4 (PR #646 fix-round 1): never a 404 — this used to also
 * treat 404 as harmless, which was wrong. `ApprovalsService.
 * loadLiveRowForUpdate` scopes its query to `approverUserId = <caller>`, so
 * a 404 ("Согласование не найдено или уже погашено") fires for TWO
 * genuinely different callers: (a) the viewer's own row was superseded by a
 * re-proposal — a real "this went stale, refresh" case — but ALSO (b) the
 * caller was NEVER an invited approver at all (no row for them ever
 * existed) — a real authorization failure, e.g. a stale UI state or a
 * direct API call from someone who should not have this button at all. The
 * backend cannot tell these apart from the response alone (same message,
 * same status), and silently swallowing BOTH meant an unauthorized click
 * produced no visible signal whatsoever — the element just vanished with no
 * toast, until the next reload. Treating 404 as a real, surfaced error
 * (toast) trades a rare false-positive toast on the legitimate staleness
 * case for never again hiding the illegitimate one — the safer default per
 * security review.
 *
 * A 409 with the code `APPROVAL_ALREADY_DECIDED` stays harmless: it can ONLY
 * mean the viewer's own row is no longer PENDING (they responded), never
 * "never had a row" — most commonly because the project has TWO invited
 * approvers (senior + drop) and the viewer already acted while the project
 * itself stayed DRAFT waiting on the other one (partial agreement, business
 * spec §4.1), so a since-stale list still showed it as "needs your decision".
 * Any other 409 is a real refusal and shows its own message.
 */
export function isAlreadyRespondedError(err: unknown): boolean {
  return getApiErrorCode(err) === 'APPROVAL_ALREADY_DECIDED'
}

/** No answer, or a server that failed after it may have written: the decision may or may not be saved. */
export function isUnansweredError(err: unknown): boolean {
  return !(err instanceof OfflineDecisionError) && hasNoAnswer(err)
}
