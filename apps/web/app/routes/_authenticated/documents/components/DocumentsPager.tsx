import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { PAGE_SIZE, pageSlots } from '../documents-list'

const BUTTON =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class; the E2E measures it
  'h-8 min-w-8 px-2 text-[13px] tabular-nums aria-disabled:cursor-not-allowed aria-disabled:opacity-45 pointer-coarse:h-11 pointer-coarse:min-w-11'

/** Desktop pages of 50 (spec §4, 3a): the range, then the pages, right-aligned. */
export function DocumentsPager({
  page,
  pages,
  totalItems,
  onPage,
}: {
  page: number
  pages: number
  totalItems: number
  onPage: (page: number) => void
}) {
  const { t } = useLingui()
  const from = (page - 1) * PAGE_SIZE + 1
  const to = Math.min(page * PAGE_SIZE, totalItems)
  // An arrow at its end stays focusable: `disabled` would drop the focus of the press that got here.
  const go = (next: number) => {
    if (next >= 1 && next <= pages) onPage(next)
  }
  return (
    <div data-testid="documents-pager" className="flex items-center justify-end gap-1.5">
      <p role="status" className="mr-2 text-[13px] tabular-nums text-muted-foreground">
        <Trans>
          З {from} до {to} із {totalItems}
        </Trans>
      </p>
      <Button
        type="button"
        variant="secondary"
        className={BUTTON}
        aria-disabled={page === 1 || undefined}
        aria-label={t`Попередня сторінка`}
        onClick={() => go(page - 1)}
      >
        <ChevronLeft aria-hidden className="h-4 w-4" />
      </Button>
      {pageSlots(page, pages).map((slot) =>
        typeof slot === 'number' ? (
          <Button
            key={slot}
            type="button"
            variant={
              // Stryker disable next-line ConditionalExpression,EqualityOperator: colour only; `aria-current` below carries the state
              slot === page
                ? // Stryker disable next-line StringLiteral: colour only; `aria-current` below carries the state
                  'default'
                : // Stryker disable next-line StringLiteral: colour only; `aria-current` below carries the state
                  'secondary'
            }
            className={BUTTON}
            aria-current={slot === page ? 'page' : undefined}
            aria-label={t`Сторінка ${slot}`}
            onClick={() => onPage(slot)}
          >
            {slot}
          </Button>
        ) : (
          // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class; the E2E measures it
          <span key={slot} aria-hidden className={cn(BUTTON, 'pointer-coarse:min-w-8')} />
        ),
      )}
      <Button
        type="button"
        variant="secondary"
        className={BUTTON}
        aria-disabled={page === pages || undefined}
        aria-label={t`Наступна сторінка`}
        onClick={() => go(page + 1)}
      >
        <ChevronRight aria-hidden className="h-4 w-4" />
      </Button>
    </div>
  )
}
