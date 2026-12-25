import { useState } from 'react'
import { useAuth } from '@/context/auth'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { formatDate } from '@crm/shared'
import {
  Bitcoin,
  Building2,
  Hash,
  IdCard,
  Landmark,
  Pencil,
  Plus,
  ShieldCheck,
  StickyNote,
  User as UserIcon,
  Wallet,
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  CancelPendingShareButton,
  pendingShareAudience,
} from '@/components/pending-share/cancel-pending-share'
import { Label } from '@/components/ui/label'
import { ShareProposalUnreadError } from '@/components/pending-share/share-proposal'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/crm-dialog'
import { Textarea } from '@/components/ui/textarea'
import { useApproveSeniorShareChange, useRejectSeniorShareChange } from '@/hooks/use-user-profile'
import type { UserProfileDto, ViewPermissions } from '@crm/shared'
import { ProfileEditFields } from '../self-edit/ProfileEditFields'
import { RoleChips } from '@/components/users/RoleChips'
import { AdminNoteDialog } from '../admin-actions/AdminNoteDialog'
import { ProfileCredentialsSection } from '../ProfileCredentialsSection'
import { LanguageSection } from '../LanguageSection'
import { SeniorAvailabilitySection } from '@/components/senior-availability/SeniorAvailabilitySection'
import { useLocale } from '@/lib/i18n'

export interface OverviewTabProps {
  user: UserProfileDto
  data: Record<string, unknown>
  permissions: ViewPermissions
  mode: 'self' | 'view'
  onGoToTab?: (tab: string) => void
}

/**
 * task-i18n-stage2 (Task 7). `LanguageSection` itself stays presentational
 * (takes `current` as a prop — see its own tests), but reading the active
 * locale needs `useLocale()`, which goes through `useLingui()` and THROWS
 * without an `I18nProvider` ancestor (real in prod — `__root.tsx`, Task 6 —
 * but absent in most `OverviewTab` unit tests, which render `mode='view'`
 * and never touch this at all). A separate component, mounted only when
 * `mode === 'self'` (see below), keeps that requirement scoped to the
 * self-only feature instead of the whole tab: React's Rules of Hooks are
 * per component INSTANCE, so `useLocale()` here never runs unless this
 * component is actually in the tree — unlike calling it unconditionally in
 * `OverviewTab` itself, which would force every `mode='view'` test to carry
 * an `I18nProvider` it has no other reason to need.
 */
function SelfLanguageSection() {
  const locale = useLocale()
  return <LanguageSection current={locale} />
}

// ── DROP-specific overview components ─────────────────────────────────────────

/** Shown on overview when DROP has no payment method set. */
function RequisitesMissingBanner({ onGoToRequisites }: { onGoToRequisites: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-4 sm:flex-row sm:items-center sm:justify-between"
      data-testid="drop-requisites-missing-banner"
    >
      <div className="flex items-start gap-3">
        <Wallet className="h-5 w-5 shrink-0 mt-0.5 text-destructive" aria-hidden="true" />
        <div className="space-y-0.5">
          <p className="text-sm font-medium">
            <Trans>Реквізити не заповнено</Trans>
          </p>
          <p className="text-xs text-muted-foreground">
            <Trans>
              Без реквізитів ми не зможемо вам заплатити — вкажіть гаманець USDT або банківський
              рахунок
            </Trans>
          </p>
        </div>
      </div>
      <Button
        size="sm"
        onClick={onGoToRequisites}
        data-testid="drop-requisites-missing-cta"
        className="shrink-0"
      >
        <Trans>Заповнити реквізити</Trans>
      </Button>
    </div>
  )
}

/**
 * task-pending-share (position 5, design spec §4.3/§8.3). Self-view ONLY —
 * a SENIOR looking at their OWN profile sees this when their BASE share
 * percent has a pending proposal awaiting their confirmation. Mirrors
 * `PendingShareApprovalBanner` in the project detail page (same texts,
 * same two-action shape) — deliberately not a shared component: the two
 * post to different endpoints (`/users/:id/senior-share/*` vs
 * `/projects/:id/senior-share/*`) and a shared abstraction over "which id,
 * which URL" would buy less than it costs here.
 */
