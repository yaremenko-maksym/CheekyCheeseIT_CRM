import { Trans } from '@lingui/react/macro'
import {
  RecordField,
  RecordFields,
  RecordList,
  RecordSection,
} from '@/components/user-profile/RecordSection'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { FACT_LINE, FACTS } from './MemberFacts'

/**
 * Rows of people or projects that are on their way, on the height of the real ones. `facts`: the
 * viewer opens no profiles, so a member row has its email, Telegram and phone under the role.
 */
export function TeamRowsSkeleton({ rows, facts }: { rows: number; facts?: boolean }) {
  return (
    <RecordList>
      {Array.from({ length: rows }, (_, at) => (
        <li key={at} data-testid="team-skeleton-row">
          <div
            className={cn(
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'grid grid-cols-[36px_1fr] content-start gap-x-2 px-4 pt-3',
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              facts ? 'h-[54px]' : 'h-[84px]',
            )}
          >
            <Skeleton className="row-span-3 size-9 rounded-full" />
            <Skeleton className="my-1 h-4 w-2/5" />
            <Skeleton className="my-1 h-2.5 w-1/5" />
            {facts ? null : <Skeleton className="my-1 h-2.5 w-3/5" />}
          </div>
          {facts ? (
            <div data-testid="skeleton-facts" className={FACTS}>
              {
                // Stryker disable next-line StringLiteral: a hidden placeholder, only the widths of its lines
                ['w-3/5', 'w-2/5', 'w-1/2'].map((width) => (
                  <div key={width} className={FACT_LINE}>
                    <Skeleton
                      // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                      className={cn('h-2.5', width)}
                    />
                  </div>
                ))
              }
            </div>
          ) : null}
        </li>
      ))}
    </RecordList>
  )
}

const Value = ({ className }: { className?: string }) => (
  <Skeleton
    // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
    className={cn('my-1 h-3.5 w-40 max-w-full sm:h-3', className)}
  />
)

/**
 * The sections of a team before it is there: the real titles, keys and tracks, empty values. The
 * lines it will have are known from the list, or are a guess: `drop` and `notes` have one each, an
 * HR and a member one per person.
 */
export function TeamLoadingSkeleton({
  facts,
  drop,
  notes,
  hrs,
  members,
}: {
  facts: boolean
  drop: boolean
  notes: boolean
  hrs: number
  members: number
}) {
  return (
    <div data-testid="team-loading">
      <p role="status" className="sr-only">
        <Trans>Завантажуємо команду</Trans>
      </p>
      <div aria-hidden className="space-y-4">
        <RecordSection title={<Trans>Про команду</Trans>}>
          <RecordFields>
            {drop ? (
              <RecordField label={<Trans>Дроп</Trans>}>
                <Value />
              </RecordField>
            ) : null}
            <RecordField label={<Trans>Сеньйор</Trans>}>
              <Value />
            </RecordField>
            <RecordField label={<Trans>HR</Trans>}>
              <div className="grid gap-1 pointer-coarse:gap-[22px]">
                {Array.from({ length: hrs }, (_, at) => (
                  <div key={at} data-testid="skeleton-hr">
                    <Value />
                  </div>
                ))}
              </div>
            </RecordField>
            <RecordField label={<Trans>Статус</Trans>}>
              {/* The badge is 2 px higher than a line of text. */}
              <Value className="h-4 sm:h-3.5" />
            </RecordField>
            <RecordField label={<Trans>Створено</Trans>}>
              <Value />
            </RecordField>
            {notes ? (
              <RecordField label={<Trans>Нотатки</Trans>}>
                <Value />
              </RecordField>
            ) : null}
          </RecordFields>
        </RecordSection>
        <RecordSection title={<Trans>Учасники</Trans>}>
          <TeamRowsSkeleton rows={members} facts={facts} />
        </RecordSection>
      </div>
    </div>
  )
}
