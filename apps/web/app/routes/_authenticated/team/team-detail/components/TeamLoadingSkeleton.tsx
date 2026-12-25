import { Trans } from '@lingui/react/macro'
import {
  RecordField,
  RecordFields,
  RecordList,
  RecordSection,
} from '@/components/user-profile/RecordSection'
import { Skeleton } from '@/components/ui/skeleton'

/** Rows of people or projects that are on their way, on the height of the real ones. */
export function TeamRowsSkeleton({ rows }: { rows: number }) {
  return (
    <RecordList>
      {Array.from({ length: rows }, (_, at) => (
        <li key={at} data-testid="team-skeleton-row">
          <div className="grid h-[84px] grid-cols-[36px_1fr] content-start gap-x-2 px-4 py-3">
            <Skeleton className="row-span-3 size-9 rounded-full" />
            <Skeleton className="my-1 h-4 w-2/5" />
            <Skeleton className="my-1 h-2.5 w-1/5" />
            <Skeleton className="my-1 h-2.5 w-3/5" />
          </div>
        </li>
      ))}
    </RecordList>
  )
}

const Value = () => <Skeleton className="my-1 h-3.5 w-40 max-w-full" />

/** The sections of a team before it is there: the real titles, keys and tracks, empty values. */
export function TeamLoadingSkeleton() {
  return (
    <div data-testid="team-loading">
      <p role="status" className="sr-only">
        <Trans>Завантажуємо команду</Trans>
      </p>
      <div aria-hidden className="space-y-4">
        <RecordSection title={<Trans>Про команду</Trans>}>
          <RecordFields>
            <RecordField label={<Trans>Сеньйор</Trans>}>
              <Value />
            </RecordField>
            <RecordField label={<Trans>HR</Trans>}>
              <Value />
            </RecordField>
            <RecordField label={<Trans>Статус</Trans>}>
              <Value />
            </RecordField>
            <RecordField label={<Trans>Створено</Trans>}>
              <Value />
            </RecordField>
          </RecordFields>
        </RecordSection>
        <RecordSection title={<Trans>Учасники</Trans>}>
          <TeamRowsSkeleton rows={3} />
        </RecordSection>
      </div>
    </div>
  )
}
