import type React from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, formatMonthLabel } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { useLocale } from '@/lib/i18n'
import type { CreateDraft } from '../../../create-drafts'
import { clock, draftMoney } from '../../../draft-view'
import { typeLabel } from './shared'

/** What was sent, as a record: it has no controls, because it can no longer be changed. */
export function DraftRecord({ draft }: { draft: CreateDraft }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const role = useAuth().user?.role
  const { form, names, type } = draft
  const day = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(
    draft.sentAt,
  )
  const time = clock(draft.sentAt, locale)
  const rows: [label: string, value: string | null][] = [
    [t`Дата`, form.txDate && formatDate(form.txDate, locale)],
    [t`Причина давньої дати`, form.backdateReason],
    [t`Проєкт`, names.project],
    [t`Категорія`, type === 'EXPENSE' ? form.category : null],
    [t`Отримувач`, names.receiver],
    [t`Хто оплатив`, names.payer],
    [t`Місяць`, type === 'SALARY' ? formatMonthLabel(form.salaryMonth, locale) : null],
    [t`Опис`, form.notes || t`Без опису`],
    [t`Чек`, form.receipt.fileName || form.receipt.externalUrl],
  ]
  return (
    <div className="space-y-5 pb-2" data-testid="create-transaction-record">
      <div className="space-y-1 text-center sm:text-left">
        <p className="text-[34px] font-bold leading-10 tabular-nums">
          {draftMoney(draft, locale, role)}
        </p>
        <p className="text-base">{typeLabel(type, i18n)}</p>
      </div>
      <p className="text-[13px] leading-5 text-muted-foreground">
        <Trans>
          Надіслано {day} о {time}
        </Trans>
        <br />
        <Trans>Змінити не можна</Trans>
      </p>
      <dl className="divide-y divide-border overflow-hidden rounded-lg border border-border">
        {rows.map(([label, value]) => value && <Row key={label} label={label} value={value} />)}
      </dl>
    </div>
  )
}

const Row = ({ label, value }: { label: string; value: string }): React.JSX.Element => (
  <div className="flex min-h-12 items-center gap-3 px-4 py-2">
    <dt className="w-[88px] shrink-0 text-[13px] text-muted-foreground">{label}</dt>
    <dd className="min-w-0 flex-1 text-base [overflow-wrap:anywhere]">{value}</dd>
  </div>
)
