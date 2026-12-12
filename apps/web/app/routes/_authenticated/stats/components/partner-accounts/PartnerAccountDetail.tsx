import { useState } from 'react'
import { HelpCircle } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { PartnerAccountDto } from '@crm/shared'

import { translateApiError } from '@/lib/axios-utils'
import { SegmentedToggle } from '@/components/ui/segmented-toggle'
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table'
import { LateLegacyRows } from './LateLegacyRows'
import { PartnerAccountMarkers } from './PartnerAccountMarkers'
import { PartnerBalanceFigure } from './PartnerBalanceFigure'
import {
  cutoffMonthLabel,
  formatPartnerAmount,
  groupDrilldown,
  partnerStatus,
  type DrilldownGrouping,
} from './partner-format'

export type PartnerViewer = 'ADMIN' | 'MANAGER'

/** §4.2 item 1: one sentence on who owes whom; none while the balance is unknown. */
export function DirectionSentence({
  account,
  viewer,
}: {
  account: PartnerAccountDto
  viewer: PartnerViewer
}) {
  const status = partnerStatus(account)
  if (status.unknown) return null
  // partnerStatus reports a null balance as unknown, so the `?? 0` never applies here.
  const cents = Math.round(Math.abs(account.balance ?? 0) * 100)
  // ADMIN wording matches the row sentence (owner 2026-12-10). Owner 2026-12-12: the MANAGER's
  // sentence names CheekyCheeseIT (brand literal, proper-noun carve-out as in `FromTo`) and the
  // amount, because it is the only indicator on his page.
  const amount = formatPartnerAmount(cents / 100, { approximate: status.stale })
  let text
  if (cents === 0) text = <Trans>Розраховано</Trans>
  else if (status.negative)
    text =
      viewer === 'ADMIN' ? (
        <Trans>Менеджер винен вам</Trans>
      ) : (
        <Trans>Ви винні CheekyCheeseIT {amount}</Trans>
      )
  else
    text =
      viewer === 'ADMIN' ? (
        <Trans>Ви винні менеджеру</Trans>
      ) : (
        <Trans>CheekyCheeseIT винна вам {amount}</Trans>
      )
  return <p className="text-sm text-foreground">{text}</p>
}

/** §6.2 item 4/5: why the balance is unknown (ADMIN wording; the MANAGER gets §5's alert). */
export function LegacyErrorText({ account }: { account: PartnerAccountDto }) {
  return account.legacyError ? (
    <>
      {translateApiError(account.legacyError, undefined)}.{' '}
      <Trans>Баланс не показується, доки це не виправлено.</Trans>
    </>
  ) : (
    <Trans>Попередній баланс недоступний.</Trans>
  )
}

/** §4.2 item 3: the earned breakdown, by project or by period; the total is the API's figure. */
function EarnedBreakdown({ account }: { account: PartnerAccountDto }) {
  const { t } = useLingui()
  const [by, setBy] = useState<DrilldownGrouping>('project')
  const groups = groupDrilldown(account.drilldown, by)
  return (
    <div className="space-y-3">
      <SegmentedToggle
        value={by}
        onChange={setBy}
        size="sm"
        ariaLabel={t`Розбивка зароблених сум`}
        testId="partner-breakdown"
        // Stryker disable next-line StringLiteral: layoutId only scopes framer-motion's sliding-pill animation between toggles; it reaches no DOM attribute, and happy-dom runs no animation.
        layoutId={`partner-breakdown-${account.userId}`}
        options={[
          { value: 'project', label: t`За проєктами` },
          { value: 'period', label: t`За періодами` },
        ]}
      />
      <Table className="text-sm">
        <TableBody>
          {groups.length === 0 ? (
            <TableRow>
              <TableCell colSpan={2} className="text-muted-foreground">
                <Trans>Зароблених сум ще немає</Trans>
              </TableCell>
            </TableRow>
          ) : (
            groups.map((g) => (
              <TableRow key={g.key}>
                <TableCell>{g.label}</TableCell>
                <TableCell className="text-right">
                  <PartnerBalanceFigure value={g.earned} />
                </TableCell>
              </TableRow>
            ))
          )}
          <TableRow className="font-semibold">
            <TableCell>
              <Trans>Разом</Trans>
            </TableCell>
            <TableCell className="text-right">
              <PartnerBalanceFigure value={account.earned} className="font-semibold" />
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  )
}

function EquationRow({
  op,
  label,
  hint,
  children,
}: {
  op: string
  label: React.ReactNode
  hint?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5">
      <dt className="min-w-0 text-sm text-foreground">
        <span aria-hidden="true" className="mr-1.5 inline-block w-3 text-muted-foreground">
          {op}
        </span>
        {label}
        {hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
      </dt>
      <dd className="flex shrink-0 items-center gap-2 text-sm">{children}</dd>
    </div>
  )
}

/** The account body shared by the ADMIN sheet (§4) — equation, late rows, breakdown. */
export function PartnerAccountDetail({
  account,
  viewer,
  people = new Map(),
}: {
  account: PartnerAccountDto
  viewer: PartnerViewer
  people?: ReadonlyMap<string, string>
}) {
  const status = partnerStatus(account)
  const month = cutoffMonthLabel()
  const lateRows = viewer === 'ADMIN' ? (account.lateLegacyRows ?? []) : []
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">{account.displayName}</h3>
        <PartnerAccountMarkers account={account} />
        <DirectionSentence account={account} viewer={viewer} />
        {status.unknown && (
          <p className="flex gap-1.5 text-xs text-muted-foreground">
            <HelpCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              <LegacyErrorText account={account} />
            </span>
          </p>
        )}
      </div>

      {/* Two <dl>s: the late-rows table is not a dt/dd, so it sits between them, under the first row. */}
      <div className="divide-y divide-border">
        <div>
          <dl>
            <EquationRow
              op=""
              label={<Trans>Попередній баланс</Trans>}
              hint={<Trans>Частка менеджера в спільних грошах адмінів до {month}.</Trans>}
            >
              <PartnerBalanceFigure value={account.legacy} />
            </EquationRow>
          </dl>
          {lateRows.length > 0 && (
            <div className="pb-2">
              <LateLegacyRows
                rows={lateRows}
                people={new Map([...people, [account.userId, account.displayName]])}
              />
            </div>
          )}
        </div>
        <dl className="divide-y divide-border">
          <EquationRow
            op="+"
            label={<Trans>Зароблено</Trans>}
            hint={
              <Trans>Частка прибутку з проєктів від {month}, мінус розрахунки менеджера.</Trans>
            }
          >
            <PartnerBalanceFigure value={account.earned} />
          </EquationRow>
          <EquationRow
            op={'−'}
            label={<Trans>На руках</Trans>}
            hint={<Trans>Гроші, які менеджер отримав і ще не передав або не витратив.</Trans>}
          >
            <PartnerBalanceFigure value={account.inHand} />
          </EquationRow>
          <EquationRow op="=" label={<Trans>Баланс</Trans>}>
            <PartnerBalanceFigure
              value={status.unknown ? null : account.balance}
              approximate={status.stale}
              emphasis="strong"
            />
          </EquationRow>
        </dl>
      </div>

      <section className="space-y-2">
        <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          <Trans>Зароблено</Trans>
        </h4>
        <EarnedBreakdown account={account} />
      </section>
    </div>
  )
}
