/**
 * task-cascade-preview-ui (task 5) — what editing a PAID row's amount will do
 * to the money that already moved, shown BEFORE the operator commits to it.
 *
 * Spec: `docs/design/cascade-preview.md` §4. The server-side cascade shipped in
 * #598–#608 and was, until this component, unreachable from the interface: the
 * client never asked for a preview and never sent the version token back, so
 * every edit of a paid amount was refused.
 *
 * ONE TEXT, NOT TWO DESCRIPTIONS. Every sentence about MONEY here — why a row
 * is blocked, why a warning fired, why a save was rejected — comes from ONE
 * catalog entry per fact: the server sends a code (+ params for a warning), and
 * the client renders it (`cascadeWarningMessage`, `cascadeBlockedReasonMessage`
 * — the api-error entry the 400 carries — and the 400/409 envelope). This
 * component writes only field labels. A second, friendlier phrasing of a refusal
 * on the client is how the two descriptions drift, and on a money path the
 * drift is silent.
 *
 * LAYOUT. One data source, two renders: a table from `sm:` up, cards below it.
 * The breakpoint is 640px rather than the module's usual 768px on purpose —
 * five short columns are denser and more scannable than five stacked cards at
 * tablet width, and density is the whole tone of this module. At 320px a table
 * would mean a horizontal scroll inside a dialog, which is where numbers get
 * missed.
 */
import { AlertCircle, AlertTriangle, ArrowRight, Ban, RefreshCw, RotateCcw } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { formatNumber } from '@crm/shared'

import type { CascadeDerivativePlan, CascadeEditPreviewResponse, CascadePlan } from '@crm/shared'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { useLocale } from '@/lib/i18n'

import {
  cascadeBlockedReasonMessage,
  cascadeWarningMessage,
  TYPE_COLORS,
  TYPE_LABEL_MESSAGES,
  fmtAmount,
} from '../../constants'

// Stryker disable next-line StringLiteral: the two variants are decided by `=== 'mobile'`, so ANY non-'mobile' value (including '') selects the desktop rendering — the mutant is equivalent by construction. Which layout each id lands in is pinned by PR-29/PR-30
const DESKTOP = 'desktop' as const

/** A destructive warning stops the save; an amber one is for the human to weigh. */
const BLOCKING_WARNING_CODES = new Set(['NO_SHARE_SNAPSHOT', 'OBLIGATION_CURRENCY_MISMATCH'])

export interface CascadeImpactPanelProps {
  preview: CascadeEditPreviewResponse | undefined
  isLoading: boolean
  /** A genuine network failure — an `editable: false` answer is a 200, not this. */
  /** UX-6: non-null iff the preview request FAILED — the text to show. `null` covers both «not asked» and «in flight». */
  errorMessage: string | null
  onRetry: () => void
  /**
   * The server's 409 text, verbatim, when the plan on screen was overtaken by a
   * concurrent change. Non-null ⇒ the plan below is stale and Save is refused
   * until it is re-fetched.
   */
  staleMessage: string | null
  /** Receiver of the SOURCE row — the senior a `SENIOR_PENDING_PAYOUT` share belongs to. */
}

/**
 * The receiver of a derivative, as far as it can be known honestly.
 *
 * `CascadeDerivativePlan` carries no receiver (see the design spec §14.2): the
 * resolver is pure and `loadCascadeSnapshot` selects only what the arithmetic
 * needs. For a senior share the source row's own receiver IS that senior, so
 * the name is reused. For a drop share there is nothing to reuse, and the label
 * stays nameless rather than guessing — a wrong name on a money screen is worse
 * than no name.
 */
const SENIOR_DERIVATIVE_TYPES = new Set(['SENIOR_PENDING_PAYOUT', 'SENIOR_INCOME'])
const DROP_DERIVATIVE_TYPES = new Set(['DROP_PENDING_PAYOUT', 'PAYOUT_DROP'])