function PendingBaseShareBanner({
  userId,
  currentPercent,
  pending,
}: {
  userId: string
  /** task-648-fix-round-1 (COPY-M-6): the ACTIVE value, shown alongside the
   * proposed one so the reader can compare — the resolver still returns
   * this (AC2), unchanged, for as long as this banner is visible. */
  currentPercent: number
  pending: NonNullable<UserProfileDto['pendingSeniorShare']>
}) {
  const { t } = useLingui()
  const [rejectOpen, setRejectOpen] = useState(false)
  const [reason, setReason] = useState('')
  const approveMutation = useApproveSeniorShareChange('user', userId, {
    percent: pending.effectivePercentAfterApproval,
  })
  const rejectMutation = useRejectSeniorShareChange('user', userId)

  const handleReject = () => {
    rejectMutation.mutate(reason, {
      onSuccess: () => {
        setRejectOpen(false)
        setReason('')
      },
    })
  }

  return (
    <div
      className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 space-y-3"
      data-testid="pending-base-share-approval-banner"
    >
      {/* task-648-fix-round-1 (COPY-M-5/COPY-M-6): "доля по умолчанию" — same
          term CONTEXT.md's "Доля синьора" entry uses, no "базов*" (that word
          appears nowhere else in apps/web). Shows BOTH numbers — the reader
          decides by comparing "сейчас" against "предлагают", and until now
          only one of the two was on screen. */}
      <p className="text-sm">
        <Trans>
          Вашу частку за замовчуванням пропонують змінити: зараз{' '}
          <span className="font-medium tabular-nums">{currentPercent}%</span>, пропонують{' '}
          <span className="font-medium tabular-nums">{pending.percent}%</span>. Поки ви не
          підтвердите, діє {currentPercent}%
        </Trans>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          className="h-11 sm:h-8"
          onClick={() =>
            approveMutation.mutate(undefined, {
              onError: (error) => {
                if (error instanceof ShareProposalUnreadError) toast.error(error.message)
              },
            })
          }
          disabled={approveMutation.isPending}
          data-testid="pending-base-share-approve-button"
        >
          {/* task-648-fix-round-1 (COPY-M-9): in-flight state names itself,
              same convention as the other 8 process-labels in the repo
              («Сохранение…», «Публикация…», …). */}
          {approveMutation.isPending ? <Trans>Підтвердження…</Trans> : <Trans>Підтвердити</Trans>}
        </Button>
        <Button
          size="sm"
          className="h-11 sm:h-8"
          variant="outline"
          onClick={() => setRejectOpen(true)}
          disabled={approveMutation.isPending}
          data-testid="pending-base-share-reject-button"
        >
          <Trans>Відхилити</Trans>
        </Button>
      </div>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <CrmDialogContent>
          <CrmDialogHeader>
            {/* task-648-fix-round-4 (COPY-M-18): the percent is not what is
                being rejected — it stays exactly where it was, which is what
                this dialog's own toast says one line later. What is rejected
                is the proposal to change it. */}
            <DialogTitle>
              <Trans>Відхилити пропозицію</Trans>
            </DialogTitle>
            {/* CR-M-3 (#667 code review round 2): «Админ», the word the
                toast this very dialog fires already uses, and the word its
                twin on /pending (`SeniorShareApprovalActions`) says —
                verbatim the same sentence. Both dialogs reject the same
                proposal through the same hook; one action must not name the
                same role two ways in two consecutive replies. The
                obligation of the reason is already carried by the «Причина
                відмови *» label and the disabled confirm button. */}
            <DialogDescription>
              <Trans>Адміністратор побачить причину і зможе запропонувати іншу частку</Trans>
            </DialogDescription>
          </CrmDialogHeader>
          <CrmDialogBody>
            {/* task-648-fix-round-1 (COPY-M-8): a placeholder disappears on
                the first keystroke and never reads as a field name —
                mirrors ProjectApprovalActions.tsx's (#646) identical fix. */}
            <Label htmlFor="pending-base-share-reject-reason" className="text-xs">
              <Trans>Причина відмови *</Trans>
            </Label>
            <Textarea
              id="pending-base-share-reject-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t`Наприклад: домовилися про 30%`}
              maxLength={500}
              rows={3}
              data-testid="pending-base-share-reject-reason"
            />
            <p className="text-xs text-muted-foreground text-right tabular-nums">
              {reason.length}/500
            </p>
          </CrmDialogBody>
          <CrmDialogFooter>
            <Button variant="outline" className="h-11 sm:h-9" onClick={() => setRejectOpen(false)}>
              <Trans>Скасувати</Trans>
            </Button>
            <Button
              variant="destructive"
              className="h-11 sm:h-9"
              onClick={handleReject}
              disabled={!reason.trim() || rejectMutation.isPending}
              data-testid="pending-base-share-reject-confirm"
            >
              {/* task-648-fix-round-1 (COPY-M-9): same in-flight convention
                  as the approve button above. */}
              {rejectMutation.isPending ? <Trans>Відхиляємо…</Trans> : <Trans>Відхилити</Trans>}
            </Button>
          </CrmDialogFooter>
        </CrmDialogContent>
      </Dialog>
    </div>
  )
}

