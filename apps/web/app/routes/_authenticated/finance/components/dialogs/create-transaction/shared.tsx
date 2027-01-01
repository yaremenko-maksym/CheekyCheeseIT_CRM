import type React from 'react'
import { HandCoins, TrendingUp, Wallet } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { i18n, type MessageDescriptor } from '@lingui/core'
import type { ExpenseCategory, ExpenseScope, Role, TransactionType } from '@crm/shared'
import {
  addCalendarMonths,
  currencySchema,
  kyivDayOf,
  kyivToday,
  roundShareAmount,
} from '@crm/shared'
import { typeLabelMessage, type ExchangeRates } from '../../../constants'
import { emptyReceiptState, type ReceiptState } from '../../ReceiptInput'

// UI-level transaction kind for THIS dialog.
//
// task-admin-income-unified (2026-08-12, supersedes task-admin-income-payment-
// type-guard): there used to be a synthetic option here, `USDT_INCOME`,
// picked by the caller to reach `declareUsdtProjectIncome`. That let a human
// choose the WRONG form for a USDT-payment project (`createAdminIncome`, which
// never books the senior/drop obligation) — a real prod incident (GamingTec,
// 4708.69 USDT, no drop share). The fix is not a sturdier guard on the choice,
// it is removing the choice: `ADMIN_INCOME` is now the only admin-income type,
// and the project's OWN `paymentType` decides the route internally (see
// `isSelectedProjectUsdt` below). `declareUsdtProjectIncome` itself is
// UNCHANGED — this dialog just calls it from a different trigger.
// The other synthetic option, `DIVIDEND`, left with the company account.
export type DialogTxType = TransactionType

/** A field of the sheet: 48 px, 16 px text (iOS zooms into anything smaller). */
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
export const FIELD = 'h-12 bg-secondary/40 text-base'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
export const FIELD_LABEL = 'text-[13px] text-muted-foreground'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
export const FIELD_ERROR = 'text-[13px] text-destructive'
/** The label and the value of one «Деталі» row. */
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
export const ROW_LABEL = 'w-[88px] shrink-0 pl-4 text-[13px] font-normal text-muted-foreground'
export const ROW_VALUE =
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  'h-12 min-w-0 flex-1 rounded-lg border-0 bg-transparent px-3 text-base shadow-none focus-visible:ring-inset'

export function typeLabel(t: DialogTxType, i18n: { _: (d: MessageDescriptor) => string }): string {
  return i18n._(typeLabelMessage(t))
}

// Drop role - phase 2. Extended with `dropId` so the DROP_INCOME path can
// filter projects by `project.dropId === user.id`. Backward compatible —
// `dropId` is optional + null for legacy senior-projects.
// task-drop-share-override-and-receiver (Surface B). Extended with
// `paymentType` so USDT-payment projects can be filtered/gated. Optional +
// nullable — the backend already returns it on `GET /projects` (never
// affects the pre-existing seniorId/dropId filters when absent).
// task-admin-income-unified. Extended with the resolved senior/drop share +
// source + display names — `ProjectsService.mapProject` already returns all
// of these on `GET /projects` for a non-JUNIOR viewer (ADMIN here
// always are); this just declares the fields the pre-submit obligation-
// preview banner reads. Optional + nullable throughout — absence degrades to
// "no preview", never a crash.
export type ProjectOption = {
  id: string
  name: string
  seniorId: string
  seniorName?: string | null
  dropId?: string | null
  dropName?: string | null
  paymentType?: string | null
  effectiveSeniorSharePercent?: number | null
  effectiveSeniorShareSource?: 'PROJECT' | 'TEAM' | 'USER_DEFAULT' | null
  effectiveDropSharePercent?: number | null
  effectiveDropShareSource?: 'PROJECT' | 'USER_DEFAULT' | null
  /** ADMIN viewers only (owner 2026-12-10): offered as an ADMIN_INCOME receiver. */
  managerId?: string | null
  /** `GET /projects` returns it; only ACTIVE projects are offered for an expense (owner 2026-12-12)
   * or an ADMIN_INCOME. Archiving leaves it as it was: read `archivedAt` for that. */
  status?: string | null
  archivedAt?: string | null
}