function derivativeReceiverLabel(derivative: CascadeDerivativePlan): string | null {
  // UX-1 (design fidelity, HIGH) — two defects, one line, fixed in two rounds.
  //
  // FIRST: match the FAMILY, not the pending type. `settleByAdmin` flips an
  // IOU in place (`SENIOR_PENDING_PAYOUT` → `SENIOR_INCOME`,
  // `DROP_PENDING_PAYOUT` → `PAYOUT_DROP`) and the snapshot carries the CURRENT
  // type, so matching only the pending spelling missed exactly the population
  // this screen exists for: an already-paid share about to be reverted.
  //
  // SECOND, and the reason the finding reopened: WHERE the name comes from.
  // The family fix still read it from the SOURCE row, on the premise «source
  // receiver == derivative receiver». True for `SENIOR_INCOME` (a senior
  // declaring their own income), FALSE for `ADMIN_INCOME` — the main path,
  // whose receiver is always the admin. So the panel printed the admin's name
  // against the senior's share: a WRONG identity, strictly worse than the
  // missing one it replaced.
  //
  // The premise was reviewed and agreed to by both code-review and
  // security-review — statically it is airtight, because the type universe
  // really is closed. It broke on data, not on types, and only a live cascade
  // showed it. Hence the cure is not a cleverer client-side rule but the row's
  // own `receiverName`, carried from the database (`CascadeDerivativePlan`).
  // The source-receiver prop is GONE from this component rather than left
  // unused: a value that must never be read is a loaded gun, and deleting it
  // makes the mistake unrepresentable instead of merely tested-against.
  // task-i18n-stage3d-pr4 (template K-fin): the label used to be dative
  // («Синьору X» — "to senior X"), which does not translate into `uk`
  // without inflecting the NAME itself (a name has no case ending this code
  // can compute). "Сеньйор: X" states the role and the name side by side,
  // both in the nominative, needing no grammatical agreement.
  if (SENIOR_DERIVATIVE_TYPES.has(derivative.type) && derivative.receiverName) {
    return i18n._(msg`Сеньйор: ${derivative.receiverName}`)
  }
  // UX-7 (design fidelity) — THIRD round on this one line, and the same shape
  // of mistake each time: the fix reached the contract but not every branch
  // reading it. UX-1 made the server resolve `receiverName` for EVERY
  // derivative (a live run returns «Viktor Drozhzhyn» for `PAYOUT_DROP`), and
  // this branch went on throwing it away, so a project with both shares showed
  // one named row and one anonymous one in the same table, from the same data.
  //
  // The spec called that asymmetry undesirable in §14.2 and proposed exactly
  // the field we then added — so this is not a gap we discovered, it is one we
  // described and reproduced anyway.
  //
  // The nameless fallback stays: a row with no receiver on record must not
  // invent one. Note the earlier Stryker suppression on the drop set is GONE —
  // it argued membership was unobservable because `TYPE_LABEL_MESSAGES.PAYOUT_DROP`
  // is itself «Частка дропа» and the duplicate guard erased the line either
  // way. With a name that reasoning no longer holds: «Дроп: X» never equals
  // the badge, so membership now decides what the operator reads, and PR-48
  // kills the mutant the suppression used to hide. Same dative-avoidance
  // reasoning as the SENIOR branch above; the nameless fallback reuses the
  // badge's OWN text verbatim (via `i18n._`) so the two can never drift.
  if (DROP_DERIVATIVE_TYPES.has(derivative.type)) {
    return derivative.receiverName
      ? i18n._(msg`Дроп: ${derivative.receiverName}`)
      : i18n._(TYPE_LABEL_MESSAGES.PAYOUT_DROP)
  }
  return null
}