/** Readonly preview of current requisites on overview, with «Изменить» nav button. */
function DropRequisitesSnippet({
  user,
  onGoToRequisites,
}: {
  user: UserProfileDto
  onGoToRequisites: () => void
}) {
  const { t } = useLingui()
  const isUsdt = user.paymentMethod === 'USDT_ERC20'
  const isBank = user.paymentMethod === 'BANK_UAH_FOP'

  const methodLabel = isUsdt ? 'USDT (ERC-20)' : isBank ? t`ФОП (UAH)` : null
  if (!methodLabel) return null

  const walletValue = isUsdt ? user.walletUsdtErc20 : user.bankUahIban

  return (
    <Card data-testid="drop-requisites-snippet">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3 pt-4 px-5">
        <div className="flex items-center gap-2">
          {isUsdt ? (
            <Bitcoin className="h-4 w-4 text-primary" aria-hidden="true" />
          ) : (
            <Landmark className="h-4 w-4 text-primary" aria-hidden="true" />
          )}
          <span className="text-sm font-semibold">
            <Trans>Реквізити для виплат</Trans>
          </span>
          <Badge variant="outline" className="text-xs">
            {methodLabel}
          </Badge>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={onGoToRequisites}
          data-testid="drop-requisites-snippet-edit-btn"
          className="h-8 gap-1.5"
        >
          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
          <Trans>Змінити</Trans>
        </Button>
      </CardHeader>
      <CardContent className="px-5 pb-4 space-y-2">
        {isUsdt && (
          <div className="flex items-center gap-3 rounded-md border bg-muted/30 px-3.5 py-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground">
              <Wallet className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                <Trans>Гаманець USDT</Trans>
              </p>
              <p className="truncate text-sm font-mono">
                {walletValue ?? (
                  <span className="italic text-muted-foreground">
                    <Trans>не вказано</Trans>
                  </span>
                )}
              </p>
            </div>
          </div>
        )}
        {isBank && (
          <>
            <div className="flex items-center gap-3 rounded-md border bg-muted/30 px-3.5 py-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground">
                <UserIcon className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">
                  <Trans>Отримувач</Trans>
                </p>
                <p className="truncate text-sm">
                  {user.bankUahRecipient ?? (
                    <span className="italic text-muted-foreground">
                      <Trans>не вказано</Trans>
                    </span>
                  )}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-md border bg-muted/30 px-3.5 py-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground">
                <Hash className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">IBAN</p>
                <p className="truncate text-sm font-mono">
                  {user.bankUahIban ?? (
                    <span className="italic text-muted-foreground">
                      <Trans>не вказано</Trans>
                    </span>
                  )}
                </p>
              </div>
            </div>
            {user.bankUahRnokpp && (
              <div className="flex items-center gap-3 rounded-md border bg-muted/30 px-3.5 py-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground">
                  <IdCard className="h-4 w-4" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-muted-foreground">
                    <Trans>РНОКПП</Trans>
                  </p>
                  <p className="truncate text-sm font-mono">{user.bankUahRnokpp}</p>
                </div>
              </div>
            )}
            {user.bankUahBankName && (
              <div className="flex items-center gap-3 rounded-md border bg-muted/30 px-3.5 py-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground">
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-muted-foreground">
                    <Trans>Банк</Trans>
                  </p>
                  <p className="truncate text-sm">{user.bankUahBankName}</p>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

const CURRENCY_LABEL: Record<string, string> = {
  USD: '$',
  EUR: '€',
  UAH: '₴',
  USDT: 'USDT',
}

function formatSalary(
  amount: string | number | null | undefined,
  currency: string | null | undefined,
): string {
  if (amount === null || amount === undefined || amount === '') return '—'
  const cur = currency ?? 'USD'
  const sign = CURRENCY_LABEL[cur] ?? ''
  if (cur === 'USDT') return `${amount} USDT`
  return `${sign}${amount}`
}

interface OverviewData {
  techStack?: string[] | null
  adminNote?: string | null
  tosAcceptedAt?: string | null
  tosVersion?: number | null
}

export function OverviewTab({ user, mode, data, permissions, onGoToTab }: OverviewTabProps) {
  // task-648-fix-round-3 (COPY-H-8): the READER, for the pending-share gate
  // below. First statement of the component and unconditional — this file
  // already learned once (UI perf pass, PR #304–#309) that a hook placed
  // after any early return crashes on Rules of Hooks in a way only a live
  // browser catches.
  const { t } = useLingui()
  const locale = useLocale()
  const { user: me } = useAuth()
  const overview = (data.overview ?? {}) as OverviewData
  const techStack = user.techStack ?? []
  const showSalary = permissions.fields.salary === true
  const showShare = permissions.fields.share === true
  // The API sets this flag, and sends the value, only for an ADMIN looking at a MANAGER.
  const showManagerShare = permissions.fields.managerShare === true
  const showPaymentMethod = permissions.fields.paymentMethodKpi === true
  const kpiCards = [showSalary, showShare, showManagerShare, showPaymentMethod].filter(
    Boolean,
  ).length

  // ADMIN viewer ↔ admin note card. The `set-note` action key implies the
  // viewer is ADMIN looking at a non-self user (see UsersAccessService).
  // For self-view (admin looking at own profile) the action isn't present
  // anyway, so the card hides as intended.
  const canSeeAdminNote = permissions.actions.includes('set-note')
  const [noteOpen, setNoteOpen] = useState(false)
  const adminNote = overview.adminNote ?? null

  // ToS acceptance marker — present when backend includes tosAcceptedAt in
  // data.overview (ADMIN viewer or self). Undefined means no permission to see.
  const tosAcceptedAt = overview.tosAcceptedAt
  const tosVersion = overview.tosVersion
  const canSeeTos = tosAcceptedAt !== undefined

  // DROP self-view: show requisites banner/snippet on overview.
  // Banner: only when paymentMethod is null (not set yet).
  // Snippet: only when paymentMethod is set (read-only preview with «Изменить»).
  const isDropSelfView = mode === 'self' && user.role === 'DROP'
  const goToRequisites = () => onGoToTab?.('requisites')

  // task-648-fix-round-2. `showsPendingBanner` is the banner's own render
  // condition, hoisted so the badge below can stand down when the banner is
  // already saying the same thing (COPY-L-7) instead of duplicating it.
  // task-648-fix-round-3 (COPY-H-8). This used to be
  // `mode === 'self' && user.role === 'SENIOR' && !!user.pendingSeniorShare`,
  // i.e. gated on the ROUTE (`/profile` vs `/profile/$userId`). A senior who
  // reached their OWN profile through the second route — an admin sends the
  // link, or they arrive from a team list — was therefore told about
  // themselves in the third person and given no buttons at all, while the
  // project half asked the right question two files away. Now both halves ask
  // it through one helper. `role === 'SENIOR'` is dropped as redundant, not
  // relaxed: only the affected senior is ever the `approverId` of a
  // USER_SENIOR_SHARE proposal, and the backend re-checks it anyway
  // (`approveInTx` is handed `currentUser.id` as `approverUserId`, so an
  // admin cannot approve on someone's behalf even if this returned true).
  const pendingAudience = pendingShareAudience(me?.id, user.pendingSeniorShare)
  const showsPendingBanner = pendingAudience === 'approver'
  // UX-H-3(r2): who may withdraw a proposal. Reuses the SAME ADMIN-viewing-
  // someone-else signal `canSeeAdminNote` above already relies on (see
  // UsersAccessService) rather than inventing a second way to ask — the
  // users-half backend gate is `role !== 'ADMIN' → 403`, which is exactly
  // this.
  const isAdminViewer = permissions.actions.includes('set-note')

  return (
    <div className="space-y-6">
      {/* task-drop-phase3-frontend: requisites section for DROP self-view (Q3 owner decision).
          Banner is rendered before all other content so it reads first in DOM order (A11y §5.2). */}
      {isDropSelfView && user.paymentMethod === null && (
        <RequisitesMissingBanner onGoToRequisites={goToRequisites} />
      )}
      {isDropSelfView && user.paymentMethod !== null && (
        <DropRequisitesSnippet user={user} onGoToRequisites={goToRequisites} />
      )}

      {/* task-pending-share (position 5): the affected SENIOR, on their OWN
          profile, sees the actionable banner. Everyone else who can see the
          share (ADMIN, or the senior viewed by HR-with-access)
          only gets the informational badge inside the "Доля" card below. */}
      {showsPendingBanner && user.pendingSeniorShare && (
        <PendingBaseShareBanner
          userId={user.id}
          currentPercent={user.seniorSharePercent ?? 0}
          pending={user.pendingSeniorShare}
        />
      )}

      {kpiCards > 0 && (
        <div
          className={`grid grid-cols-1 gap-4 ${
            kpiCards === 1 ? 'md:grid-cols-1' : kpiCards === 2 ? 'md:grid-cols-2' : 'md:grid-cols-3'
          }`}
        >
          {showSalary && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs uppercase text-muted-foreground">
                  <Trans>Зарплата</Trans>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">
                  {formatSalary(user.monthlySalary, user.salaryCurrency)}
                </div>
              </CardContent>
            </Card>
          )}
          {showShare && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs uppercase text-muted-foreground">
                  <Trans>Частка</Trans>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5">
                <div className="text-2xl font-bold">
                  {(user.role === 'DROP' ? user.dropSharePercent : user.seniorSharePercent) ?? 0}%
                </div>
                {/* task-pending-share: informational for every viewer who can
                    see this card (admin / accountant / the senior's own
                    view) — the actionable version is the banner above,
                    self-view only. */}
                {/* task-648-fix-round-2 (COPY-L-7): not rendered when the
                    actionable banner is on the same screen — after COPY-M-7
                    and COPY-M-10 the pill carried nothing the banner two
                    centimetres above did not already say, and on 320 both
                    were visible at once. Gated on the banner's OWN condition
                    rather than on `mode` alone, so a self-view that somehow
                    has a pending value without a banner still shows it. */}
                {user.pendingSeniorShare && !showsPendingBanner && (
                  // task-648-fix-round-3 (COPY-H-7): a column, not a row —
                  // the withdraw control is now a named text button and does
                  // not fit BESIDE the badge at 320. Twin of the project
                  // half's identical change, same reasoning.
                  <div className="flex flex-col items-start gap-1">
                    <div className="min-w-0 space-y-0.5">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          {/* task-648-fix-round-2 (COPY-H-5): ONE text node.
                              `Badge` is `inline-flex`, so a `{' '}` between a
                              text node and a `<span>` becomes whitespace
                              BETWEEN flex items and is not rendered at all —
                              the screen read «Ждёт подтверждения:40%» on every
                              width, while `toHaveTextContent` stayed green
                              because `textContent` keeps the node the layout
                              drops. `tabular-nums` moves onto the badge, and
                              `whitespace-nowrap` keeps the number attached to
                              its label instead of being flung to the next line
                              as a separate flex item on 320. */}
                          <Badge
                            variant="outline"
                            className="text-[10px] border-amber-500/50 text-amber-600 dark:text-amber-400 whitespace-nowrap tabular-nums"
                            data-testid="user-senior-share-pending-badge"
                          >
                            {/* task-648-fix-round-3 (COPY-H-7 / COPY-M-15):
                                «Предложено N%» — one name for the fact, the
                                same the toast and the edit-dialog notice use,
                                and short enough that `whitespace-nowrap`
                                survives at 320. `percent` is non-null on this
                                (USER-level) half — the schema's own comment
                                says a base-share proposal is always a concrete
                                percent — but it is read through the resolved
                                field anyway so both halves read identically. */}
                            {t`Запропоновано ${user.pendingSeniorShare.percent === null ? user.pendingSeniorShare.effectivePercentAfterApproval : user.pendingSeniorShare.percent}%`}
                          </Badge>
                        </TooltipTrigger>
                        {/* task-648-fix-round-2 (UX-M-3(r2)): width-capped and
                            wrapping. Measured at 468–709px against a 320px
                            viewport before this cap. */}
                        <TooltipContent className="max-w-[calc(100vw-2rem)] whitespace-normal">
                          <Trans>Діє попередня частка, поки нову не підтверджено</Trans>
                        </TooltipContent>
                      </Tooltip>
                      {/* task-648-fix-round-2 (COPY-M-12 / UX-M-3(r2)): the
                          approver's name and the "prior percent still
                          applies" fact used to live ONLY in the tooltip —
                          which Radix never opens on touch
                          (`pointerType === 'touch'` returns early) and which
                          no keyboard can reach (`Badge` renders a
                          non-focusable `div`). Both facts are now plain text,
                          on every device, no hover required. */}
                      <p className="text-xs text-muted-foreground break-words">
                        {/* `seniorSharePercent` is a non-nullable `number`
                            on `UserProfileDto` — no `?? 0` fallback, it
                            would be unreachable. (The KPI card above needs
                            one because it also renders `dropSharePercent`,
                            which IS nullable.) */}
                        <Trans>
                          Чекає підтвердження від {user.pendingSeniorShare.approverName} — поки діє{' '}
                          <span className="tabular-nums">{user.seniorSharePercent}%</span>
                        </Trans>
                      </p>
                    </div>
                    {/* task-648-fix-round-2 (UX-H-3(r2)): the withdraw
                        control, next to the indicator that is the only place
                        an ADMIN learns the proposal exists. */}
                    {isAdminViewer && (
                      <CancelPendingShareButton
                        scope="user"
                        id={user.id}
                        currentPercent={user.seniorSharePercent}
                        pendingPercent={
                          user.pendingSeniorShare.percent === null
                            ? user.pendingSeniorShare.effectivePercentAfterApproval
                            : user.pendingSeniorShare.percent
                        }
                      />
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
          {showManagerShare && (
            <Card data-testid="profile-manager-share">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs uppercase text-muted-foreground">
                  <Trans>Частка чистого прибутку</Trans>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">
                  {user.managerSharePercent == null ? '—' : `${user.managerSharePercent}%`}
                </div>
              </CardContent>
            </Card>
          )}
          {showPaymentMethod && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs uppercase text-muted-foreground">
                  <Trans>Спосіб виплати</Trans>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">
                  {user.paymentMethod === 'USDT_ERC20'
                    ? 'USDT (ERC-20)'
                    : user.paymentMethod === 'BANK_UAH_FOP'
                      ? t`ФОП (UAH)`
                      : '—'}
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* task-junior-ut-round2 §6: a JUNIOR's project credentials, visible to
          ADMIN / HR (in the junior's profile) only. The backend flag gates it;
          the section also hides itself on a 403 from the user-scoped endpoint. */}
      {user.role === 'JUNIOR' && permissions.fields.projectCredentials === true && (
        <ProfileCredentialsSection userId={user.id} />
      )}

      {permissions.fields.techStack !== false &&
        (user.role === 'SENIOR' ? (
          // A SENIOR shows every technical role; one with none keeps "не вказано", never the stale stack.
          <Card data-testid="profile-technical-roles">
            <CardHeader>
              <CardTitle className="text-base">
                <Trans>Технічні ролі</Trans>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {user.technicalRoles.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <Trans>не вказано</Trans>
                </p>
              ) : (
                <RoleChips roles={user.technicalRoles} />
              )}
            </CardContent>
          </Card>
        ) : (
          <Card data-testid="profile-tech-stack">
            <CardHeader>
              <CardTitle className="text-base">
                <Trans>Технології</Trans>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {techStack.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <Trans>не вказано</Trans>
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {techStack.map((tech) => (
                    <Badge key={tech} variant="outline">
                      {tech}
                    </Badge>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        ))}

      {canSeeAdminNote && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between gap-2 text-base">
              <span className="flex items-center gap-2">
                <StickyNote className="h-4 w-4" />
                <Trans>Нотатка адміністратора</Trans>
              </span>
              {adminNote ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setNoteOpen(true)}
                  className="h-8 gap-1.5"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <Trans>Редагувати</Trans>
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setNoteOpen(true)}
                  className="h-8 gap-1.5"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <Trans>Додати</Trans>
                </Button>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {adminNote ? (
              <p className="whitespace-pre-wrap text-sm text-foreground">{adminNote}</p>
            ) : (
              <p className="text-sm italic text-muted-foreground">
                <Trans>не вказано</Trans>
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {mode === 'self' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              <Trans>Особисті дані</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ProfileEditFields user={user} />
          </CardContent>
        </Card>
      )}

      {/* task-i18n-stage2 (Task 7): self-service interface language switch —
          own profile only, same gate as "Личные данные" above. */}
      {mode === 'self' && <SelfLanguageSection />}

      {/* vacancy-queue design §5.2: a senior's availability, set by the senior or an ADMIN (the API
          enforces the same pair); HR reads it on the queue card only. Issue #1615 group 2 (owner
          2026-12-10): a MANAGER reads it on a senior he can open (his read scope) and sets it only
          for a senior exclusively his — `contractWrite` is that same `isExclusivelyMine` flag. */}
      {user.role === 'SENIOR' &&
        user.archivedAt === null &&
        (mode === 'self' || me?.role === 'ADMIN' || me?.role === 'MANAGER') && (
          <SeniorAvailabilitySection
            userId={user.id}
            canEdit={me?.role !== 'MANAGER' || permissions.fields.contractWrite === true}
          />
        )}

      {/* Legend moved to project detail page (per-project, subject excluded).
          See apps/web/app/components/projects/ProjectLegendSection.tsx */}

      {canSeeTos && (
        <Card data-testid="tos-acceptance-card">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4 text-green-500" />
              <Trans>Умови використання</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {tosAcceptedAt ? (
              <p className="text-sm text-foreground" data-testid="tos-accepted-text">
                <Trans>Прийнято: {formatDate(tosAcceptedAt, locale, 'short')}</Trans>
                {tosVersion != null ? `, v${tosVersion}` : ''}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground" data-testid="tos-not-accepted-text">
                <Trans>Не прийнято</Trans>
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {canSeeAdminNote && noteOpen && (
        <AdminNoteDialog
          userId={user.id}
          currentNote={adminNote}
          onClose={() => setNoteOpen(false)}
        />
      )}
    </div>
  )
}
