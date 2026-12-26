import { useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatMonthLabel, type PartnerAccountsListDto, type UncountedProfitRow } from '@crm/shared'

import { Button } from '@/components/ui/button'
import { TYPE_LABEL_MESSAGES, fmtAmount } from '../../../finance/constants'
import { activeLocale } from './partner-format'

const FIRST_ROWS = 5
// A module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see TxDateField).
const HEADING = msg`Не враховано в сумах ({count, plural, one {# запис} few {# записи} many {# записів} other {# запису}})`
const REASON: Record<UncountedProfitRow['reason'], ReturnType<typeof msg>> = {
  NO_SHARES: msg`не збережено частку сеньйора або дропа`,
  NO_MANAGER_SHARE: msg`не збережено частку менеджера`,
}

/** A part that is not known is left out with its comma. */
const joined = (...parts: (string | null)[]) => parts.filter(Boolean).join(', ')

/** Backlog 509: the profit rows no `earned` counts, so a low figure is not silent (ADMIN only). */
export function UncountedRows({
  rows,
  people,
}: {
  rows: PartnerAccountsListDto['uncountedRows']
  /** userId → displayName. */
  people: ReadonlyMap<string, string>
}) {
  const { i18n, t } = useLingui()
  const [all, setAll] = useState(false)
  if (rows.length === 0) return null
  const count = rows.length
  const locale = activeLocale()
  return (
    <div
      className="space-y-2 border-t border-border pt-4"
      data-testid="partner-accounts-uncounted-rows"
    >
      <h4 className="text-sm font-medium text-foreground">{i18n._(HEADING.id, { count })}</h4>
      <p className="text-xs text-muted-foreground">
        <Trans>
          Ці записи належать до прибутку, але в них бракує частки, тому «Зароблено» і чистий
          прибуток проєктів можуть бути неточними.
        </Trans>
      </p>
      <ul className="space-y-2">
        {(all ? rows : rows.slice(0, FIRST_ROWS)).map((r) => (
          <li key={r.transactionId} className="text-xs">
            <div className="flex justify-between gap-3">
              <span className="min-w-0 [overflow-wrap:anywhere] text-foreground">
                {joined(r.projectName, formatMonthLabel(r.periodMonth, locale))}
              </span>
              <span className="whitespace-nowrap tabular-nums">
                {fmtAmount(r.amount, r.currency)}
              </span>
            </div>
            <div className="text-muted-foreground">
              {joined(
                r.type in TYPE_LABEL_MESSAGES
                  ? i18n._(TYPE_LABEL_MESSAGES[r.type as keyof typeof TYPE_LABEL_MESSAGES])
                  : r.type,
                i18n._(REASON[r.reason]),
                r.managerId && (people.get(r.managerId) ?? t`Невідома особа`),
              )}
            </div>
          </li>
        ))}
      </ul>
      {count > FIRST_ROWS && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-3 h-11 lg:pointer-fine:h-9"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
        >
          {all ? <Trans>Показати менше</Trans> : <Trans>Показати всі ({count})</Trans>}
        </Button>
      )}
    </div>
  )
}