// Owner 2026-12-12: who carries an EXPENSE. Exactly the keys `refineExpenseScope` accepts
// for the scope — a projectId outside PROJECT or a managerId outside MANAGER_SETTLEMENT is
// a 400, so stale dialog state (a project picked before switching scope) never leaks.
export function expenseScopeFields(
  scope: ExpenseScope,
  projectId: string,
  managerId: string,
  expenseCategory: ExpenseCategory,
):
  | { expenseScope: 'GENERAL' }
  | { expenseScope: 'PROJECT'; projectId: string }
  | { expenseScope: 'MANAGER_SETTLEMENT'; managerId: string; expenseCategory: ExpenseCategory } {
  if (scope === 'PROJECT') return { expenseScope: scope, projectId }
  if (scope === 'MANAGER_SETTLEMENT') return { expenseScope: scope, managerId, expenseCategory }
  return { expenseScope: 'GENERAL' }
}
export type UserOption = { id: string; displayName: string; role: Role }
export type ExchangeRate = ExchangeRates

export type Currency = 'USDT' | 'USD' | 'EUR' | 'UAH'
export type SalaryPrefill = {
  receiverId: string
  salaryMonth: string
  currency?: Currency | undefined
}

export const TYPE_ICONS: Record<string, React.ReactNode> = {
  ADMIN_INCOME: <TrendingUp className="h-4 w-4" />,
  SENIOR_INCOME: <TrendingUp className="h-4 w-4" />,
  // Drop role - phase 2. DROP_INCOME reuses TrendingUp — same business
  // semantics (income), different recipient.
  DROP_INCOME: <TrendingUp className="h-4 w-4" />,
  EXPENSE: <Wallet className="h-4 w-4" />,
  SALARY: <Wallet className="h-4 w-4" />,
  MANAGER_PAYOUT: <HandCoins className="h-4 w-4" />,
}

// COPY-H-fin-1 (SALARY) / COPY-M-fin-11 (DROP_INCOME) — canon terms, wave (d)
// (`CONTEXT.md` → «Волна d»). Keyed by `Record<string, MessageDescriptor>`
// (a plain type annotation, not `satisfies`) — same loose-index contract the
// old `TYPE_DESCRIPTIONS: Record<string, string>` had: `DialogTxType`
// (`TransactionType`) is a much wider union than the 6 keys this
// dialog actually renders (`availableTypes` never produces anything else at
// runtime), so a narrower `satisfies`-inferred literal type would reject the
// `TYPE_DESCRIPTION_MESSAGES[txType]` lookup at compile time despite it being
// safe in practice.
export const TYPE_DESCRIPTION_MESSAGES: Record<string, MessageDescriptor> = {
  ADMIN_INCOME: msg`Дохід із власного проєкту`, // en: Income from an own project
  SENIOR_INCOME: msg`Дохід сеньйора з проєкту`, // en: Senior income from a project
  DROP_INCOME: msg`Дохід дропа з проєкту`, // en: Drop income from a project
  EXPENSE: msg`Витрата за проєктом або без проєкту`, // en: Expense on a project or without one
  SALARY: msg`Зарплата співробітнику`, // en: Employee salary
  MANAGER_PAYOUT: msg`Виплата менеджеру з власних коштів`, // en: Payout to a manager from own funds
}

export const ADMIN_EXPENSE_DESCRIPTION_MESSAGE = msg`Витрата компанії або спільна з менеджером` // en: Company expense, or shared with a manager

/** The card description a viewer sees: only an ADMIN can split an EXPENSE with a manager; a MANAGER records a project expense. */
export function typeDescriptionMessage(txType: DialogTxType, isAdmin: boolean): MessageDescriptor {
  return isAdmin && txType === 'EXPENSE'
    ? ADMIN_EXPENSE_DESCRIPTION_MESSAGE
    : TYPE_DESCRIPTION_MESSAGES[txType]!
}

export function needsConversion(currency: Currency) {
  return currency === 'EUR' || currency === 'UAH' || currency === 'USD'
}

export function getRate(currency: Currency, rates: ExchangeRate | undefined): number | null {
  if (!rates) return null
  if (currency === 'EUR') return parseFloat(rates.eurUah) / parseFloat(rates.usdUah)
  if (currency === 'UAH') return 1 / parseFloat(rates.usdUah)
  if (currency === 'USD') return 1
  return null
}

