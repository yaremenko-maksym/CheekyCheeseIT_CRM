import type { ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Pencil, Plus } from 'lucide-react'
import { formatDate, type Legend } from '@crm/shared'
import { resolveLegendAuthor } from '@/components/projects/legend-author'
import { useLocale } from '@/lib/i18n'
import { ClampedText } from '@/routes/_authenticated/projects/components/ClampedText'
import { InfoRow, NotSet, Section } from '@/routes/_authenticated/projects/components/Section'
import { EMPTY, HEADER_ACTION } from './styles'

export type LegendFormKind = 'persona' | 'cover' | 'entry'

interface CardProps {
  legend: Legend | null
  /** Absent for a viewer the API gives no legend: there is nothing they could write. */
  onOpen: ((form: LegendFormKind) => void) | undefined
}

function EditAction({
  filled,
  label,
  onClick,
}: {
  filled: boolean
  label: string
  onClick: () => void
}) {
  return (
    <button type="button" aria-label={label} className={HEADER_ACTION} onClick={onClick}>
      <Pencil aria-hidden className="size-4" />
      {filled ? <Trans>Редагувати</Trans> : <Trans>Заповнити</Trans>}
    </button>
  )
}

const Value = ({ children }: { children: ReactNode }) => children || <NotSet />

export function PersonaCard({ legend, onOpen }: CardProps) {
  const { t } = useLingui()
  const locale = useLocale()
  return (
    <Section
      title={<Trans>Персона</Trans>}
      testId="legend-persona-block"
      action={
        onOpen ? (
          <EditAction
            filled={legend !== null}
            label={legend ? t`Редагувати персону` : t`Заповнити персону`}
            onClick={() => onOpen('persona')}
          />
        ) : null
      }
    >
      {legend ? (
        <dl>
          <InfoRow label={<Trans>ПІБ</Trans>}>{legend.fullName}</InfoRow>
          <InfoRow label={<Trans>Дата народження</Trans>}>
            <Value>{legend.dateOfBirth && formatDate(legend.dateOfBirth, locale)}</Value>
          </InfoRow>
          <InfoRow label={<Trans>Адреса</Trans>}>
            <Value>{legend.address}</Value>
          </InfoRow>
          <InfoRow label={<Trans>Хобі</Trans>}>
            <Value>{legend.hobbies}</Value>
          </InfoRow>
        </dl>
      ) : (
        <p className={EMPTY}>
          <Trans>Персону ще не заповнено</Trans>
        </p>
      )}
    </Section>
  )
}

export function CoverCard({ legend, onOpen }: CardProps) {
  const { t } = useLingui()
  const cover =
    legend && (legend.presentedRole || legend.presentedStack || legend.backstory) ? legend : null
  return (
    <Section
      title={<Trans>Кавер-сторі</Trans>}
      testId="legend-cover-block"
      action={
        onOpen ? (
          <EditAction
            filled={cover !== null}
            label={cover ? t`Редагувати кавер-сторі` : t`Заповнити кавер-сторі`}
            onClick={() => onOpen('cover')}
          />
        ) : null
      }
    >
      {cover ? (
        <dl>
          <InfoRow label={<Trans>Посада для клієнта</Trans>}>
            <Value>{cover.presentedRole}</Value>
          </InfoRow>
          <InfoRow label={<Trans>Стек для клієнта</Trans>}>
            <Value>{cover.presentedStack}</Value>
          </InfoRow>
          <InfoRow label={<Trans>Бекстори</Trans>}>
            {cover.backstory ? (
              <div className="-my-1">
                <ClampedText text={cover.backstory} />
              </div>
            ) : (
              <NotSet />
            )}
          </InfoRow>
        </dl>
      ) : (
        <p className={EMPTY}>
          <Trans>Кавер-сторі ще не заповнено</Trans>
        </p>
      )}
    </Section>
  )
}

/** The newest entry first; the API sends them from the oldest. */
export function JournalCard({ legend, onOpen }: CardProps) {
  const { i18n } = useLingui()
  const locale = useLocale()
  const entries = [...(legend?.entries ?? [])].reverse()
  return (
    <Section
      title={<Trans>Журнал подій</Trans>}
      testId="legend-journal-block"
      action={
        onOpen ? (
          <button
            type="button"
            className={HEADER_ACTION}
            data-testid="legend-entry-add-btn"
            onClick={() => onOpen('entry')}
          >
            <Plus aria-hidden className="size-4" />
            <Trans>Додати запис</Trans>
          </button>
        ) : null
      }
    >
      {entries.length > 0 ? (
        <ol>
          {entries.map((entry) => (
            <li
              key={entry.id}
              data-testid="legend-entry-item"
              className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-4 border-t border-border/60 py-2.5 text-[15px] leading-[22px]"
            >
              <span className="tabular-nums text-muted-foreground">
                {formatDate(entry.eventDate ?? entry.createdAt, locale)}
              </span>
              <div className="min-w-0 wrap-anywhere">
                <p className="whitespace-pre-wrap">{entry.text}</p>
                <p className="text-[13px] leading-[18px] text-muted-foreground">
                  {resolveLegendAuthor(i18n, entry.authorName)}
                </p>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className={EMPTY}>
          <Trans>Записів ще немає</Trans>
        </p>
      )}
    </Section>
  )
}