function WarningLine({
  warning,
  testId,
}: {
  warning: CascadeDerivativePlan['warnings'][number]
  testId: string
}) {
  const blocking = BLOCKING_WARNING_CODES.has(warning.code)
  const Icon = blocking ? AlertCircle : AlertTriangle

  return (
    <p
      className={cn(
        // Stryker disable next-line StringLiteral: pure layout (flex/gap/size). The SEVERITY half of this className is pinned by PR-34/PR-34b; no rendered output distinguishes these spacing utilities from an empty string, and asserting them would pin the stylesheet rather than the behaviour
        'flex items-start gap-1.5 text-[11px] leading-snug',
        blocking ? 'text-destructive' : 'text-amber-400',
      )}
      data-testid={testId}
    >
      <Icon className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden />
      <span>{cascadeWarningMessage(warning)}</span>
    </p>
  )
}

/**
 * The same badge appears in both layouts, so its testid MUST differ between
 * them: two nodes under one testid is a strict-mode violation in Playwright and
 * an ambiguous query in Testing Library — the exact failure this file's own
 * spec caught before review did. The suffix is passed in rather than derived
 * inside, so adding a third layout cannot silently reuse an id.
 */
function ReconfirmBadge({
  derivativeId,
  variant,
}: {
  derivativeId: string
  variant: 'desktop' | 'mobile'
}) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-400"
      data-testid={
        variant === 'mobile'
          ? `cascade-derivative-reconfirm-${derivativeId}-mobile`
          : `cascade-derivative-reconfirm-${derivativeId}`
      }
    >
      <RotateCcw className="h-3 w-3 shrink-0" aria-hidden />
      <Trans>Повернеться в очікування розрахунку</Trans>
    </span>
  )
}

/** «Було → Стало», or an explicit dash when there is no share snapshot to recompute from. */
function AmountTransition({ derivative }: { derivative: CascadeDerivativePlan }) {
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1.5 tabular-nums">
      {/* `whitespace-nowrap` on each FIGURE, not on the pair: at 320 px the two
          amounts do not fit on one line, and the honest break is between them.
          Without it the break lands inside a figure and «8 000,00 USDT» renders
          as «8 000,00 / USDT» — a number separated from its unit, on a screen
          whose whole job is to be unambiguous about money. */}
      <span className="whitespace-nowrap text-muted-foreground">
        {fmtAmount(derivative.oldAmount, derivative.currency)}
      </span>
      {/* UX-4 (design fidelity): the arrow travels WITH the new figure.
          
          Measured: inside the `max-w-3xl` dialog this column is ~161px at every
          desktop width (768…1920 — the dialog is capped, so the viewport does
          not widen it), while «8 000,00 USDT → 10 000,00 USDT» needs ~190px.
          The wrap is therefore unavoidable without widening the dialog again,
          which is the change that caused the 768px overflow in the first place.
          What WAS fixable is where the break lands: the arrow used to trail the
          end of line one, leaving «→» pointing at nothing. Grouped with the new
          amount it reads as a two-line before/after stack. */}
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
        {derivative.newAmount === null ? (
          <span className="font-medium text-destructive">—</span>
        ) : (
          <span className="font-medium">
            {fmtAmount(derivative.newAmount, derivative.currency)}
          </span>
        )}
      </span>
    </span>
  )
}

/**
 * ONE derivative, rendered twice from the same data — a table row from `sm:` up,
 * a card below. Two files would be two chances for the figures to disagree.
 */