// Previous calendar month on the KYIV business-day clock (the same clock the
// rest of the finance forms use; the browser zone must not move the default).
// Pure calendar arithmetic that clamps the day (31 Oct - 1 month = 30 Sep), so
// 29-31 never overflows into the current month (`setMonth(getMonth() - 1)` on
// 31 Oct gave 2026-10).
export function defaultSalaryMonth(now: Date = new Date()): string {
  return addCalendarMonths(kyivDayOf(now), -1).slice(0, 7)
}

// PR 7b review round 1 (QA-LOW-1): a MANAGER writes only months after the legacy model — the
// API's `LEGACY_LAST_PERIOD_MONTH` ('2026-11', apps/api/src/finance/period-month.util.ts).
export const MANAGER_FIRST_WRITABLE_MONTH = '2026-12'

/** The salary month the form opens on: never one the viewer's role cannot write. */
export function defaultSalaryMonthFor(isManager: boolean, now: Date = new Date()): string {
  const month = defaultSalaryMonth(now)
  // Stryker disable next-line EqualityOperator: `<=` is equivalent, month === the first writable month returns that same month
  return isManager && month < MANAGER_FIRST_WRITABLE_MONTH ? MANAGER_FIRST_WRITABLE_MONTH : month
}

// "Add salary part" prefill: the NOMINAL currency of the source row
// (`originalCurrency`, e.g. USD) rather than the settled one (`currency`, USDT
// after a company-funded payout). Validated against the shared enum instead of
// a blind cast; undefined = leave the form default.
export function resolveSalaryPrefillCurrency(source: {
  currency: string
  originalCurrency?: string | null | undefined
}): Currency | undefined {
  const parsed = currencySchema.safeParse(source.originalCurrency ?? source.currency)
  return parsed.success ? parsed.data : undefined
}

// task-admin-income-unified (AC5/AC6). Pre-submit preview of the obligation(s)
// `TransactionsService.bookAdminObligations` will ACTUALLY create the moment
// this USDT-project income is submitted — computed with the exact SAME
// rounding (`roundShareAmount`, imported from `@crm/shared`, not re-derived)
// and the exact same "no IOU for an ADMIN senior" exclusion the server
// applies (`senior && senior.role !== 'ADMIN'` in `bookAdminObligations`),
// so the banner can never promise a number — or a beneficiary — the backend
// does not produce.
export type ObligationPreview = {
  role: 'SENIOR' | 'DROP'
  name: string
  percent: number
  source: 'PROJECT' | 'TEAM' | 'USER_DEFAULT'
  amount: number
}

