import { useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, formatMonthLabel, type PartnerAccountDto } from '@crm/shared'

import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { TYPE_LABEL_MESSAGES, fmtAmount } from '../../../finance/constants'
import { PartnerBalanceFigure } from './PartnerBalanceFigure'
import { LEGACY_LAST_MONTH, activeLocale } from './partner-format'

type LateRow = NonNullable<PartnerAccountDto['lateLegacyRows']>[number]

const FIRST_ROWS = 5
// A module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see TxDateField).
const HEADING = msg`Пізні записи за {month} і раніше ({count, plural, one {# запис} few {# записи} many {# записів} other {# запису}})`

/** §4.4: late November-period rows under the Earlier-balance line (ADMIN viewer only). */
export function LateLegacyRows({
  rows,
  people,
}: {
  rows: LateRow[]
  /** userId → displayName; an unresolved id renders «—». */
  people: ReadonlyMap<string, string>
}) {
  const { i18n } = useLingui()
  const [all, setAll] = useState(false)
  if (rows.length === 0) return null
  const count = rows.length
  // The heading counts transactions: a transfer between the two partners is one entry, two rows.
  const entries = new Set(rows.map((r) => r.transactionId)).size
  const sorted = [...rows].sort((a, b) => b.txDate.localeCompare(a.txDate))
  const shown = all ? sorted : sorted.slice(0, FIRST_ROWS)
  const locale = activeLocale()
  const view = shown.map((r) => ({
    // One transfer between the two partners yields a row per holding: key on both ids.
    id: `${r.transactionId}:${r.userId}`,
    date: formatDate(r.txDate, locale, 'shortYYUtc'),
    person: people.get(r.userId) ?? '—',
    type:
      r.type in TYPE_LABEL_MESSAGES
        ? i18n._(TYPE_LABEL_MESSAGES[r.type as keyof typeof TYPE_LABEL_MESSAGES])
        : r.type,
    amount: fmtAmount(r.amount, r.currency),
    usd: r.usd,
  }))

  return (
    // The block is the container: the table needs ~377px, and the drawer's content box can be
    // narrower than the viewport suggests, so the switch follows the width, not the device.
    <div
      className="@container space-y-2 border-l-2 border-border pl-3"
      data-testid="partner-account-late-rows"
    >
      <p className="text-xs font-medium text-foreground">
        {i18n._(HEADING.id, {
          month: formatMonthLabel(LEGACY_LAST_MONTH, locale),
          count: entries,
        })}
      </p>
      <p className="text-xs text-muted-foreground">
        <Trans>
          Ці записи належать до листопада 2026 або раніше, але внесені з 1 грудня. Вони змінюють
          попередній баланс.
        </Trans>
      </p>
      {/* Below the width the table needs (24rem), the stacked list; from it on, the table. */}
      <div className="@min-[24rem]:hidden" data-testid="partner-account-late-rows-list">
        <ul className="space-y-2">
          {view.map((r) => (
            <li key={r.id} className="text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-foreground">
                  {r.date} · {r.person}
                </span>
                <PartnerBalanceFigure value={r.usd} />
              </div>
              <div className="text-muted-foreground">
                {r.type} · {r.amount}
              </div>
            </li>
          ))}
        </ul>
      </div>
      <div className="hidden @min-[24rem]:block" data-testid="partner-account-late-rows-table">
        <Table className="text-xs">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">
                <Trans>Дата</Trans>
              </TableHead>
              <TableHead scope="col">
                <Trans>Особа</Trans>
              </TableHead>
              <TableHead scope="col">
                <Trans>Тип</Trans>
              </TableHead>
              <TableHead scope="col" className="text-right">
                <Trans>Сума</Trans>
              </TableHead>
              <TableHead scope="col" className="text-right">
                <Trans>Вплив, USD</Trans>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="whitespace-nowrap">{r.date}</TableCell>
                <TableCell>{r.person}</TableCell>
                <TableCell>{r.type}</TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">
                  {r.amount}
                </TableCell>
                <TableCell className="text-right">
                  <PartnerBalanceFigure value={r.usd} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {count > FIRST_ROWS && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
        >
          <Trans>Показати всі ({count})</Trans>
        </Button>
      )}
    </div>
  )
}