function CascadeDerivativeRow({ derivative }: { derivative: CascadeDerivativePlan }) {
  const receiverLabelText = derivativeReceiverLabel(derivative)
  // Found by looking at the rendered screen, not at the code: on a settled drop
  // row `TYPE_LABEL_MESSAGES.PAYOUT_DROP` is ITSELF «Частка дропа», so the
  // badge and the line under it said the same three words twice. A receiver
  // line that only repeats the badge is noise; stated as a general guard
  // rather than a special case for this one type, so a future label
  // collision cannot reintroduce it.
  const typeLabelText = i18n._(TYPE_LABEL_MESSAGES[derivative.type])
  const receiver = receiverLabelText === typeLabelText ? null : receiverLabelText
  const settledLabel =
    derivative.settledAmount > 0
      ? fmtAmount(derivative.settledAmount, derivative.settledCurrency ?? derivative.currency)
      : null
  // UX-3 (design fidelity): a fully closed row has nothing left to pay, and
  // «0,00 USDT» in a «К доплате» column is a figure the operator must read and
  // then discard on every settled row. `null` (currencies not comparable) and
  // zero are both "no actionable remainder" — one dash for both.
  const remainingLabel =
    derivative.remainingToPay === null || derivative.remainingToPay === 0
      ? '—'
      : fmtAmount(derivative.remainingToPay, derivative.currency)
  const warningsFor = (variant: 'desktop' | 'mobile') =>
    derivative.warnings.map((w) => (
      <WarningLine
        key={w.code}
        warning={w}
        testId={
          variant === 'mobile'
            ? `cascade-derivative-warning-${derivative.id}-${w.code}-mobile`
            : `cascade-derivative-warning-${derivative.id}-${w.code}`
        }
      />
    ))
  // Stryker disable next-line LogicalOperator: `&&` and `||` render the SAME text — with `||` a truthy receiver renders as a bare string and a falsy one as an empty span; no query distinguishes either from the `&&` form. The receiver TEXT is pinned by PR-3/PR-4/PR-5
  const receiverLine = receiver && <span className="text-xs text-muted-foreground">{receiver}</span>
  // Stryker disable next-line ConditionalExpression,EqualityOperator: this guard only avoids an EMPTY wrapper div — always-true renders a container with no children, byte-identical in text and in every query. Its CONTENTS are pinned by PR-12/PR-30/PR-36
  const showMobileStatusBlock = derivative.needsReconfirm || derivative.warnings.length > 0
  const typeBadge = (
    <span
      className={cn(
        // Stryker disable next-line StringLiteral: pure layout. The badge's MEANING is `TYPE_COLORS[type]` plus its text, both asserted (PR-3/PR-4); these are the shared pill utilities every badge in this module uses
        'inline-flex w-fit items-center rounded-full border px-2 py-0.5 text-[11px] font-medium',
        TYPE_COLORS[derivative.type],
      )}
    >
      {typeLabelText}
    </span>
  )

  return (
    <>
      {/* Desktop — table row. `hidden sm:table-row` rather than a second
          component so both layouts read the same fields. */}
      <tr
        className={cn(
          // The `hidden`/`sm:table-row` pair IS the responsive contract and is asserted by PR-15; the border utilities beside it are pure layout.
          'hidden border-b border-border/50 last:border-0 sm:table-row',
          derivative.needsReconfirm && 'border-l-2 border-l-amber-500 bg-amber-500/5',
        )}
        data-testid={`cascade-derivative-${derivative.id}`}
      >
        <td className="px-2 py-2.5 align-top">
          <div className="flex flex-col gap-1">
            {typeBadge}
            {receiverLine}
          </div>
        </td>
        <td className="px-2 py-2.5 text-right align-top whitespace-nowrap">
          <AmountTransition derivative={derivative} />
        </td>
        <td className="px-2 py-2.5 text-right align-top tabular-nums whitespace-nowrap">
          {settledLabel ?? <span className="text-muted-foreground">—</span>}
        </td>
        <td className="px-2 py-2.5 text-right align-top tabular-nums font-medium whitespace-nowrap">
          {remainingLabel}
        </td>
        <td className="px-2 py-2.5 align-top">
          <div className="flex flex-col gap-1">
            {derivative.needsReconfirm && (
              <ReconfirmBadge derivativeId={derivative.id} variant="desktop" />
            )}
            {warningsFor(DESKTOP)}
          </div>
        </td>
      </tr>

      {/* Mobile — card. A `<dl>` so the label→value pairing survives a screen
          reader, which a bare `flex justify-between` does not carry. */}
      <tr className="sm:hidden" data-testid={`cascade-derivative-mobile-row-${derivative.id}`}>
        <td colSpan={5} className="pb-2">
          <div
            className={cn(
              // Stryker disable next-line StringLiteral: pure layout (radius/padding/size); the ACCENT branch below it is asserted by PR-36
              'rounded-lg border p-3 text-sm',
              derivative.needsReconfirm
                ? 'border-amber-500/30 bg-amber-500/5'
                : 'border-border bg-muted/30',
            )}
            data-testid={`cascade-derivative-mobile-${derivative.id}`}
          >
            <div className="flex flex-col gap-1">
              {typeBadge}
              {receiverLine}
            </div>
            <dl className="mt-2 space-y-1 border-t border-border/50 pt-2">
              <div className="flex flex-col gap-0.5">
                <dt className="text-xs text-muted-foreground">
                  <Trans>Було → Стало</Trans>
                </dt>
                <dd className="text-right">
                  <AmountTransition derivative={derivative} />
                </dd>
              </div>
              {settledLabel && (
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-xs text-muted-foreground">
                    <Trans>Виплачено</Trans>
                  </dt>
                  <dd className="text-right tabular-nums">{settledLabel}</dd>
                </div>
              )}
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-xs text-muted-foreground">
                  <Trans>До доплати</Trans>
                </dt>
                <dd className="text-right font-medium tabular-nums">{remainingLabel}</dd>
              </div>
            </dl>
            {showMobileStatusBlock && (
              <div className="mt-2 flex flex-col gap-1">
                {derivative.needsReconfirm && (
                  <ReconfirmBadge derivativeId={derivative.id} variant="mobile" />
                )}
                {warningsFor('mobile')}
              </div>
            )}
          </div>
        </td>
      </tr>
    </>
  )
}

