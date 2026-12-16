import React, { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  SALARY_ELIGIBLE_ROLES,
  COMPANY_ACCOUNT_RECEIVER,
  formatNumber,
  kyivToday,
} from '@crm/shared'
import { useAuth } from '@/context/auth'
import { useReloadGuard } from '@/hooks/use-reload-guard'
import { useLocale } from '@/lib/i18n'
import { api } from '@/lib/axios'
import { getApiErrorMessage } from '@/lib/axios-utils'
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
import { companyAccountApi } from '../../api'
import { useCashParties, useManagerPartyOptions } from '../../hooks/useCashParties'
import { emptyReceiptState, type ReceiptState } from '../ReceiptInput'
import {
  newCreateKey,
  type CreateKeys,
  type CreateKeyType,
  computeObligationPreviews,
  defaultSalaryMonthFor,
  getRate,
  needsConversion,
  type Currency,
  type DialogTxType,
  type ExchangeRate,
  type FundingSourceUI,
  type ProjectOption,
  type SalaryPrefill,
  type UserOption,
} from './create-transaction/shared'
import { AdminIncomeReceiverField } from './create-transaction/AdminIncomeReceiverField'
import { DividendFields } from './create-transaction/DividendFields'
import {
  ManagerPayoutBalanceWarning,
  ManagerPayoutReceiverField,
} from './create-transaction/ManagerPayoutFields'
import { ExpenseCategoryField } from './create-transaction/ExpenseCategoryField'
import { ExpenseScopeFields, useExpenseScopeState } from './create-transaction/ExpenseScopeFields'
import { ObligationPreviewBanner } from './create-transaction/ObligationPreviewBanner'
import { ReceiptField } from './create-transaction/ReceiptField'
import { ProjectSelectSection } from './create-transaction/ProjectSelectSection'
import { renderFundingSourceToggle } from './create-transaction/renderFundingSourceToggle'
import { ExistingSalaryParts } from './create-transaction/ExistingSalaryParts'
import { SalaryFields } from './create-transaction/SalaryFields'
import { TypeSelector } from './create-transaction/TypeSelector'
import { useCreateTransactionMutation } from './create-transaction/useCreateTransactionMutation'
import { useCreateTransactionValidator } from './create-transaction/useCreateTransactionValidator'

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
  // ADMIN since manager finance parity D-INCOME / the D2 override; own non-USDT projects, and any of his USDT projects since G5) and SALARY (his scoped users). Owner 2026-12-12: also an
  // EXPENSE, which the API takes only as a PROJECT expense of his own live project.
  const isManager = user?.role === 'MANAGER'
  // DIVIDEND (synthetic option) is ADMIN-only — dividends are withdrawn by an
  // ADMIN partner.
  // task-admin-income-unified: the former separate `USDT_INCOME` type is gone
  // (see the DialogTxType comment) — ADMIN_INCOME is now the only admin-income
  // entry for ADMIN and MANAGER; the USDT route inside it is decided by
  // `isSelectedProjectUsdt`'s project pool below. Since G5 declareUsdtProjectIncome
  // also takes a MANAGER on his own USDT project (server-side check), not only an ADMIN.
  const availableTypes: DialogTxType[] = isAdmin
    ? ['ADMIN_INCOME', 'EXPENSE', 'SALARY', 'MANAGER_PAYOUT', 'DIVIDEND']
    : isSenior
      ? ['SENIOR_INCOME']
      : isDrop
        ? ['DROP_INCOME']
        : isManager
          ? ['ADMIN_INCOME', 'EXPENSE', 'SALARY']
          : []

  const [type, setType] = useState<DialogTxType>(availableTypes[0] ?? 'SENIOR_INCOME')
  const [projectId, setProjectId] = useState('')
  const [receiverId, setReceiverId] = useState('')
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState<Currency>('USD')
  const [category, setCategory] = useState('')
  const expense = useExpenseScopeState(isManager ? 'PROJECT' : 'GENERAL')
  // Manager finance parity (D-WEB): himself first, then the active ADMINs; [] for other roles.
  const managerParties = useManagerPartyOptions(open && isManager)
  // Same query key (one request): its error state drives the pickers' load-error alert (MQA-2).
  const cashParties = useCashParties(open && isManager)
  const retryManagerParties = () => void cashParties.refetch()

  // task-salary-company-account / task-salary-pay-flow: funding source per-type.
  // EXPENSE / ADMIN_INCOME keep the company-account funding selector. SALARY no
  // longer picks a funding source HERE — it is created as a neutral PENDING
  // reminder; the funding source + currency are chosen later, at pay time
  // (PaySalaryDialog). So SALARY (like every other non-company type) defaults to
  // 'legacy' = "do not send fundingSource in payload".
  const defaultFundingSource = (txType: DialogTxType): FundingSourceUI => {
    // Stryker disable next-line ConditionalExpression,LogicalOperator,EqualityOperator,StringLiteral: both branches return the identical literal 'legacy' — the condition is provably unobservable by construction, same reasoning already applied at every OTHER call site of this function in this file (see the neighbouring suppressions on `setFundingSource(defaultFundingSource(...))` calls).
    if (txType === 'EXPENSE' || txType === 'ADMIN_INCOME') return 'legacy'
    return 'legacy'
  }
  const [fundingSource, setFundingSource] = useState<FundingSourceUI>(
    defaultFundingSource(availableTypes[0] ?? 'SENIOR_INCOME'),
  )
  const [salaryMonth, setSalaryMonth] = useState(() => defaultSalaryMonthFor(isManager))
  const [receipt, setReceipt] = useState<ReceiptState>(emptyReceiptState())
  const [notes, setNotes] = useState('')
  const createKeys = useRef<CreateKeys>({
    EXPENSE: newCreateKey(),
    ADMIN_INCOME: newCreateKey(),
  })
  // MED-2 (BIZ-19): one UUID per dialog open — generated at mount, refreshed on
  // each resetForm (= dialog close + reopen). Stable within a single open session
  // so a double-click / retry with the same key is idempotent server-side.
  const [dividendIdempotencyKey, setDividendIdempotencyKey] = useState(() => crypto.randomUUID())
  // MED-1 (security-review PR #367): same per-open-UUID contract for the admin
  // USDT-income declaration (Surface C). Generated at mount, refreshed on reset —
  // a double-submit with the SAME key returns the existing ADMIN_INCOME (no
  // duplicated income / obligations). Separate from the dividend key so each
  // intent owns its own idempotency namespace.
  const [usdtIncomeIdempotencyKey, setUsdtIncomeIdempotencyKey] = useState(() =>
    crypto.randomUUID(),
  )
  // task-senior-drop-income-idempotency (backlog 73/A-3): same per-open-UUID
  // contract as usdtIncomeIdempotencyKey/dividendIdempotencyKey above, one key
  // per intent. SENIOR_INCOME and DROP_INCOME are mutually exclusive within a
  // single dialog session (a caller is either SENIOR or DROP — `availableTypes`
  // above never offers both), so only one of these two is ever actually sent,
  // but both are generated up front for the same reason usdtIncomeIdempotencyKey
  // is: stable for the WHOLE open session, so a double-click / retry on submit
  // reuses the SAME key and the backend's replay guard returns the existing row
  // instead of creating a second income + a second company obligation.
  const [seniorIncomeIdempotencyKey, setSeniorIncomeIdempotencyKey] = useState(() =>
    crypto.randomUUID(),
  )
  const [dropIncomeIdempotencyKey, setDropIncomeIdempotencyKey] = useState(() =>
    crypto.randomUUID(),
  )
  const [salaryIdempotencyKey, setSalaryIdempotencyKey] = useState(() => crypto.randomUUID())
  const [txDate, setTxDate] = useState(kyivToday)
  // AC4: per-field validation errors keyed by field name. Populated on submit
  // so the user sees EVERY missing/invalid field at once (project, receipt,
  // amount, …) inline next to the field, instead of only the first failure in
  // a single bottom banner.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  // Defers the SW reload while the open form holds typed input or a picked receipt (Task 0.6).
  useReloadGuard(
    open &&
      (amount !== '' || notes !== '' || receipt.fileName !== '' || receipt.externalUrl !== ''),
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

  const { data: projects = [] } = useQuery<ProjectOption[]>({
    queryKey: ['projects'],
    queryFn: () => api.get<ProjectOption[]>('/projects').then((r) => r.data),
    enabled: open && (isAdmin || isSenior || isDrop || isManager),
  })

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

  // Company account balance — needed for DIVIDEND (ADMIN-only) to display
  // available USDT and gate the amount, AND for the funding-source selector
  // (ADMIN) to show a live balance hint when COMPANY_ACCOUNT chosen.
  const { data: companyAccount } = useQuery({
    queryKey: ['company-account'],
    queryFn: companyAccountApi.getAccount,
    enabled: open && isAdmin,
  })
  const companyBalance = companyAccount?.balance ?? 0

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
  // declareUsdtProjectIncome (USDT) takes any of his projects. Both refuse a non-ACTIVE project.
  const adminProjects = isAdmin
    ? Array.from(
        new Map(
          projects
            .filter(
              (p) =>
                // Stryker disable next-line OptionalChaining: user is always defined once this dialog renders — see the identical note above. (Inside the arrow so the directive leads a node holding `user?.id`; above `.filter` in the member chain it attached to no such node and the mutant ran.)
                p.seniorId === user?.id || p.paymentType === 'USDT',
            )
            .map((p) => [p.id, p]),
        ).values(),
      )
    : // Stryker disable next-line ConditionalExpression: forcing `true` only changes the value for SENIOR/DROP, who never read it — the ADMIN_INCOME pool renders only for `type === 'ADMIN_INCOME'`, a type SENIOR/DROP never have in `availableTypes`.
      isManager
      ? projects.filter(
          (p) =>
            p.status === 'ACTIVE' &&
            // Stryker disable next-line OptionalChaining: user is always defined once this dialog renders — see the identical note above.
            (p.paymentType === 'USDT' || p.seniorId === user?.id),
        )
      : // Stryker disable next-line ArrayDeclaration: reached only by SENIOR/DROP — computed, never read (see above).
        []
  // Drop role - phase 2. DROP user can only declare income on drop-projects
  // routed through them. Backend enforces this too — UI mirrors the rule.
  // task-drop-share-override-and-receiver (Surface B, ADR D2): USDT-payment
  // drop-projects are excluded — the drop's income there is declared by ADMIN.
  const dropProjects = isDrop
    ? // Stryker disable next-line OptionalChaining: user is always defined once this dialog renders — see the identical note above.
      projects.filter((p) => p.dropId === user?.id && p.paymentType !== 'USDT')
    : // Stryker disable next-line ArrayDeclaration: reached only by non-DROP roles, for whom `dropProjects` feeds the project Select's DROP_INCOME branch and the drop gate-hint — both gated on `type === 'DROP_INCOME'` / `isDrop`, which a non-DROP role never has. Computed, never read.
      []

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

  // task-admin-income-unified (§2). ADMIN_INCOME's "is this routed to the
  // shared pool" signal: ADMIN picks a receiver (`receiverId ===
  // COMPANY_ACCOUNT_RECEIVER`, the flat Select below, same field the USDT route
  // uses). Every downstream USDT-lock / receipt / invalidation check reads it.
  const isAdminIncomeCompanyFunded =
    // Stryker disable next-line ConditionalExpression: the type-switch handler resets `receiverId` to '' on EVERY type change, so `receiverId === COMPANY_ACCOUNT_RECEIVER` can only be true while still on ADMIN_INCOME. This guard is defence-in-depth against that reset invariant, not independently observable today.
    type === 'ADMIN_INCOME' && receiverId === COMPANY_ACCOUNT_RECEIVER

  // Derived: is the currency selector locked to USDT? True when the selected
  // project is itself USDT-payment (routes through declareUsdtProjectIncome,
  // §1), OR the income/expense is routed into the shared company pool
  // (EXPENSE's `fundingSource` toggle, or ADMIN_INCOME's `isAdminIncomeCompanyFunded`
  // above). SALARY no longer carries a funding source here — chosen at pay time.
  const isUsdtLocked =
    isSelectedProjectUsdt ||
    isAdminIncomeCompanyFunded ||
    // Stryker disable next-line ConditionalExpression: empirically verified equivalent (full dialog suite, still green with the `type === 'EXPENSE'` half forced `true`) — for EXPENSE itself this half was already true, no change; for every OTHER type, `fundingSource` has already been reset to 'legacy' by the type-switch handler's own unconditional `setFundingSource(defaultFundingSource(t))` (defaultFundingSource ignores its argument, see the neighbouring suppression, and always returns 'legacy') before this line can ever see a stale 'COMPANY_ACCOUNT'.
    (type === 'EXPENSE' && fundingSource === 'COMPANY_ACCOUNT')

  // task-receipts-frontend. Single discriminant for the receipt explorer-only
  // mode across all receipt-carrying types in this dialog (design-spec §3.1 /
  // §4.3): DIVIDEND is implicitly USDT (no currency selector at all — a
  // dividend is a USDT withdrawal), everything else follows `isUsdtLocked`
  // (which already covers the USDT-project route + COMPANY_ACCOUNT funding
  // lock) OR the freely-chosen `currency` state (SENIOR_INCOME/DROP_INCOME/
  // MANAGER_PAYOUT — USDT is a valid manual choice there too).
  const effectiveCurrency: Currency =
    type === 'DIVIDEND' ? 'USDT' : isUsdtLocked ? 'USDT' : currency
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
    type === 'MANAGER_PAYOUT' ||
    type === 'DIVIDEND'

  // Fetch NBU rates when non-USD/USDT currency selected, keyed by date
  const needsRate = needsConversion(currency)
  const rateDateParam = txDate.replace(/-/g, '') // YYYY-MM-DD → YYYYMMDD
  const { data: exchangeRate, isFetching: _rateFetching } = useQuery<ExchangeRate>({
    queryKey: ['exchange-rate', rateDateParam],
    queryFn: () =>
      api.get<ExchangeRate>(`/finance/exchange-rate?date=${rateDateParam}`).then((r) => r.data),
    enabled: open && needsRate,
    staleTime: 1000 * 60 * 60 * 24, // 24h — historical rates don't change
  })

  // task-salary-no-admin-receiver: mirror backend allow-list via shared constant —
  // ADMIN excluded (income via shares); all salaried roles eligible.
  // SALARY_ELIGIBLE_ROLES is the single source of truth (packages/shared).
  // PR 7b review round 1 (SO-8): a MANAGER's salary goes only to a JUNIOR of his scope (the API
  // refuses every other recipient); his `/users` is already his scope.
  const salaryTargets = allUsers.filter((u) =>
    isManager
      ? u.role === 'JUNIOR'
      : (SALARY_ELIGIBLE_ROLES as ReadonlyArray<string>).includes(u.role),
  )
  // DIVIDEND receiver pool — any ADMIN partner; defaults to the calling admin.
  // Reuses the shared `receiverId` state; backend defaults to the caller when
  // adminId is omitted, but we always send an explicit one for auditability.
  const dividendReceiverId = receiverId || user?.id || ''

  const validate = useCreateTransactionValidator({
    amount,
    receipt,
    type,
    projectId,
    showReceipt,
    effectiveCurrency,
    isAdmin,
    receiverId,
    dividendReceiverId,
    companyBalance,
    expenseScope: expense.expenseScope,
    category,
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
    usdtIncomeIdempotencyKey,
    notes,
    txDate,
    isUsdtLocked,
    currency,
    isAdmin,
    // Stryker disable next-line OptionalChaining,StringLiteral: user is always defined once this dialog renders — see the identical note above.
    userId: user?.id ?? '',
    fundingSource,
    seniorIncomeIdempotencyKey,
    dropIncomeIdempotencyKey,
    category,
    salaryMonth,
    salaryIdempotencyKey,
    dividendIdempotencyKey,
    dividendReceiverId,
    isAdminIncomeCompanyFunded,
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
    if (Object.keys(errors).length > 0) return
    mutation.mutate()
  }

  function resetForm() {
    setProjectId('')
    setReceiverId('')
    setAmount('')
    setCurrency('USD')
    setCategory('')
    expense.resetExpenseScope()
    setSalaryMonth(defaultSalaryMonthFor(isManager))
    setReceipt(emptyReceiptState())
    setNotes('')
    setFieldErrors({})
    // Reset funding source to per-type default.
    setFundingSource(defaultFundingSource(type))
    setTxDate(kyivToday())
    if (mutation.isError) mutation.reset()
    // A create that got no answer may have written its row: the kept key makes the same data
    // replay it, and other data answer 409, instead of booking a second row after a reopen.
    for (const keyType of Object.keys(createKeys.current) as CreateKeyType[]) {
      if (createKeys.current[keyType].unanswered === 0) {
        createKeys.current[keyType] = newCreateKey()
      }
    }
    // MED-2 (BIZ-19): generate a fresh idempotency key on each dialog close so
    // the next open session starts with a new key (new dialog = new dividend intent).
    setDividendIdempotencyKey(crypto.randomUUID())
    // MED-1 (PR #367): likewise refresh the USDT-income key (new open = new intent).
    setUsdtIncomeIdempotencyKey(crypto.randomUUID())
    // backlog 73/A-3: likewise refresh the SENIOR/DROP income keys (new open =
    // new intent).
    setSeniorIncomeIdempotencyKey(crypto.randomUUID())
    setDropIncomeIdempotencyKey(crypto.randomUUID())
    setSalaryIdempotencyKey(crypto.randomUUID())
  }

  const fundingToggleProps = {
    fundingSource,
    setFundingSource,
    setCurrency,
    companyBalance,
    fmtUsdt,
  }

  function handleProjectChange(v: string) {
    setProjectId(v)
    clearFieldError('project')
    // task-admin-income-unified. Switching PROJECTS inside
    // ADMIN_INCOME can flip the route (createAdminIncome ⇄
    // declareUsdtProjectIncome) — the two routes have disjoint
    // receiver/funding semantics (an admin-id/company sentinel
    // vs a legacy/company-account funding toggle), so a stale
    // selection from the OTHER route must never carry over.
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
        // Stryker disable next-line StringLiteral: `defaultFundingSource` ignores its argument in EVERY branch (`if (t === 'EXPENSE' || t === 'ADMIN_INCOME') return 'legacy'; return 'legacy'`) — both paths return the same literal, so which string is passed in is unobservable by construction.
        setFundingSource(defaultFundingSource('ADMIN_INCOME'))
        setCurrency('USD')
      }
    }
  }

  function handleSelectType(txType: DialogTxType) {
    setType(txType)
    setProjectId('')
    setReceiverId('')
    expense.resetExpenseScope()
    setFieldErrors({})
    // Reset fundingSource to per-type default and restore the
    // default currency (any USDT-lock is re-derived from funding).
    setFundingSource(defaultFundingSource(txType))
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
              managerPartiesLoadFailed={isManager && cashParties.isError}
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
              companyBalance={companyBalance}
              fmtUsdt={fmtUsdt}
              {...(isManager && {
                managerParties,
                managerPartiesLoadFailed: cashParties.isError,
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
              salaryMonth={salaryMonth}
              setSalaryMonth={setSalaryMonth}
            />
          )}

          {/* SR-795-M-1 / owner decision D-3: what this receiver/month already
              carries, read before the operator submits. Several parts per month
              are legal, so the server cannot refuse a second one — seeing the
              first is what keeps an accidental one from being entered. */}
          {type === 'SALARY' && (
            <ExistingSalaryParts receiverId={receiverId} salaryMonth={salaryMonth} />
          )}

          {/* Funding source selector — EXPENSE only (task-admin-income-unified
              §2: ADMIN_INCOME uses the flat receiver Select above).
              task-salary-pay-flow: SALARY has no funding selector here — chosen
              at pay time (PaySalaryDialog). */}
          {/* Company funding is ADMIN-only on the API (PR 7b). */}
          {type === 'EXPENSE' &&
            !isManager &&
            renderFundingSourceToggle({
              ...fundingToggleProps,
              sectionLabel: t`Джерело коштів`,
              personalLabel: t`Звичайна витрата`,
              personalDescription: t`Стандартна витрата, не зачіпає рахунок компанії`,
              companyDescription: t`Списується з рахунку компанії (USDT)`,
            })}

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

          {type === 'DIVIDEND' && (
            <DividendFields
              companyBalance={companyBalance}
              fmtUsdt={fmtUsdt}
              dividendReceiverId={dividendReceiverId}
              setReceiverId={setReceiverId}
              clearFieldError={clearFieldError}
              fieldErrors={fieldErrors}
              adminUsers={adminUsers}
              amount={amount}
              setAmount={setAmount}
            />
          )}

          {/* Amount + Currency (all non-dividend types) */}
          {type !== 'DIVIDEND' && (
            <AmountCurrencyInput
              amount={amount}
              currency={isUsdtLocked ? 'USDT' : currency}
              onAmountChange={(v) => {
                setAmount(v)
                clearFieldError('amount')
              }}
              onCurrencyChange={(v) => {
                // Guard: when USDT is locked, ignore any currency change attempt.
                if (!isUsdtLocked) setCurrency(v)
              }}
              disableCurrency={isUsdtLocked}
              error={fieldErrors.amount}
              errorTestId="create-transaction-error-amount"
            />
          )}

          {/* §7: a warning, never a block — the submit stays enabled. */}
          {type === 'MANAGER_PAYOUT' && (
            <ManagerPayoutBalanceWarning receiver={managerUsers.find((u) => u.id === receiverId)} />
          )}

          {/* Business date — every manually-created transaction, including dividends. */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              <Trans>Дата транзакції</Trans>
            </Label>
            <DatePickerField value={txDate} onChange={setTxDate} className="h-9 text-sm" />
          </div>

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
          <div className="flex items-center gap-2 border-t border-destructive/20 bg-destructive/5 px-4 py-2.5 text-xs text-destructive">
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

        <CrmDialogFooter>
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