// task-admin-income-unified §3 (AC7): "считается на лету... показывается в
// долларах — с учётом выбранной валюты и того же курса, который форма уже
// показывает строкой под полем" — `usdRate` is that SAME `getRate`/`rate`
// this component already computes for the amount field (not a second
// conversion). In PRACTICE `usdRate` is always 1 here: the only route that
// ever reaches this function (`isSelectedProjectUsdt`) hard-locks currency to
// USDT (`createUsdtIncomeSchema`: `currency: z.literal('USDT')`, an unchanged
// sibling per task scope), and USDT is pegged 1:1 to USD. The parameter keeps
// the banner correct rather than silently wrong if that invariant is ever
// relaxed, without inventing a currency table of its own.
// Exported (not just module-scope) so a dedicated unit-test file can pin
// every branch directly — this is the single function AC5/AC6/AC7 hold to
// "predicts the server's actual booking to the cent"; testing it only
// through the full dialog's rendered DOM would leave several of its
// branches (senior-is-admin exclusion, missing-share no-op, source-label
// fallback, non-positive/NaN amount and usdRate guards) exercised by at
// most one scenario each.
export function computeObligationPreviews(
  project: ProjectOption | undefined,
  amount: number,
  seniorIsAdmin: boolean,
  usdRate: number,
): ObligationPreview[] {
  if (!project || project.paymentType !== 'USDT') return []
  // Stryker disable next-line EqualityOperator: `amount <= 0 ? 0 : amount` and `amount < 0 ? 0 : amount` produce the IDENTICAL result at amount === 0 — both branches evaluate to the literal value 0 (the `? 0` branch directly, the `: amount` branch because amount itself equals 0). Mathematically equivalent, not just hard to test.
  const rawAmount = isNaN(amount) || amount <= 0 ? 0 : amount
  const safeAmount = rawAmount * (isNaN(usdRate) || usdRate <= 0 ? 1 : usdRate)
  const previews: ObligationPreview[] = []
  // Mirrors `senior && senior.role !== 'ADMIN'` in bookAdminObligations —
  // an admin-owned USDT project (the ADMIN is their own senior) never books a
  // senior IOU; only a THIRD-PARTY senior (reachable via the merged "any USDT
  // project" pool, not just the caller's own) does.
  if (project.seniorId && !seniorIsAdmin && project.effectiveSeniorSharePercent != null) {
    previews.push({
      role: 'SENIOR',
      name: project.seniorName || i18n._(msg`Не вказано`),
      percent: project.effectiveSeniorSharePercent,
      source: project.effectiveSeniorShareSource ?? 'USER_DEFAULT',
      amount: roundShareAmount(safeAmount, project.effectiveSeniorSharePercent),
    })
  }
  if (project.dropId && project.effectiveDropSharePercent != null) {
    previews.push({
      role: 'DROP',
      name: project.dropName || i18n._(msg`Не вказано`),
      percent: project.effectiveDropSharePercent,
      source: project.effectiveDropShareSource ?? 'USER_DEFAULT',
      amount: roundShareAmount(safeAmount, project.effectiveDropSharePercent),
    })
  }
  return previews
}

/** Every value of the add-transaction form; a draft keeps it, so the form can come back. */
export interface CreateForm {
  type: DialogTxType
  projectId: string
  receiverId: string
  amount: string
  currency: Currency
  category: string
  expenseScope: ExpenseScope
  // OTHER mirrors the server default for a MANAGER_SETTLEMENT row with no kind.
  expenseCategory: ExpenseCategory
  /** MANAGER only: the paying party id; '' = himself (the request then carries no `payerAdminId`). */
  payerId: string
  salaryMonth: string
  receipt: ReceiptState
  notes: string
  txDate: string
  /** Why the day is older than the backdating window; sent only when it is. */
  backdateReason: string
}

/** What a kind starts from; switching the kind puts these back and keeps the rest. */
export const kindDefaults = (isManager: boolean) => ({
  // Stryker disable next-line StringLiteral: equivalent, an id that is not in the pool reads as no project.
  projectId: '',
  receiverId: '',
  currency: 'USD' as const,
  expenseScope: isManager ? ('PROJECT' as const) : ('GENERAL' as const),
  expenseCategory: 'OTHER' as const,
  payerId: '',
})

export const emptyCreateForm = (type: DialogTxType, isManager: boolean): CreateForm => ({
  type,
  ...kindDefaults(isManager),
  amount: '',
  category: '',
  salaryMonth: defaultSalaryMonthFor(isManager),
  receipt: emptyReceiptState(),
  notes: '',
  txDate: kyivToday(),
  backdateReason: '',
})

/** The projects the select offers for `type`; a project outside them is not a valid choice. */
export function projectPool({
  type,
  adminProjects,
  dropProjects,
  myProjects,
  projects,
}: {
  type: DialogTxType
  adminProjects: ProjectOption[]
  dropProjects: ProjectOption[]
  myProjects: ProjectOption[]
  projects: ProjectOption[]
}): ProjectOption[] {
  if (type === 'ADMIN_INCOME') return adminProjects
  if (type === 'DROP_INCOME') return dropProjects
  if (type === 'EXPENSE') return projects.filter((p) => p.status === 'ACTIVE')
  return myProjects
}

/**
 * The form holds something its opening did not: typed text, a picked value or a receipt. The kind
 * alone is not input.
 */
export function isFormChanged(form: CreateForm, opened: CreateForm): boolean {
  const { type: _type, receipt, ...fields } = form
  return (
    receipt.fileName !== opened.receipt.fileName ||
    receipt.externalUrl !== opened.receipt.externalUrl ||
    Object.entries(fields).some(([field, value]) => value !== opened[field as keyof typeof fields])
  )
}