/**
 * task-paid-salary-amount-edit — what saving does to an edited PAID salary.
 *
 * The obligation follows the corrected paid figure at the RECORDED rate of
 * that transfer (owner decision 2026-09-25) — or, with no rate recorded, is
 * deliberately left as it was, and the screen says so instead of quoting a
 * figure nobody will store. Either way the invoice is voided and re-issued for
 * signing (`voidAndReissueInvoiceForAmountEdit`). New strings, so uk/en via the
 * catalog (`russian-language.md`), inside a module otherwise not migrated yet.
 */
function SalaryPaymentFactBlock({
  fact,
  paidCurrency,
}: {
  fact: NonNullable<CascadePlan['sourcePaymentFact']>
  /** The currency the salary was PAID in (`plan.sourceCurrency`) — the numerator of the rate. */
  paidCurrency: string
}) {
  const locale = useLocale()
  // `paySalary` stamps `original_currency` together with `original_amount`, so
  // null is a legacy/defensive case — shown as a bare figure, never as «null».
  const currency = fact.originalCurrency ?? ''
  const oldAmount = fmtAmount(fact.oldOriginalAmount, currency)
  const newAmount = fmtAmount(fact.newOriginalAmount, currency)
  // COPY-M-2 — the rate by locale («41,25» in uk, never a bare «41.25» next to
  // «1 024,24»), with its pair so the admin can check it against what they
  // know: paid-currency units per one unit of the obligation («UAH/USD»). The
  // non-breaking space keeps the figure and its unit on one line at 320px.
  // Read only on the `recomputed` branch, where a rate was recorded by
  // definition (`resolveSalaryPaymentFactEdit`).
  //
  // COPY-M-7 — SIGNIFICANT digits, not decimal places. Four decimals read
  // fine at «41,25» and lose the rate entirely in the other direction: a
  // salary owed in UAH and paid in USDT gives «0,0241 USDT/UAH», which no
  // admin can check against the eight digits actually recorded. Six
  // significant digits keep «41,25» as it is and give the small rate its
  // meaning back.
  const rateFigure = formatNumber(Number(fact.exchangeRate), locale, {
    maximumSignificantDigits: 6,
  })
  const rate = currency ? `${rateFigure}\u00a0${paidCurrency}/${currency}` : rateFigure
  return (
    <div className="space-y-2">
      {fact.recomputed ? (
        <p
          className="rounded-md border border-primary/20 bg-primary/5 px-3 py-2.5 text-xs tabular-nums"
          data-testid="cascade-salary-obligation"
        >
          {/* COPY-M-1 — «зобов’язання», not «зарплата»: the field above is the
              paid salary row, and this is what was OWED; old → new, the same
              direction as every other row of this panel. */}
          <Trans>
            Зобов’язання за зарплатою: {oldAmount} → {newAmount} за курсом переказу {rate}
          </Trans>
        </p>
      ) : (
        <p
          className="flex items-start gap-1.5 text-xs text-amber-400"
          data-testid="cascade-salary-rate-missing"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>
            {/* COPY-M-4 — shown BEFORE saving, so future tense throughout. */}
            <Trans>
              Курс переказу не записано — зобов’язання залишиться {oldAmount}, зміниться лише
              виплачена сума
            </Trans>
          </span>
        </p>
      )}
      <p
        className="flex items-start gap-1.5 text-xs text-amber-400"
        data-testid="cascade-salary-invoice-reissue"
      >
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        <span>
          {/* COPY-M-3 — conditional: the server voids and re-issues only when
              an invoice exists (imported history may have none). COPY-H-1 —
              «співробітник» per the glossary. */}
          <Trans>
            Якщо рахунок уже виставлено, його буде анульовано — співробітник підпише новий
          </Trans>
        </span>
      </p>
    </div>
  )
}

