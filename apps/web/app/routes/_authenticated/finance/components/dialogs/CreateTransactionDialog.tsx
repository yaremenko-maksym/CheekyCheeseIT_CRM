import React, { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { Trans } from '@lingui/react/macro'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { SALARY_ELIGIBLE_ROLES, formatNumber, kyivToday, oldestUnexplainedDay } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { FINE_POINTER_QUERY, useMediaQuery } from '@/hooks/use-media-query'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { useLocale } from '@/lib/i18n'
import { api } from '@/lib/axios'
import { focusFirstInvalid, keepFieldFocus } from '@/lib/focus-first-invalid'
import { holdPresses } from '@/lib/hold-presses'
import { useLoadError } from '@/hooks/use-load-error'
import { trackFeatureClick } from '@/lib/telemetry'
import { snackbar } from '@/lib/undo-toast'
import { useUploads } from '@/lib/upload-queue'
import { parseStrictAmount } from '@/lib/utils'
import { ResponsiveSheet, useSheetDevice } from '@/components/ui/responsive-sheet'
import { AmountCurrencyInput } from '@/components/ui/amount-currency-input'
import { financeApi } from '../../api'
import { dayRateStaleTime } from '../../constants'
import { useCashParties, useManagerPartyOptions } from '../../hooks/useCashParties'
import { emptyReceiptState } from '../ReceiptInput'
import {
  clearSheetRequest,
  discardDraft,
  getCreateDraft,
  isBusy,
  isRefusedForGood,
  isUnresolved,
  keepDraftEdits,
  sendAgain,
  sendCorrected,
  sendCreate,
  useCreateDrafts,
  useSheetRequest,
  type CreateContent,
  type CreateDraft,
} from '../../create-drafts'
import { draftMoney, optimisticRowId, txRowControl } from '../../draft-view'
import { rowMoney } from './edit/edit-saved'
import { openSavedRow } from '../../open-saved-row'
import {
  computeObligationPreviews,
  MANAGER_FIRST_WRITABLE_MONTH,
  emptyCreateForm,
  getRate,
  isFormChanged,
  kindDefaults,
  needsConversion,
  type CreateForm,
  projectPool,
  type Currency,
  type DialogTxType,
  type ExchangeRate,
  type ProjectOption,
  type SalaryPrefill,
  type UserOption,
} from './create-transaction/shared'
import { AdminIncomeReceiverField } from './create-transaction/AdminIncomeReceiverField'
import {
  ManagerPayoutBalanceWarning,
  ManagerPayoutReceiverField,
} from './create-transaction/ManagerPayoutFields'
import { DiscardDraftConfirm } from './create-transaction/DiscardDraftConfirm'
import { DraftRecord } from './create-transaction/DraftRecord'
import { ExpenseCategoryField } from './create-transaction/ExpenseCategoryField'
import { ExpenseScopeFields } from './create-transaction/ExpenseScopeFields'
import { ObligationPreviewBanner } from './create-transaction/ObligationPreviewBanner'
import { ReceiptBlock } from './create-transaction/ReceiptBlock'
import { ProjectSelectSection } from './create-transaction/ProjectSelectSection'
import { ExistingSalaryParts } from './create-transaction/ExistingSalaryParts'
import { SalaryFields } from './create-transaction/SalaryFields'
import { DetailsCard } from './create-transaction/DetailsCard'
import { BackdateReasonField } from './BackdateReasonField'
import { dateRefusal } from './TxDateField'
import { DirtyCloseConfirm } from './create-transaction/DirtyCloseConfirm'
import { KeyHint, OutcomeAlert, SubmitBar } from './create-transaction/SubmitBar'
import { KindPicker } from './create-transaction/KindPicker'
import { buildCreateRequest } from './create-transaction/create-request'
import { dropReceiptUpload, withUploadedDocument } from './create-transaction/receipt-upload'
import { focusNextMissing } from './create-transaction/focus-next-missing'
import { readLastChoice, saveLastChoice } from './create-transaction/last-choice'
import { useCreateTransactionValidator } from './create-transaction/useCreateTransactionValidator'
import { useRateDateNote } from './use-rate-date-note'

// Kept importable from here (the obligation-preview unit test imports them).
export {
  computeObligationPreviews,
  type ObligationPreview,
  type ProjectOption,
} from './create-transaction/shared'

/** Closes the sheet, then goes on; input that would be lost is asked about first. */
export type LeaveSheet = (next: () => void) => void

type DialogProps = {
  open: boolean
  onClose: () => void
  salaryPrefill?: SalaryPrefill
  /** For a page that stays in use beside the docked sheet. */
  leaveRef?: Ref<LeaveSheet>
}

/** What one opening of the sheet starts from. */
type Opening = {
  /** A kept draft reopened; none for a new form. */
  draftId?: string | undefined
  salaryPrefill?: SalaryPrefill | undefined
  /** The amount of a create that a closed tab lost. */
  prefill?: { amount: string; currency: Currency } | undefined
}

/**
 * The add-transaction sheet. Each opening is a form of its own, so a new one never carries the
 * input, the draft or the key of another, nor those of a person who was signed in before.
 */
export function CreateTransactionDialog(props: DialogProps) {
  const { user } = useAuth()
  // Stryker disable next-line OptionalChaining: the dialog is mounted for a signed-in user only.
  return <CreateTransactionSession key={user?.id} {...props} />
}

function CreateTransactionSession({ open, onClose, salaryPrefill, leaveRef }: DialogProps) {
  const request = useSheetRequest()
  const wanted = open || request !== null
  const [session, setSession] = useState<{
    n: number
    open: boolean
    opening: Opening
    request?: typeof request
  }>({ n: 0, open: false, opening: {} })
  if (wanted !== session.open) {
    setSession(
      wanted
        ? {
            // Stryker disable next-line ArithmeticOperator: equivalent, the key only has to differ from the last one.
            n: session.n + 1,
            open: true,
            request,
            opening: {
              draftId: request && 'draftId' in request ? request.draftId : undefined,
              prefill: request && 'prefill' in request ? request.prefill : undefined,
              salaryPrefill,
            },
          }
        : // The closed form stays mounted for its exit animation.
          { ...session, open: false },
    )
  }
  const close = () => {
    clearSheetRequest()
    onClose()
  }

  const formLeave = useRef<LeaveSheet>(null)
  // Ends this form; when a sheet is still wanted, the next render opens another one.
  const end = () => setSession((prev) => ({ ...prev, open: false }))
  useImperativeHandle(leaveRef, () => (next) => {
    // Stryker disable next-line OptionalChaining: the form is always mounted.
    formLeave.current?.(() => {
      end()
      close()
      next()
    })
  })
  // The docked sheet leaves the pill and the pinned rows in use: they ask for another draft.
  // Stryker disable next-line ConditionalExpression,LogicalOperator: equivalent, a form that makes way for its own request, or for none, opens again as it was.
  const isOther = request !== null && request !== session.request
  useEffect(() => {
    if (!isOther) return
    // Stryker disable next-line OptionalChaining: the form is always mounted.
    formLeave.current?.(() => {
      end()
      // The request alone keeps the sheet open now, so it closes with the draft it shows.
      onClose()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asked once per request; `onClose` is a new function on every render.
  }, [isOther, request])

  return (
    <CreateTransactionForm
      key={session.n}
      open={wanted}
      opening={session.opening}
      onClose={close}
      leaveRef={formLeave}
    />
  )
}

const KINDS_BY_ROLE: Partial<Record<string, DialogTxType[]>> = {
  ADMIN: ['ADMIN_INCOME', 'EXPENSE', 'SALARY', 'MANAGER_PAYOUT'],
  SENIOR: ['SENIOR_INCOME'],
  // Drop role - phase 2. DROP user can only declare DROP_INCOME via this dialog.
  DROP: ['DROP_INCOME'],
  // Manager-role plan PR 7b: a MANAGER creates ADMIN_INCOME (receiver himself or an allowed
  // ADMIN since manager finance parity D-INCOME / the D2 override; own non-USDT projects, and any of his USDT projects since G5) and SALARY (any active JUNIOR or HR, owner 2026-12-20). Owner 2026-12-12: also an
  // EXPENSE, which the API takes only as a PROJECT expense of his own live project.
  MANAGER: ['ADMIN_INCOME', 'EXPENSE', 'SALARY'],
}

/** The receipt of a salary is added when it is paid. */
const hasReceiptField = (type: DialogTxType): boolean => type !== 'SALARY'

/**
 * The values a form opens with. A salary part comes prefilled from its row. Otherwise smart
 * prefill: the last kind, currency and project saved on this device; a MANAGER keeps main's
 * defaults.
 */
function openingForm(
  { salaryPrefill, prefill }: Opening,
  user: { id: string; role: string } | null | undefined,
  kinds: DialogTxType[],
): CreateForm {
  const isManager = user?.role === 'MANAGER'
  // Stryker disable next-line StringLiteral: a role without kinds has no button that opens the sheet.
  const empty = emptyCreateForm(kinds[0] ?? 'SENIOR_INCOME', isManager)
  if (salaryPrefill) {
    return {
      ...empty,
      type: 'SALARY',
      receiverId: salaryPrefill.receiverId,
      salaryMonth: salaryPrefill.salaryMonth,
      currency: salaryPrefill.currency ?? 'USD',
    }
  }
  const last = !isManager && user ? readLastChoice(user.id, kinds) : null
  return { ...empty, ...last, ...prefill }
}

function CreateTransactionForm({
  open,
  opening,
  onClose,
  leaveRef,
}: {
  open: boolean
  opening: Opening
  onClose: () => void
  leaveRef: Ref<LeaveSheet>
}) {
  const { user } = useAuth()
  const qc = useQueryClient()
  const locale = useLocale()
  const fmtUsdt = (n: number): string =>
    formatNumber(n, locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  const isAdmin = user?.role === 'ADMIN'
  const isSenior = user?.role === 'SENIOR'
  const isDrop = user?.role === 'DROP'
  const isManager = user?.role === 'MANAGER'
  // Stryker disable next-line StringLiteral,ArrayDeclaration: a role without kinds has no button that opens the sheet.
  const availableTypes = KINDS_BY_ROLE[user?.role ?? ''] ?? []

  // The draft this sheet shows: a reopened one, or the one its own submit became. `sentHere` is set
  // synchronously by the submit, so a second activation before the next render finds it.
  const [draftId, setDraftId] = useState(opening.draftId)
  const sentHere = useRef<string | null>(null)
  const savedHere = useRef<string | null>(null)
  const [isSentFromHere, setSentFromHere] = useState(false)
  const drafts = useCreateDrafts()
  const liveDraft = drafts.find((d) => d.id === draftId)
  // As on main, one create at a time: while one has no answer yet, of any kind, none is sent.
  const isHeld = drafts.some((d) => d.phase === 'saving' || d.isChecking)
  // A draft that ended keeps its last look while the sheet closes.
  const [lastDraft, setLastDraft] = useState<CreateDraft | undefined>(liveDraft)
  if (liveDraft && liveDraft !== lastDraft) setLastDraft(liveDraft)
  const draft = liveDraft ?? lastDraft

  const [form, setForm] = useState<CreateForm>(
    () => liveDraft?.form ?? openingForm(opening, user, availableTypes),
  )
  const patch = (next: Partial<CreateForm>) => setForm((prev) => ({ ...prev, ...next }))
  // What the form counts as untouched: its opening, and the defaults of a kind switched to.
  const [untouched, setUntouched] = useState(form)
  const { type, receiverId, amount, currency, category, salaryMonth, notes, txDate } = form
  // Only an ADMIN may date a row this far back; anybody else gets the server's refusal.
  const needsBackdateReason = isAdmin && txDate < oldestUnexplainedDay(kyivToday())
  const backdateReason = needsBackdateReason ? form.backdateReason.trim() : ''
  // Renders again when an upload moves on; the document it made is read here.
  useUploads()
  const receipt = withUploadedDocument(form.receipt)

  // Manager finance parity (D-WEB): himself first, then the active ADMINs; [] for other roles.
  const managerParties = useManagerPartyOptions(open && isManager)
  // Same query key (one request): its error state drives the pickers' load-error alert (MQA-2).
  const cashParties = useCashParties(open && isManager)
  const managerPartiesLoadFailed = useLoadError(cashParties, open && isManager) !== null
  const retryManagerParties = () => void cashParties.refetch()

  // The fields whose error is on screen: left with a wrong value, or found by a submit. The errors
  // themselves are derived, so a message goes the moment its field is valid.
  const [shownErrors, setShownErrors] = useState<ReadonlySet<string>>(new Set())
  const [failedSubmits, setFailedSubmits] = useState(0)
  const [isDiscarding, setDiscarding] = useState(false)
  /** What waits for the answer about the input that would be lost. */
  const [leaving, setLeaving] = useState<{ next: () => void } | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLSpanElement>(null)
  const isDesktop = useSheetDevice(open) === 'desktop'
  const finePointer = useMediaQuery(FINE_POINTER_QUERY)
  const hasReceipt = receipt.fileName !== '' || receipt.externalUrl !== ''
  const dirty = isFormChanged(form, untouched)

  const isSending = isBusy(draft)
  // Sent values are a record nobody can edit. A form that waits for its own answer keeps its
  // place instead, so nothing jumps.
  const isRecord =
    draft?.phase === 'unknown' ||
    (draft !== undefined && isRefusedForGood(draft)) ||
    (isSending && !isSentFromHere)
  // Defers the SW reload while the open form holds typed input or a picked receipt (Task 0.6).
  // Leaving the page asks first too. A draft holds what is in it, so nothing is asked about it.
  const blocker = useLeaveGuard(open && dirty && !draft)

  function showFieldError(field: string) {
    setShownErrors((prev) => new Set(prev).add(field))
  }

  // For an edit that makes the old message meaningless (another kind, project or receipt).
  function clearFieldError(field: string) {
    setShownErrors((prev) => new Set([...prev].filter((shown) => shown !== field)))
  }

  const projectsQuery = useQuery<ProjectOption[]>({
    queryKey: ['projects'],
    queryFn: () => api.get<ProjectOption[]>('/projects').then((r) => r.data),
    enabled: open && (isAdmin || isSenior || isDrop || isManager),
  })
  // Stryker disable next-line ArrayDeclaration: the list before the answer; a dummy string has no `id`, `status`, `seniorId` or `dropId`, and every reader matches on one of them, so it is never offered
  const projects = projectsQuery.data ?? []
  const projectsLoadFailed = useLoadError(projectsQuery, open) !== null && !projectsQuery.data
  // Archived projects live under the projects page's own key, never under the shared `['projects']`
  // one: every other reader of that list expects no archived project in it.
  const archivedQuery = useQuery<ProjectOption[]>({
    queryKey: ['projects', { archived: 'true' }],
    queryFn: () => api.get<ProjectOption[]>('/projects?archived=true').then((r) => r.data),
    enabled: open && isAdmin,
  })
  // Stryker disable next-line ArrayDeclaration: the list before the answer; a dummy string has no `status`, so the ACTIVE filter of `adminProjects`, its only reader, drops it
  const archivedProjects = archivedQuery.data ?? []
  // The archived projects are missing from the select until a retry works. An earlier answer is
  // still offered, without an alert, and may be out of date.
  // `isAdmin` twice: a MANAGER's disabled query still reports the failure of the archived tab, and
  // the hook keeps an ADMIN's failure after the role is gone.
  const archivedLoadFailed =
    useLoadError(archivedQuery, open && isAdmin) !== null && isAdmin && !archivedQuery.data

  // security-review (PR #522, LOW): the global QueryClient has a 60s
  // `staleTime` — without this, reopening the dialog within that window
  // would keep serving a stale `['projects']` cache (e.g. a share% edited in
  // another tab moments ago), and the obligation-preview banner (AC5/AC6/AC7)
  // would predict against that stale percent. `invalidateQueries` on every
  // `open` transition forces a fresh fetch for the ACTIVE observer above
  // (`enabled: open`), so the banner's percent is never older than "this
  // dialog session".
  useEffect(() => {
    if (open) qc.invalidateQueries({ queryKey: ['projects'] })
  }, [open, qc])

  const usersQuery = useQuery<UserOption[]>({
    queryKey: ['users-all'],
    queryFn: () => api.get<UserOption[]>('/users').then((r) => r.data),
    enabled: open && (isAdmin || isManager),
  })
  // Stryker disable next-line ArrayDeclaration: the same: a placeholder entry has no role.
  const allUsers = usersQuery.data ?? []

  // People that failed with nothing cached: without this the pickers read as «still loading» for
  // ever. A MANAGER picks people from his own lists, which have their own notices.
  const peopleLoadFailed =
    useLoadError(usersQuery, open && (isAdmin || isManager)) !== null &&
    !usersQuery.data &&
    !isManager

  const adminUsers = allUsers.filter((u) => u.role === 'ADMIN')
  const adminUserIds = new Set(adminUsers.map((u) => u.id))
  const managerUsers = allUsers.filter((u) => u.role === 'MANAGER')

  // task-drop-share-override-and-receiver (Surface B, ADR D2). USDT-payment
  // projects are excluded from the SENIOR/DROP self-declare pools — on a USDT
  // project only an ADMIN declares income (routed internally, see below).
  // ADMIN's own `myProjects` (unused in practice — ADMIN never reaches
  // type='SENIOR_INCOME') is left unfiltered for backward-compat.
  const myProjects = isSenior
    ? // Stryker disable next-line OptionalChaining: user is always defined once this dialog renders (gated by the authenticated route it lives on) — `?.` is a defensive no-op here, not an observable branch.
      projects.filter((p) => p.seniorId === user?.id && p.paymentType !== 'USDT')
    : projects
  // ADMIN_INCOME pool. ADMIN sees income for projects they own (seniorId===self)
  // PLUS any USDT-payment project system-wide — task-admin-income-unified merged
  // the former separate `usdtProjects` pool in here (ADR D3: the admin-USDT flow
  // was never limited to the caller's own projects) rather than filtering USDT
  // projects OUT, which is what created the hole this task closes (a USDT
  // project silently missing from the list taught nobody why).
  // MANAGER (PR 7b, G5): his `GET /projects` is already his (`manager_id = me`, server-side). The
  // two income routes differ: createAdminIncome (non-USDT) also needs `seniorId === caller`;
  // declareUsdtProjectIncome (USDT) takes any of his projects. Both refuse a non-ACTIVE project,
  // whoever asks, so an ADMIN too is offered `ACTIVE` ones only (#1994).
  // #1994: an ADMIN also books on an archived project (archiving keeps `status`); those follow the
  // others.
  // `isAdmin` again, not only in `enabled`: a disabled query still returns what the archived tab
  // of the projects page cached, and a MANAGER opens that tab too.
  const liveIds = new Set(projects.map((p) => p.id))
  const adminProjects = (
    isAdmin
      ? // One id in both lists (a restore the archived copy missed): the live entry wins.
        [...projects, ...archivedProjects.filter((a) => !liveIds.has(a.id))]
      : projects
  ).filter(
    (p) =>
      p.status === 'ACTIVE' &&
      // Stryker disable next-line OptionalChaining: user is always defined once this dialog renders — see the identical note above.
      (p.paymentType === 'USDT' || p.seniorId === user?.id),
  )
  // Drop role - phase 2. DROP user can only declare income on drop-projects
  // routed through them. Backend enforces this too — UI mirrors the rule.
  // task-drop-share-override-and-receiver (Surface B, ADR D2): USDT-payment
  // drop-projects are excluded — the drop's income there is declared by ADMIN.
  const dropProjects = isDrop
    ? // Stryker disable next-line OptionalChaining: user is always defined once this dialog renders — see the identical note above.
      projects.filter((p) => p.dropId === user?.id && p.paymentType !== 'USDT')
    : // Stryker disable next-line ArrayDeclaration: reached only by non-DROP roles, for whom `dropProjects` feeds the project Select's DROP_INCOME branch and the drop gate-hint — both gated on `type === 'DROP_INCOME'` / `isDrop`, which a non-DROP role never has. Computed, never read.
      []

  // The projects the picker of the open kind offers. A remembered one that is no longer among them
  // (taken away, or the list is still loading) does not count: the picker cannot show it, and kept it
  // would switch the ADMIN_INCOME route in silence.
  const offered = projectPool({ type, adminProjects, dropProjects, myProjects, projects })
  const projectId = offered.some((p) => p.id === form.projectId) ? form.projectId : ''

  // task-admin-income-unified. The project actually selected in the
  // (now-unified) ADMIN_INCOME flow, and whether it routes through
  // `declareUsdtProjectIncome` instead of `createAdminIncome` — the SINGLE
  // derived flag every USDT-specific branch below keys off, so "which
  // endpoint" can never desync from "which project is showing".
  const selectedAdminProject = adminProjects.find((p) => p.id === projectId)
  // Owner 2026-12-10: the selected project's manager is a valid ADMIN_INCOME receiver.
  // `/users` lists active users only, so an archived manager is never offered.
  const projectManager = selectedAdminProject?.managerId
    ? managerUsers.find((u) => u.id === selectedAdminProject.managerId)
    : undefined
  const isSelectedProjectUsdt =
    // A MANAGER's PROJECT expense also sets `projectId` (his pool now holds USDT projects, G5);
    // the guard keeps the USDT income route to ADMIN_INCOME.
    type === 'ADMIN_INCOME' && selectedAdminProject?.paymentType === 'USDT'
  // Mirrors `owesSeniorCut` in admin-income.service (no cut for an ADMIN senior or a
  // manager-owned project, `seniorId === managerId`) — a client-side PREDICTION only; the
  // server re-derives it. A MANAGER viewer gets `managerId` masked, but every project he
  // sees is his (`GET /projects` scopes on `manager_id = me`), so he is the manager.
  // Stryker disable next-line OptionalChaining: user is always defined once this dialog renders — see the identical note above.
  const selectedProjectManagerId = isManager ? user?.id : selectedAdminProject?.managerId
  const selectedProjectOwesNoSeniorCut = selectedAdminProject?.seniorId
    ? adminUserIds.has(selectedAdminProject.seniorId) ||
      selectedAdminProject.seniorId === selectedProjectManagerId
    : // Stryker disable next-line BooleanLiteral: with no `seniorId` (none set, or an ADMIN senior masked to null for a MANAGER viewer) `computeObligationPreviews` adds no SENIOR row whatever this flag says — it requires `project.seniorId` first. Unobservable by construction, not by absence of a test.
      false

  // Derived: is the currency selector locked to USDT? True when the selected
  // project is itself USDT-payment (routes through declareUsdtProjectIncome, §1).
  const isUsdtLocked = isSelectedProjectUsdt

  // task-receipts-frontend. Single discriminant for the receipt explorer-only
  // mode across all receipt-carrying types in this dialog (design-spec §3.1 /
  // §4.3): follows `isUsdtLocked` (the USDT-project route) OR the freely-chosen
  // `currency` state (USDT is a valid manual choice there too).
  const effectiveCurrency: Currency = isUsdtLocked ? 'USDT' : currency
  const isExplorerOnly = effectiveCurrency === 'USDT'

  // task-receipts-frontend: mandatory-receipt types (design-spec §3.1) — was
  // ADMIN_INCOME/SENIOR_INCOME/DROP_INCOME/EXPENSE only; now extended to ALL
  // receipt-carrying create flows. SALARY (create-time reminder) is
  // deliberately NOT included (A3 — the reminder is neutral; the receipt is
  // required at PAY time instead, see PaySalaryDialog).
  const showReceipt = hasReceiptField(type)

  // Fetch NBU rates when non-USD/USDT currency selected, keyed by date
  const needsRate = needsConversion(effectiveCurrency)
  const rateDateParam = txDate.replace(/-/g, '') // YYYY-MM-DD → YYYYMMDD
  const { data: exchangeRate } = useQuery<ExchangeRate>({
    queryKey: ['exchange-rate', rateDateParam],
    queryFn: () =>
      api.get<ExchangeRate>(`/finance/exchange-rate?date=${rateDateParam}`).then((r) => r.data),
    enabled: open && needsRate,
    staleTime: dayRateStaleTime,
  })
  const rateDateNote = useRateDateNote(exchangeRate, rateDateParam)

  // task-salary-no-admin-receiver: mirror backend allow-list via shared constant —
  // ADMIN excluded (income via shares); all salaried roles eligible.
  // SALARY_ELIGIBLE_ROLES is the single source of truth (packages/shared).
  // Owner 2026-12-20: a MANAGER pays any active JUNIOR or HR. His `/users` holds only his own
  // scope, so his list comes from the API that also decides whom he may pay.
  const needsSalaryRecipients = open && isManager && type === 'SALARY'
  const salaryRecipients = useQuery({
    queryKey: ['finance-salary-recipients'],
    queryFn: financeApi.getSalaryRecipients,
    enabled: needsSalaryRecipients,
  })
  const salaryRecipientsLoadFailed =
    useLoadError(salaryRecipients, needsSalaryRecipients) !== null && isManager
  const salaryTargets: UserOption[] = isManager
    ? (salaryRecipients.data ?? [])
    : allUsers.filter((u) => (SALARY_ELIGIBLE_ROLES as ReadonlyArray<string>).includes(u.role))
  const validate = useCreateTransactionValidator({
    amount,
    receipt,
    type,
    projectId,
    showReceipt,
    effectiveCurrency,
    isAdmin,
    receiverId,
    expenseScope: form.expenseScope,
    category,
    projectsLoading: projectsQuery.isPending,
    // The one person a MANAGER must pick is the recipient of a salary.
    usersLoading: isManager
      ? salaryRecipients.data === undefined && !salaryRecipients.isError
      : usersQuery.isPending,
    lacksBackdateReason: needsBackdateReason && !backdateReason,
  })
  const errors = validate()
  const fieldErrors = Object.fromEntries(
    Object.entries(errors).filter(([field]) => shownErrors.has(field)),
  )

  const amtNum = parseStrictAmount(amount)

  /** The submit as it stands, frozen: the request is built here and never again. */
  function content(sender: NonNullable<typeof user>): CreateContent {
    const userId = sender.id
    const sent: CreateForm = {
      ...form,
      receipt,
      projectId,
      currency: effectiveCurrency,
      backdateReason,
    }
    const send = buildCreateRequest(sent, { isSelectedProjectUsdt, isAdmin, userId })
    // The sender stands first: the party list calls him «Я (…)». A MANAGER's salary recipient need
    // not be in his `/users`.
    const people = [sender, ...managerParties, ...salaryTargets, ...allUsers]
    const nameOf = (id: string | null) => people.find((p) => p.id === id)?.displayName ?? null
    const isIncome = type.endsWith('_INCOME')
    const body: CreateContent = {
      type,
      amount: amtNum,
      currency: effectiveCurrency,
      form: sent,
      names: {
        // A project left in an expense whose scope no longer sends it is not named. The other kinds
        // either send it or never have one: switching the kind clears it.
        project:
          type !== 'EXPENSE' || form.expenseScope === 'PROJECT'
            ? // Stryker disable next-line OptionalChaining: equivalent, a form that passed the validator has its project in the pool.
              (offered.find((p) => p.id === projectId)?.name ?? null)
            : null,
        receiver: nameOf(receiverId || (isIncome ? userId : null)),
        payer: type === 'EXPENSE' && isManager ? nameOf(form.payerId || userId) : null,
      },
      send,
      refresh: () =>
        Promise.all(
          // Also refreshes the partner accounts: their key sits under `finance-summary`.
          [
            ['transactions'],
            ['finance-summary'],
            ...(isDrop ? [['drop']] : [[isSenior ? 'senior' : 'admin', 'summary']]),
            // A form opened again before the answer lists the parts already on record.
            ...(type === 'SALARY' ? [['finance', 'salary-parts']] : []),
          ].map((queryKey) => qc.invalidateQueries({ queryKey })),
        ),
      onSaved: (savedId) => {
        savedHere.current = savedId
        // The answer gives only the id. No kind of this form needs its parties for the sign.
        const row = { type, senderId: null, receiverId: null, senderLabel: null }
        const saved = rowMoney(
          { ...row, amount: String(amtNum), currency: effectiveCurrency },
          { id: userId, role: sender.role },
          locale,
        )
        snackbar({
          message: msg`Збережено ${saved}`,
          ...(savedId &&
            !isDrop && {
              action: { label: msg`Відкрити`, run: () => openSavedRow(savedId, userId) },
            }),
        })
      },
    }
    return body
  }

  // The submit is never `disabled`: it says what is wrong, and one tap sends one request.
  function handleSubmit() {
    const current = getCreateDraft(sentHere.current ?? draftId)
    // Answered or deleted: the form is only sliding out, and its draft must not become a new create.
    if ((sentHere.current ?? lastDraft?.id) && !current) return
    if (current && (current.phase !== 'failed' || current.isChecking)) return
    const wrongFields = Object.keys(errors)
    setShownErrors(new Set(wrongFields))
    if (wrongFields.length > 0 || !user) {
      setFailedSubmits((n) => n + 1)
      return
    }
    if (!isManager && !opening.salaryPrefill) {
      saveLastChoice(user.id, { type, currency, projectId })
    }
    const sent = content(user)
    if (current) sendCorrected(current.id, sent)
    const id = current?.id ?? sendCreate(user.id, sent)
    sentHere.current = id
    setDraftId(id)
    setSentFromHere(true)
    holdPresses()
    onClose()
  }
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression,EqualityOperator: on mount no field is marked, so there is nothing to focus.
    if (failedSubmits > 0) focusFirstInvalid(bodyRef.current)
  }, [failedSubmits])

  function handlePrimary() {
    if (isHeld) return
    if (draft?.phase !== 'unknown') return isRecord ? undefined : handleSubmit()
    if (draft.isChecking) return
    sentHere.current = draft.id
    sendAgain(draft.id)
    holdPresses()
    onClose()
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    const target = e.target as HTMLElement
    // The listener stands above the whole sheet, and React also sends it the keys of the pickers
    // and confirms opened from it: those keep their own Enter.
    if (!target.closest(SHEET) || target.closest('[aria-expanded="true"]')) return
    const field = target instanceof HTMLInputElement ? target : null
    if (e.metaKey || e.ctrlKey || (field && finePointer)) {
      e.preventDefault()
      handlePrimary()
    } else if (field) {
      // A touch keyboard's Enter never submits: it moves to the next field that is still needed.
      e.preventDefault()
      focusNextMissing(field, bodyRef.current, Object.keys(errors))
    }
  }

  function leave(next: () => void) {
    if (draft) {
      // A USDT project locks the currency without a word in the form: what is kept says what is sent.
      const kept = { ...form, currency: effectiveCurrency }
      keepDraftEdits(draft.id, { type, amount: amtNum, currency: kept.currency, form: kept })
      next()
    } else if (dirty) setLeaving({ next })
    else next()
  }
  // The page is gone, or another person is signed in: a draft keeps its corrections, and what no
  // draft holds is not sent any further.
  const endUnclosed = useRef(() => {})
  useEffect(() => {
    endUnclosed.current = () => (draft ? leave(() => {}) : dropReceiptUpload(receipt))
  })
  // Stryker disable next-line ArrayDeclaration: any constant list runs it once.
  useEffect(() => () => endUnclosed.current(), [])
  useImperativeHandle(leaveRef, () => leave)
  const requestClose = () => leave(onClose)

  function handleProjectChange(v: string) {
    clearFieldError('project')
    // The project can lock the currency to USDT, and with it change the rule of the receipt.
    clearFieldError('receipt')
    if (type !== 'ADMIN_INCOME') return patch({ projectId: v })
    // task-admin-income-unified. Switching PROJECTS inside
    // ADMIN_INCOME can flip the route (createAdminIncome ⇄
    // declareUsdtProjectIncome), so a stale receiver or currency
    // from the OTHER route must never carry over.
    clearFieldError('receiver')
    // Stryker disable next-line OptionalChaining: empirically verified equivalent (full dialog suite, 47/47 tests in the usdt-income spec, still green with `?.` removed) — `v` is always the `value` of a `<SelectItem>` rendered FROM `adminProjects` itself, so `.find()` can never miss; `?.` is a defensive no-op for a state the Select structurally cannot produce.
    const nextIsUsdt = adminProjects.find((p) => p.id === v)?.paymentType === 'USDT'
    // task-telemetry-web: USDT-income declaration is its own
    // tracked feature — now fired on the project selection
    // that DECIDES the route, not a separate type-card click.
    if (nextIsUsdt) trackFeatureClick('usdt-income-declare')
    patch({ projectId: v, receiverId: '', ...(!nextIsUsdt && { currency: 'USD' }) })
  }

  function handleSelectType(txType: DialogTxType) {
    // Restore the default currency (any USDT-lock is re-derived from the project).
    const defaults = { type: txType, ...kindDefaults(isManager) }
    patch(defaults)
    // Hidden, it would still upload, and come back with the next kind.
    if (!hasReceiptField(txType)) {
      dropReceiptUpload(receipt)
      patch({ receipt: emptyReceiptState() })
    }
    setUntouched((prev) => ({ ...prev, ...defaults }))
    setShownErrors(new Set())
  }

  // Conversion info
  const rate = needsRate ? getRate(currency, exchangeRate) : null

  // task-admin-income-unified (AC5/AC6/AC7) — see `computeObligationPreviews`.
  // `usdRate`: the SAME `getRate`/`rate` pair above, not a second conversion.
  // USDT/USD need no conversion (1:1 — the peg AmountCurrencyInput shows);
  // `rate` only resolves for EUR/UAH/USD (see `getRate`), so it is `null`
  // exactly when no conversion is needed here too.
  // Stryker disable next-line ConditionalExpression, LogicalOperator, EqualityOperator, StringLiteral: empirically verified equivalent (full dialog suite, 112/112 tests, still green with this condition forced `false`) — `usdRate` is only CONSUMED by `computeObligationPreviews`, itself only called when `isSelectedProjectUsdt` is true, and `isUsdtLocked` forces `effectiveCurrency` to `'USDT'` in every state where that holds — so this ternary's `else` branch is unreachable exactly where the value matters.
  const usdRate = effectiveCurrency === 'USDT' || effectiveCurrency === 'USD' ? 1 : (rate ?? 1)
  const obligationPreviews = isSelectedProjectUsdt
    ? computeObligationPreviews(
        selectedAdminProject,
        amtNum,
        selectedProjectOwesNoSeniorCut,
        usdRate,
      )
    : // Stryker disable next-line ArrayDeclaration: only reached when `isSelectedProjectUsdt` is false, in which case the banner's OWN render condition below (`isSelectedProjectUsdt && obligationPreviews.length > 0`) is already false regardless of this array's contents — never observably rendered.
      []
  const showObligationBanner =
    // Stryker disable next-line ConditionalExpression, LogicalOperator: empirically verified equivalent (full dialog suite, 112/112 tests, still green with the `type === 'ADMIN_INCOME'` clause forced `true`) — `obligationPreviews.length > 0` can only be true when `isSelectedProjectUsdt` is true (computed above), which itself requires `type === 'ADMIN_INCOME'` — this clause repeats a condition `obligationPreviews` already enforces via its own gate two lines up.
    type === 'ADMIN_INCOME' && isSelectedProjectUsdt && obligationPreviews.length > 0
  // security-review (PR #522, LOW): AC7 says "пустое поле или ноль → плашка про
  // сумму молчит" — a literal 0.00 reads as "no share", not "amount unknown",
  // so the amount clause is hidden (not zeroed) whenever the raw input isn't a
  // usable positive number.
  const hasPositiveAmount = !isNaN(amtNum) && amtNum > 0

  const singleKind = availableTypes.length === 1
  const typedAmount = hasPositiveAmount
    ? // Stryker disable next-line OptionalChaining: user is always defined once this dialog renders — see the identical note above.
      draftMoney({ type, amount: amtNum, currency: effectiveCurrency }, locale, user?.role)
    : null

  return (
    // Keys reach this element through the React tree from the whole sheet, its header and footer
    // included, whichever container shows it.
    <div className="contents" onKeyDown={handleKeyDown}>
      <ResponsiveSheet
        open={open}
        onOpenChange={(next) => !next && requestClose()}
        testId="create-transaction-dialog"
        docked
        // Stryker disable next-line ArrayDeclaration,StringLiteral: the height of the phone sheet; happy-dom computes no layout.
        detents={['full']}
        lead={
          <button
            type="button"
            onClick={requestClose}
            onMouseDown={keepFieldFocus}
            className="-mx-2 flex min-h-11 shrink-0 items-center gap-2 rounded-md px-2 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="create-transaction-cancel"
          >
            {!draft ? (
              <Trans>Скасувати</Trans>
            ) : isSending ? (
              <Trans>Закрити</Trans>
            ) : (
              <Trans>Згорнути</Trans>
            )}
            {finePointer && <KeyHint>Esc</KeyHint>}
          </button>
        }
        title={
          <span
            ref={titleRef}
            tabIndex={-1}
            className="outline-none"
            data-testid="create-transaction-dialog-title"
          >
            {opening.salaryPrefill ? (
              <Trans>Частина зарплати</Trans>
            ) : singleKind ? (
              <Trans>Новий дохід</Trans>
            ) : (
              <Trans>Нова транзакція</Trans>
            )}
          </span>
        }
        description={
          <span className="sr-only">
            <Trans>Створення транзакції</Trans>
          </span>
        }
        // Desktop starts at the amount. On touch the keyboard must not open by itself, so the focus
        // goes to the receipt; a form without one starts at the amount. A record starts at its title.
        initialFocus={() => {
          if (isRecord) return titleRef.current
          return (
            // Stryker disable next-line OptionalChaining: the body is mounted when the sheet asks for its first focus.
            (!isDesktop && bodyRef.current?.querySelector<HTMLElement>('[data-receipt-picker]')) ||
            (isDesktop || !showReceipt
              ? // Stryker disable next-line OptionalChaining: the body is mounted by then.
                (bodyRef.current?.querySelector<HTMLElement>('[inputmode="decimal"]') ?? null)
              : null)
          )
        }}
        // After a create the focus goes to its row, which a fast answer has made a saved one by now;
        // without one it returns to the opener.
        returnFocus={() =>
          (sentHere.current && txRowControl(optimisticRowId(sentHere.current))) ||
          (savedHere.current && txRowControl(savedHere.current)) ||
          null
        }
        footer={
          <SubmitBar
            draft={draft}
            isHeld={isHeld}
            finePointer={finePointer}
            onPrimary={handlePrimary}
            onDiscard={() => setDiscarding(true)}
          />
        }
      >
        <div ref={bodyRef}>
          {draft &&
            isUnresolved(draft) &&
            // The server may have refused the old day.
            draft.form.txDate === txDate && <OutcomeAlert draft={draft} />}
          {isRecord && draft ? (
            <DraftRecord draft={draft} />
          ) : (
            <>
              {Object.keys(fieldErrors).length > 0 && (
                <p
                  role="alert"
                  className="sr-only"
                  data-testid="create-transaction-field-error-summary"
                >
                  <Trans>Заповніть виділені поля</Trans>
                </p>
              )}
              {/* What was sent cannot be edited while it is on its way; its contrast stays. */}
              <fieldset
                disabled={isSending}
                className="min-w-0 space-y-6 pb-2 [&_:disabled]:opacity-100"
              >
                {!singleKind && (
                  <KindPicker
                    availableTypes={availableTypes}
                    type={type}
                    onSelectType={handleSelectType}
                    isAdmin={isAdmin}
                  />
                )}

                <AmountCurrencyInput
                  variant="hero"
                  amount={amount}
                  currency={effectiveCurrency}
                  onAmountChange={(v) => patch({ amount: v })}
                  onAmountBlur={() => amount !== '' && showFieldError('amount')}
                  // A USDT project locks the selector, so no change reaches here for it.
                  onCurrencyChange={(v) => {
                    patch({ currency: v })
                    clearFieldError('receipt')
                  }}
                  disableCurrency={isUsdtLocked}
                  error={fieldErrors.amount}
                  errorTestId="create-transaction-error-amount"
                  rateDay={txDate}
                />
                {needsRate && currency !== 'USD' && rateDateNote && (
                  <p
                    className="text-center text-[13px] text-muted-foreground sm:text-left"
                    data-testid="create-transaction-rate-date-note"
                  >
                    {rateDateNote}
                  </p>
                )}

                {showReceipt && (
                  <ReceiptBlock
                    receipt={receipt}
                    onChange={(next) => {
                      patch({ receipt: next })
                      clearFieldError('receipt')
                    }}
                    isExplorerOnly={isExplorerOnly}
                    finePointer={finePointer}
                    error={fieldErrors.receipt}
                  />
                )}

                {peopleLoadFailed && (
                  <CashPartiesLoadError
                    testId="create-lists-load-error"
                    message={<Trans>Не вдалося завантажити списки для форми</Trans>}
                    retrying={usersQuery.isFetching}
                    onRetry={() => void usersQuery.refetch()}
                  />
                )}
                <DetailsCard
                  txDate={txDate}
                  setTxDate={(v) => {
                    clearFieldError('backdateReason')
                    patch({ txDate: v })
                  }}
                  dateError={
                    draft?.phase === 'failed' && draft.form.txDate === txDate
                      ? dateRefusal(draft.error)
                      : undefined
                  }
                  dateReason={
                    needsBackdateReason && (
                      <BackdateReasonField
                        idPrefix="create-transaction"
                        look="sheet"
                        value={form.backdateReason}
                        onChange={(v) => patch({ backdateReason: v })}
                        error={fieldErrors.backdateReason}
                      />
                    )
                  }
                  notes={notes}
                  setNotes={(v) => patch({ notes: v })}
                >
                  <ProjectSelectSection
                    type={type}
                    projectId={projectId}
                    fieldErrors={fieldErrors}
                    adminProjects={adminProjects}
                    dropProjects={dropProjects}
                    myProjects={myProjects}
                    projects={projects}
                    isManager={isManager}
                    // Stryker disable next-line OptionalChaining: user is always defined once this dialog renders (gated by the authenticated route it lives on) — `?.` is a defensive no-op here, not an observable branch; same reasoning as the identical `user?.id` suppressions on the project pools above.
                    userId={user?.id}
                    onProjectChange={handleProjectChange}
                    projectsLoaded={projectsQuery.data !== undefined}
                    projectsLoadFailed={projectsLoadFailed}
                    projectsRetrying={projectsQuery.isFetching}
                    onRetryProjects={() => {
                      void projectsQuery.refetch()
                      if (archivedLoadFailed) void archivedQuery.refetch()
                    }}
                    archivedLoadFailed={archivedLoadFailed}
                    archivedRetrying={archivedQuery.isFetching}
                    onRetryArchived={() => void archivedQuery.refetch()}
                    expenseScope={form.expenseScope}
                  />
                </DetailsCard>

                {/* D-INCOME + D2 override (owner decision 2026-12-15): a MANAGER picks himself or an ADMIN
              on every project, USDT included. No role guard: only ADMIN and MANAGER have ADMIN_INCOME
              in `availableTypes`. */}
                {type === 'ADMIN_INCOME' && (
                  <AdminIncomeReceiverField
                    receiverId={receiverId}
                    setReceiverId={(v) => patch({ receiverId: v })}
                    clearFieldError={clearFieldError}
                    fieldErrors={fieldErrors}
                    adminUsers={adminUsers}
                    projectManager={projectManager}
                    isSelectedProjectUsdt={isSelectedProjectUsdt}
                    {...(isManager && {
                      managerParties,
                      managerPartiesLoadFailed,
                      managerPartiesRetrying: cashParties.isFetching,
                      onRetryManagerParties: retryManagerParties,
                    })}
                  />
                )}
                {showObligationBanner && (
                  <ObligationPreviewBanner
                    obligationPreviews={obligationPreviews}
                    hasPositiveAmount={hasPositiveAmount}
                    fmtUsdt={fmtUsdt}
                  />
                )}

                {type === 'EXPENSE' && (
                  <>
                    <ExpenseScopeFields
                      expenseScope={form.expenseScope}
                      setExpenseScope={(v) => patch({ expenseScope: v })}
                      expenseCategory={form.expenseCategory}
                      setExpenseCategory={(v) => patch({ expenseCategory: v })}
                      payerId={form.payerId}
                      setPayerId={(v) => patch({ payerId: v })}
                      receiverId={receiverId}
                      setReceiverId={(v) => patch({ receiverId: v })}
                      clearFieldError={clearFieldError}
                      fieldErrors={fieldErrors}
                      managers={managerUsers}
                      isManager={isManager}
                      managerParties={managerParties}
                      managerPartiesLoadFailed={managerPartiesLoadFailed}
                      managerPartiesRetrying={cashParties.isFetching}
                      onRetryManagerParties={retryManagerParties}
                    />
                    <ExpenseCategoryField
                      category={category}
                      setCategory={(v) => patch({ category: v })}
                      error={fieldErrors.category}
                    />
                  </>
                )}

                {/* SR-795-M-1 / owner decision D-3: what this receiver/month already
              carries, read before the operator submits. Several parts per month
              are legal, so the server cannot refuse a second one — seeing the
              first is what keeps an accidental one from being entered. */}
                {type === 'SALARY' && (
                  <>
                    <SalaryFields
                      receiverId={receiverId}
                      setReceiverId={(v) => patch({ receiverId: v })}
                      clearFieldError={clearFieldError}
                      fieldErrors={fieldErrors}
                      salaryTargets={salaryTargets}
                      salaryTargetsLoadFailed={salaryRecipientsLoadFailed}
                      salaryTargetsRetrying={salaryRecipients.isFetching}
                      onRetrySalaryTargets={() => void salaryRecipients.refetch()}
                      salaryMonth={salaryMonth}
                      setSalaryMonth={(v) => patch({ salaryMonth: v })}
                      minMonth={isManager ? MANAGER_FIRST_WRITABLE_MONTH : undefined}
                    />
                    <ExistingSalaryParts receiverId={receiverId} salaryMonth={salaryMonth} />
                    <p className="text-[13px] text-muted-foreground">
                      <Trans>Чек для зарплати додається під час виплати.</Trans>
                    </p>
                  </>
                )}

                {/* §7: the balance is a warning, never a block. */}
                {type === 'MANAGER_PAYOUT' && (
                  <>
                    <ManagerPayoutReceiverField
                      receiverId={receiverId}
                      setReceiverId={(v) => patch({ receiverId: v })}
                      clearFieldError={clearFieldError}
                      fieldErrors={fieldErrors}
                      managers={managerUsers}
                    />
                    <ManagerPayoutBalanceWarning
                      receiver={managerUsers.find((u) => u.id === receiverId)}
                    />
                  </>
                )}

                {type === 'DROP_INCOME' && (
                  <p className="text-[13px] text-muted-foreground">
                    <Trans>Дохід очікуватиме валідації</Trans>
                  </p>
                )}
              </fieldset>
            </>
          )}
        </div>
      </ResponsiveSheet>
      <DirtyCloseConfirm
        open={open && (leaving !== null || blocker.status === 'blocked')}
        amount={typedAmount}
        hasReceipt={hasReceipt}
        onStay={() => {
          blocker.reset?.()
          setLeaving(null)
        }}
        onLeave={() => {
          // Nothing was sent, so its file is not uploaded either.
          dropReceiptUpload(receipt)
          // The closed form lets the navigation go on (`useLeaveGuard`).
          if (leaving) leaving.next()
          else onClose()
        }}
      />
      {draft && (
        <DiscardDraftConfirm
          open={open && isDiscarding}
          draft={draft}
          onKeep={() => setDiscarding(false)}
          onDiscard={() => {
            dropReceiptUpload(receipt)
            discardDraft(draft.id)
            onClose()
          }}
        />
      )}
    </div>
  )
}

const SHEET = '[data-testid="create-transaction-dialog"]'
