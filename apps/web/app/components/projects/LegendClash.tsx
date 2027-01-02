import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate } from '@crm/shared'
import type { LegendChangedError, LegendField } from '@/hooks/use-legend'
import { useLocale } from '@/lib/i18n'

const LABELS: Record<LegendField, MessageDescriptor> = {
  fullName: msg`ПІБ`,
  dateOfBirth: msg`Дата народження`,
  address: msg`Адреса`,
  presentedRole: msg`Посада для клієнта`,
  presentedStack: msg`Стек для клієнта`,
  backstory: msg`Бекстори`,
  hobbies: msg`Хобі`,
  notes: msg`Примітки`,
}

/** What somebody else wrote into the fields of an open legend form. The user decides by saving again. */
export function LegendClash({ clash }: { clash: LegendChangedError }) {
  const { i18n } = useLingui()
  const locale = useLocale()
  return (
    <div
      role="alert"
      data-testid="legend-clash"
      className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-[15px] leading-5"
    >
      <p>
        <Trans>
          Поки ви писали, ці поля змінив хтось інший. Нічого не надіслано. Збережіть ще раз, щоб
          замінити їх вашим текстом.
        </Trans>
      </p>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-[13px] leading-[18px]">
        {clash.fields.map((field) => {
          const value = clash.now[field]
          return (
            <div key={field} className="contents">
              <dt className="text-muted-foreground">{i18n._(LABELS[field])}</dt>
              <dd className="whitespace-pre-wrap wrap-anywhere">
                {!value ? (
                  <Trans>Не вказано</Trans>
                ) : field === 'dateOfBirth' ? (
                  formatDate(value, locale)
                ) : (
                  value
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </div>
  )
}