export function CascadeImpactPanel({
  preview,
  isLoading,
  errorMessage,
  onRetry,
  staleMessage,
}: CascadeImpactPanelProps) {
  const { t } = useLingui()
  // A narrow live region, not the whole panel: announcing the entire table
  // again on every keystroke is worse for a screen-reader user than announcing
  // nothing. The status line changes, the table does not re-announce.
  //
  // COPY-M-8: it reports the OUTCOME, not merely that an answer arrived. The
  // refusal banner is not inside the live region, so on `editable: false` the
  // only thing a screen-reader user used to hear was «Предпросмотр обновлён» —
  // the opposite of what the screen says.
  //
  // QA-MED-1 (manual QA, live-reproduced): the same gap existed for a genuine
  // NETWORK failure — `errorMessage` renders a visible red banner + «Спробувати ще раз»
  // for sighted users, but this region fell through to the `''` branch below
  // (isLoading false, `preview` undefined on error), so a screen-reader user
  // heard nothing at all. Checked BEFORE `preview` — on error `preview` is
  // always undefined anyway, but the explicit branch keeps the precedence
  // honest as the two states evolve independently.
  const status = isLoading
    ? t`Перераховуємо пов’язані виплати…`
    : errorMessage
      ? errorMessage
      : preview && !preview.editable
        ? t`Правка суми цього рядка заборонена, причина нижче`
        : preview
          ? t`Передперегляд оновлено`
          : ''

  return (
    <div className="space-y-2" data-testid="cascade-impact-panel">
      <p
        className="sr-only"
        aria-live="polite"
        aria-atomic="true"
        data-testid="cascade-preview-status"
      >
        {status}
      </p>

      {isLoading && (
        <div className="space-y-1.5" data-testid="cascade-preview-loading">
          <Skeleton className="h-4 w-40" />
          <p className="text-xs text-muted-foreground">
            <Trans>Перераховуємо пов’язані виплати…</Trans>
          </p>
        </div>
      )}

      {/* COPY-M-7: stacks below `sm:`, exactly like the stale banner further
          down. Measured at 320px: an inline `shrink-0` button left the text a
          135px column and blew a 56-character sentence into five lines; the
          neighbour's `flex-col sm:flex-row` gives it 246px. Parity with an
          existing solution, not a new pattern — and the text stays as it is,
          because even trimmed to 33 characters it still wrapped to three lines
          in the narrow column. */}
      {!isLoading && errorMessage && (
        <div
          className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between sm:gap-3"
          data-testid="cascade-preview-error"
        >
          <span>{errorMessage}</span>
          {/* h-11 below `sm:` — the responsive rule's 44px touch target, not
              the 24px WCAG floor. Measured at 320/375: the default `size="sm"`
              button is 32px tall. */}
          <Button
            size="sm"
            variant="outline"
            onClick={onRetry}
            className="h-11 w-full shrink-0 sm:h-8 sm:w-auto"
            data-testid="cascade-preview-retry"
          >
            <Trans>Спробувати ще раз</Trans>
          </Button>
        </div>
      )}

      {!isLoading && !errorMessage && preview && !preview.editable && (
        <div
          className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-3 text-sm text-destructive"
          data-testid="cascade-blocked-banner"
        >
          <Ban className="h-4 w-4 shrink-0 mt-0.5" aria-hidden />
          <span>{cascadeBlockedReasonMessage(preview.blockedReason)}</span>
        </div>
      )}

      {!isLoading && !errorMessage && preview?.editable && preview.plan && (
        <>
          {staleMessage && (
            <div
              className="flex flex-col gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2.5 text-sm text-amber-400 sm:flex-row sm:items-center sm:justify-between"
              data-testid="cascade-stale-banner"
            >
              <span>{staleMessage}</span>
              <Button
                size="sm"
                variant="outline"
                onClick={onRetry}
                className="h-11 w-full sm:h-8 sm:w-auto"
                data-testid="cascade-refresh-preview"
              >
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                <Trans>Оновити перегляд</Trans>
              </Button>
            </div>
          )}

          {/* The plan stays visible under a stale banner, dimmed: the operator
              needs to see WHAT went out of date, not lose the context. */}
          <div
            className={cn(staleMessage && 'pointer-events-none opacity-60')}
            data-testid="cascade-plan-body"
          >
            {preview.plan.sourcePaymentFact ? (
              <SalaryPaymentFactBlock
                fact={preview.plan.sourcePaymentFact}
                paidCurrency={preview.plan.sourceCurrency}
              />
            ) : preview.plan.derivatives.length === 0 ? (
              <p
                className="rounded-md border border-primary/20 bg-primary/5 px-3 py-2.5 text-xs"
                data-testid="cascade-preview-empty"
              >
                <Trans>Ця сума не пов’язана з виплатами — перераховувати нема чого</Trans>
              </p>
            ) : (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  <Trans>Що зміниться при збереженні</Trans>
                </p>

                <p
                  className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums"
                  data-testid="cascade-source-amount"
                >
                  <span className="text-muted-foreground">
                    <Trans>Сума джерела:</Trans>
                  </span>
                  <span className="text-muted-foreground">
                    {fmtAmount(preview.plan.oldSourceAmount, preview.plan.sourceCurrency)}
                  </span>
                  <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="font-medium">
                    {fmtAmount(preview.plan.newSourceAmount, preview.plan.sourceCurrency)}
                  </span>
                </p>

                {preview.plan.sourceWarnings.map((w) => (
                  <WarningLine
                    key={w.code}
                    warning={w}
                    testId={`cascade-source-warning-${w.code}`}
                  />
                ))}

                <table className="w-full text-sm">
                  <thead className="hidden sm:table-header-group" data-testid="cascade-table-head">
                    <tr className="border-b border-border/50 text-xs text-muted-foreground">
                      <th scope="col" className="px-2 py-2 text-left font-medium">
                        <Trans>Отримувач</Trans>
                      </th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">
                        <Trans>Було → Стало</Trans>
                      </th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">
                        <Trans>Виплачено</Trans>
                      </th>
                      <th scope="col" className="px-2 py-2 text-right font-medium">
                        <Trans>До доплати</Trans>
                      </th>
                      <th scope="col" className="px-2 py-2 text-left font-medium">
                        <Trans>Статус</Trans>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.plan.derivatives.map((d) => (
                      <CascadeDerivativeRow key={d.id} derivative={d} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
