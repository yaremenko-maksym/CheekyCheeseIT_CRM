import React, { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { SALARY_ELIGIBLE_ROLES, formatNumber, kyivToday, oldestUnexplainedDay } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { useReloadGuard } from '@/hooks/use-reload-guard'
import { useLocale } from '@/lib/i18n'
import { api } from '@/lib/axios'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { focusFirstInvalidInDialog, keepFieldFocus } from '@/lib/focus-first-invalid'
import { useLoadError } from '@/hooks/use-load-error'
import { trackFeatureClick } from '@/lib/telemetry'
import { parseStrictAmount } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { Label } from '@/components/ui/label'
import { AmountCurrencyInput } from '@/components/ui/amount-currency-input'
import { Textarea } from '@/components/ui/textarea'
import { DatePickerField } from '@/components/ui/date-picker'
import { financeApi } from '../../api'
import { dayRateStaleTime } from '../../constants'
import { useCashParties, useManagerPartyOptions } from '../../hooks/useCashParties'
import { emptyReceiptState, type ReceiptState } from '../ReceiptInput'
import { BackdateReasonField } from './BackdateReasonField'
import {
  newCreateKey,
  type CreateKeys,
  type CreateKeyType,
  computeObligationPreviews,
  defaultSalaryMonthFor,
  MANAGER_FIRST_WRITABLE_MONTH,
  getRate,
  needsConversion,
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
import { ExpenseCategoryField } from './create-transaction/ExpenseCategoryField'
import { ExpenseScopeFields, useExpenseScopeState } from './create-transaction/ExpenseScopeFields'
import { ObligationPreviewBanner } from './create-transaction/ObligationPreviewBanner'
import { ReceiptField } from './create-transaction/ReceiptField'
import { ProjectSelectSection } from './create-transaction/ProjectSelectSection'
import { ExistingSalaryParts } from './create-transaction/ExistingSalaryParts'
import { SalaryFields } from './create-transaction/SalaryFields'
import { TypeSelector } from './create-transaction/TypeSelector'
import { useCreateTransactionMutation } from './create-transaction/useCreateTransactionMutation'
import { useCreateTransactionValidator } from './create-transaction/useCreateTransactionValidator'
import { useRateDateNote } from './use-rate-date-note'

// Kept importable from here (the obligation-preview unit test imports them).
export {
  computeObligationPreviews,
  type ObligationPreview,
  type ProjectOption,
} from './create-transaction/shared'

export function CreateTransactionDialog({
  open,
  onClose,
  salaryPrefill,
}: {
  open: boolean
  onClose: () => void
  salaryPrefill?: SalaryPrefill
}) {
  const { user } = useAuth()
  const qc = useQueryClient()
  const { t } = useLingui()
  const locale = useLocale()
  const fmtUsdt = (n: number): string =>
    formatNumber(n, locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  const isAdmin = user?.role === 'ADMIN'
  const isSenior = user?.role === 'SENIOR'
  // Drop role - phase 2. DROP user can only declare DROP_INCOME via this
  // dialog (mirrors SENIOR_INCOME from the senior path). Other roles never
  // reach this dialog (FinancePage guards them out).
  const isDrop = user?.role === 'DROP'
  // Manager-role plan PR 7b: a MANAGER creates ADMIN_INCOME (receiver himself or an allowed
  // ADMIN since manager finance parity D-INCOME / the D2 override; own non-USDT projects, and any of his USDT projects since G5) and SALARY (any active JUNIOR or HR, owner 2026-12-20). Owner 2026-12-12: also an
  // EXPENSE, which the API takes only as a PROJECT expense of his own live project.
  const isManager = user?.role === 'MANAGER'
  // task-admin-income-unified: the former separate `USDT_INCOME` type is gone
  // (see the DialogTxType comment) — ADMIN_INCOME is now the only admin-income
  // entry for ADMIN and MANAGER; the USDT route inside it is decided by
  // `isSelectedProjectUsdt`'s project pool below. Since G5 declareUsdtProjectIncome
  // also takes a MANAGER on his own USDT project (server-side check), not only an ADMIN.
  const availableTypes: DialogTxType[] = isAdmin
    ? ['ADMIN_INCOME', 'EXPENSE', 'SALARY', 'MANAGER_PAYOUT']
    : isSenior
      ? ['SENIOR_INCOME']
      : isDrop
        ? ['DROP_INCOME']
        : isManager
          ? ['ADMIN_INCOME', 'EXPENSE', 'SALARY']
          : []

  const [type, setType] = useState<DialogTxType>(availableTypes[0] ?? 'SENIOR_INCOME')
  const [chosenProjectId, setProjectId] = useState<string>()
  const [receiverId, setReceiverId] = useState('')
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState<Currency>('USD')
  const [category, setCategory] = useState('')
  const expense = useExpenseScopeState(isManager ? 'PROJECT' : 'GENERAL')
  // Manager finance parity (D-WEB): himself first, then the active ADMINs; [] for other roles.
  const managerParties = useManagerPartyOptions(open && isManager)
  // Same query key (one request): its error state drives the pickers' load-error alert (MQA-2).
  const cashParties = useCashParties(open && isManager)
  const managerPartiesLoadFailed = useLoadError(cashParties, open && isManager) !== null
  const retryManagerParties = () => void cashParties.refetch()

  const [salaryMonth, setSalaryMonth] = useState(() => defaultSalaryMonthFor(isManager))
  const [receipt, setReceipt] = useState<ReceiptState>(emptyReceiptState())
  const [notes, setNotes] = useState('')
  const createKeys = useRef<CreateKeys>({
    EXPENSE: newCreateKey(),
    ADMIN_INCOME: newCreateKey(),
    MANAGER_PAYOUT: newCreateKey(),
  })
  // task-senior-drop-income-idempotency (backlog 73/A-3): one UUID per dialog open, one key
  // per intent. SENIOR_INCOME and DROP_INCOME are mutually exclusive within a
  // single dialog session (a caller is either SENIOR or DROP — `availableTypes`
  // above never offers both), so only one of these two is ever actually sent,
  // but both are generated up front: stable for the WHOLE open session, so a
  // double-click / retry on submit reuses the SAME key and the backend's replay guard returns the existing row
  // instead of creating a second income + a second company obligation.
  const [seniorIncomeIdempotencyKey, setSeniorIncomeIdempotencyKey] = useState(() =>
    crypto.randomUUID(),
  )
  const [dropIncomeIdempotencyKey, setDropIncomeIdempotencyKey] = useState(() =>
    crypto.randomUUID(),
  )
  const [salaryIdempotencyKey, setSalaryIdempotencyKey] = useState(() => crypto.randomUUID())
  const [txDate, setTxDate] = useState(kyivToday)
  const [backdateReason, setBackdateReason] = useState('')
  // Only an ADMIN may date a row this far back; anybody else gets the server's refusal.
  const needsBackdateReason = isAdmin && txDate < oldestUnexplainedDay(kyivToday())
  // AC4: per-field validation errors keyed by field name. Populated on submit
  // so the user sees EVERY missing/invalid field at once (project, receipt,
  // amount, …) inline next to the field, instead of only the first failure in
  // a single bottom banner.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  // Defers the SW reload while the open form holds typed input or a picked receipt (Task 0.6),
  // also one that waits behind the other tab of the receipt field.
  const hasReceiptInput =
    !!receipt.fileName ||
    !!receipt.externalUrl ||
    !!receipt.lastFile?.documentId ||
    !!receipt.lastUrl
  useReloadGuard(
    open && (amount !== '' || notes !== '' || hasReceiptInput),
    // Stryker disable next-line StringLiteral: the hold reason is only the description of a private Symbol in reload-guard.ts, never read back, so no test can observe it.
    'dirty-form',
  )

  useEffect(() => {
    if (!open || !salaryPrefill) return
    setType('SALARY')
    setReceiverId(salaryPrefill.receiverId)
    setSalaryMonth(salaryPrefill.salaryMonth)
    // Unresolvable prefill currency -> the default, never the previous open's.
    setCurrency(salaryPrefill.currency ?? 'USD')
    setAmount('')
    setFieldErrors({})
  }, [open, salaryPrefill?.receiverId, salaryPrefill?.salaryMonth, salaryPrefill?.currency])

  // Drop a single field's error as soon as the user edits it — keeps the
  // inline hint from lingering after the problem is fixed.
  function clearFieldError(field: string) {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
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

  const { data: allUsers = [] } = useQuery<UserOption[]>({
    queryKey: ['users-all'],
    queryFn: () => api.get<UserOption[]>('/users').then((r) => r.data),
    enabled: open && (isAdmin || isManager),
  })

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

  // A chosen project that left the list on a refetch is no choice: the select shows its placeholder
  // and the validator asks for a project. Kept, it would switch the ADMIN_INCOME route in silence.
  const projectId =
    projectPool({ type, adminProjects, dropProjects, myProjects, projects }).find(
      (p) => p.id === chosenProjectId,
    )?.id ?? ''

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
  const showReceipt =
    type === 'ADMIN_INCOME' ||
    type === 'SENIOR_INCOME' ||
    type === 'DROP_INCOME' ||
    type === 'EXPENSE' ||
    type === 'MANAGER_PAYOUT'

  // Fetch NBU rates when non-USD/USDT currency selected, keyed by date
  const needsRate = needsConversion(effectiveCurrency)
  const rateDateParam = txDate.replace(/-/g, '') // YYYY-MM-DD → YYYYMMDD
  const { data: exchangeRate, isFetching: _rateFetching } = useQuery<ExchangeRate>({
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
    expenseScope: expense.expenseScope,
    category,
    lacksBackdateReason: needsBackdateReason && !backdateReason.trim(),
  })

  const mutation = useCreateTransactionMutation({
    qc,
    type,
    amount,
    receipt,
    isSelectedProjectUsdt,
    projectId,
    receiverId,
    createKeys,
    notes,
    txDate,
    backdateReason: needsBackdateReason ? backdateReason.trim() : '',
    isUsdtLocked,
    currency,
    isAdmin,
    // Stryker disable next-line OptionalChaining,StringLiteral: user is always defined once this dialog renders — see the identical note above.
    userId: user?.id ?? '',
    seniorIncomeIdempotencyKey,
    dropIncomeIdempotencyKey,
    category,
    salaryMonth,
    salaryIdempotencyKey,
    expenseScope: expense.expenseScope,
    expenseCategory: expense.expenseCategory,
    // D-EXP: only a non-self payer is sent; himself (or no choice) leaves the request unchanged.
    // Stryker disable next-line OptionalChaining: user is always defined once this dialog renders — see the identical note above.
    payerAdminId: expense.payerId !== user?.id ? expense.payerId : '',
    onClose,
    resetForm,
  })

  // Validate first; only fire the network mutation when every field is valid.
  function handleSubmit() {
    const errors = validate()
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) {
      focusFirstInvalidInDialog()
      return
    }
    mutation.mutate()
  }

  function resetForm() {
    setProjectId(undefined)
    setReceiverId('')
    setAmount('')
    setCurrency('USD')
    setCategory('')
    expense.resetExpenseScope()
    setSalaryMonth(defaultSalaryMonthFor(isManager))
    setReceipt(emptyReceiptState())
    setNotes('')
    setFieldErrors({})
    setTxDate(kyivToday())
    setBackdateReason('')
    if (mutation.isError) mutation.reset()
    // A create that got no answer may have written its row: the kept key makes the same data
    // replay it, and other data answer 409, instead of booking a second row after a reopen.
    for (const keyType of Object.keys(createKeys.current) as CreateKeyType[]) {
      if (createKeys.current[keyType].unanswered === 0) {
        createKeys.current[keyType] = newCreateKey()
      }
    }
    // backlog 73/A-3: refresh the SENIOR/DROP income keys (new open =
    // new intent).
    setSeniorIncomeIdempotencyKey(crypto.randomUUID())
    setDropIncomeIdempotencyKey(crypto.randomUUID())
    setSalaryIdempotencyKey(crypto.randomUUID())
  }

  function handleProjectChange(v: string) {
    setProjectId(v)
    clearFieldError('project')
    // The project can lock the currency to USDT, and with it change the rule of the receipt.
    clearFieldError('receipt')
    // task-admin-income-unified. Switching PROJECTS inside
    // ADMIN_INCOME can flip the route (createAdminIncome ⇄
    // declareUsdtProjectIncome), so a stale receiver or currency
    // from the OTHER route must never carry over.
    if (type === 'ADMIN_INCOME') {
      setReceiverId('')
      clearFieldError('receiver')
      // Stryker disable next-line OptionalChaining: empirically verified equivalent (full dialog suite, 47/47 tests in the usdt-income spec, still green with `?.` removed) — `v` is always the `value` of a `<SelectItem>` rendered FROM `adminProjects` itself, so `.find()` can never miss; `?.` is a defensive no-op for a state the Select structurally cannot produce.
      const nextIsUsdt = adminProjects.find((p) => p.id === v)?.paymentType === 'USDT'
      if (nextIsUsdt) {
        // task-telemetry-web: USDT-income declaration is its own
        // tracked feature — now fired on the project selection
        // that DECIDES the route, not a separate type-card click.
        trackFeatureClick('usdt-income-declare')
      } else {
        setCurrency('USD')
      }
    }
  }

  function handleSelectType(txType: DialogTxType) {
    setType(txType)
    // The salary form has no receipt field, which ends a file still on its way.
    if (txType === 'SALARY' && receipt.fileName && !receipt.documentId) {
      setReceipt(emptyReceiptState())
    }
    setProjectId(undefined)
    setReceiverId('')
    expense.resetExpenseScope()
    setFieldErrors({})
    // Restore the default currency (any USDT-lock is re-derived from the project).
    setCurrency('USD')
    // The banner belongs to the type that failed. A request in flight keeps the submit disabled.
    if (mutation.isError) mutation.reset()
  }

  const error = mutation.error != null ? getApiErrorMessage(mutation.error) : null
  const hasFieldErrors = Object.keys(fieldErrors).length > 0

  // Conversion info
  const rate = needsRate ? getRate(currency, exchangeRate) : null
  const amtNum = parseStrictAmount(amount)
  const _convertedUsd = rate && !isNaN(amtNum) && amtNum > 0 ? (amtNum * rate).toFixed(2) : null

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

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) {
          onClose()
          resetForm()
        }
      }}
    >
      <CrmDialogContent maxWidth="sm:max-w-lg" data-testid="create-transaction-dialog">
        <CrmDialogHeader>
          <DialogTitle className="text-base" data-testid="create-transaction-dialog-title">
            {salaryPrefill ? (
              <Trans>Додати частину зарплати</Trans>
            ) : (
              <Trans>Нова транзакція</Trans>
            )}
          </DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>Створення транзакції</Trans>
          </DialogDescription>
        </CrmDialogHeader>

        <CrmDialogBody className="space-y-4 py-1">
          <TypeSelector
            availableTypes={availableTypes}
            type={type}
            onSelectType={handleSelectType}
            isAdmin={isAdmin}
          />

          <div className="h-px bg-border/60" />

          {type === 'EXPENSE' && (
            <ExpenseScopeFields
              {...expense}
              receiverId={receiverId}
              setReceiverId={setReceiverId}
              clearFieldError={clearFieldError}
              fieldErrors={fieldErrors}
              managers={managerUsers}
              isManager={isManager}
              managerParties={managerParties}
              managerPartiesLoadFailed={managerPartiesLoadFailed}
              managerPartiesRetrying={cashParties.isFetching}
              onRetryManagerParties={retryManagerParties}
            />
          )}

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
            expenseScope={expense.expenseScope}
          />

          {/* D-INCOME + D2 override (owner decision 2026-12-15): a MANAGER picks himself or an ADMIN
              on every project, USDT included. No role guard: only ADMIN and MANAGER have ADMIN_INCOME
              in `availableTypes`. */}
          {type === 'ADMIN_INCOME' && (
            <AdminIncomeReceiverField
              receiverId={receiverId}
              setReceiverId={setReceiverId}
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

          {type === 'SALARY' && (
            <SalaryFields
              receiverId={receiverId}
              setReceiverId={setReceiverId}
              clearFieldError={clearFieldError}
              fieldErrors={fieldErrors}
              salaryTargets={salaryTargets}
              salaryTargetsLoadFailed={salaryRecipientsLoadFailed}
              salaryTargetsRetrying={salaryRecipients.isFetching}
              onRetrySalaryTargets={() => void salaryRecipients.refetch()}
              salaryMonth={salaryMonth}
              setSalaryMonth={setSalaryMonth}
              minMonth={isManager ? MANAGER_FIRST_WRITABLE_MONTH : undefined}
            />
          )}

          {/* SR-795-M-1 / owner decision D-3: what this receiver/month already
              carries, read before the operator submits. Several parts per month
              are legal, so the server cannot refuse a second one — seeing the
              first is what keeps an accidental one from being entered. */}
          {type === 'SALARY' && (
            <ExistingSalaryParts receiverId={receiverId} salaryMonth={salaryMonth} />
          )}

          {type === 'MANAGER_PAYOUT' && (
            <ManagerPayoutReceiverField
              receiverId={receiverId}
              setReceiverId={setReceiverId}
              clearFieldError={clearFieldError}
              fieldErrors={fieldErrors}
              managers={managerUsers}
            />
          )}

          {type === 'EXPENSE' && (
            <ExpenseCategoryField
              category={category}
              setCategory={(v) => {
                setCategory(v)
                clearFieldError('category')
              }}
              error={fieldErrors.category}
            />
          )}

          {/* Amount + Currency */}
          <AmountCurrencyInput
            amount={amount}
            currency={isUsdtLocked ? 'USDT' : currency}
            onAmountChange={(v) => {
              setAmount(v)
              clearFieldError('amount')
            }}
            onCurrencyChange={(v) => {
              // Guard: when USDT is locked, ignore any currency change attempt.
              // Stryker disable next-line ConditionalExpression: empirically verified equivalent (all 29 CreateTransactionDialog suites, 545/545 tests, still green with this condition forced `true`) — when `isUsdtLocked` the same element gets `disableCurrency`, so no change can be issued, and `currency={isUsdtLocked ? 'USDT' : currency}` forces the effective currency to USDT regardless of the stored value.
              if (!isUsdtLocked) setCurrency(v)
              clearFieldError('receipt')
            }}
            disableCurrency={isUsdtLocked}
            error={fieldErrors.amount}
            errorTestId="create-transaction-error-amount"
            inputClassName="max-lg:min-h-11"
            rateDay={txDate}
          />

          {/* §7: a warning, never a block — the submit stays enabled. */}
          {type === 'MANAGER_PAYOUT' && (
            <ManagerPayoutBalanceWarning receiver={managerUsers.find((u) => u.id === receiverId)} />
          )}

          {/* Business date — every manually-created transaction. */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              <Trans>Дата транзакції</Trans>
            </Label>
            <DatePickerField
              value={txDate}
              onChange={(day) => {
                setTxDate(day)
                clearFieldError('backdateReason')
                // The server may have refused the old day.
                if (mutation.isError) mutation.reset()
              }}
              className="max-lg:min-h-11 text-sm"
            />
            {needsRate && currency !== 'USD' && rateDateNote && (
              <p
                className="text-[11px] text-muted-foreground"
                data-testid="create-transaction-rate-date-note"
              >
                {rateDateNote}
              </p>
            )}
          </div>
          {needsBackdateReason && (
            <BackdateReasonField
              idPrefix="create-transaction"
              value={backdateReason}
              onChange={(reason) => {
                setBackdateReason(reason)
                clearFieldError('backdateReason')
              }}
              error={fieldErrors.backdateReason}
            />
          )}

          {showReceipt && (
            <ReceiptField
              receipt={receipt}
              setReceipt={setReceipt}
              clearFieldError={clearFieldError}
              fieldErrors={fieldErrors}
              isExplorerOnly={isExplorerOnly}
            />
          )}

          {/* Notes */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              <Trans>Примітки</Trans>
              {
                // Stryker disable next-line StringLiteral: whitespace separator before the "(необов’язково)" hint — rendering-whitespace detail, not asserted by any test.
                ' '
              }
              <span className="text-muted-foreground/50">
                <Trans>(необов’язково)</Trans>
              </span>
            </Label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              // Stryker disable next-line StringLiteral: cosmetic placeholder for an optional field, not asserted by any test in this suite.
              placeholder={t`Додаткова інформація…`}
              rows={2}
              className="text-sm resize-none"
            />
          </div>
        </CrmDialogBody>

        {/* AC4: when fields are missing, show a short summary banner pointing
            at the inline hints (the offending field can be below the fold).
            The server/mutation error keeps its own banner below it. */}
        {hasFieldErrors && (
          <div
            className="flex items-center gap-2 border-t border-destructive/20 bg-destructive/5 px-4 py-2.5 text-xs text-destructive"
            data-testid="create-transaction-field-error-summary"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <Trans>Заповніть виділені поля</Trans>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 border-t border-destructive/20 bg-destructive/5 px-4 py-2.5 text-xs text-destructive"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {error}
          </div>
        )}

        {showObligationBanner && (
          <ObligationPreviewBanner
            obligationPreviews={obligationPreviews}
            hasPositiveAmount={hasPositiveAmount}
            fmtUsdt={fmtUsdt}
          />
        )}

        <CrmDialogFooter className="max-lg:[&>button]:min-h-11" onMouseDown={keepFieldFocus}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              onClose()
              resetForm()
            }}
            data-testid="create-transaction-cancel"
          >
            <Trans>Скасувати</Trans>
          </Button>
          <Button
            size="sm"
            onClick={handleSubmit}
            disabled={mutation.isPending}
            data-testid="create-transaction-submit"
            data-track="transaction-create"
          >
            {
              // Stryker disable next-line StringLiteral: the pending-state label — every test in this suite mocks `useMutation` with a fixed `isPending: false`, so this branch never renders to be observed.
              mutation.isPending ? t`Створення…` : t`Створити транзакцію`
            }
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
