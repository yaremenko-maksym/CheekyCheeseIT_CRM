import { cn } from '@/lib/utils'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

// ── Balance card of the MANAGER view ───────────────────────────────────────────

export function StatCard({
  title,
  value,
  icon,
  color,
  testId,
}: {
  title: string
  /** Omit while the figure loads: a placeholder bar of the value's height stands in. */
  value?: string | undefined
  icon: React.ReactNode
  color: 'red' | 'blue'
  testId?: string
}) {
  const colorMap = { red: 'text-red-500', blue: 'text-blue-500' }
  const bgMap = { red: 'bg-red-500/10', blue: 'bg-blue-500/10' }

  return (
    <Card data-slot="stat-card" {...(testId ? { 'data-testid': testId } : {})}>
      <CardContent className="@container pt-5">
        {/* The icon sits in the title row, so the value below gets the card's full width. */}
        <div className="flex items-start justify-between gap-2">
          <p className="text-xs text-muted-foreground">{title}</p>
          <div
            data-slot="stat-icon"
            className={cn('rounded-lg p-2 shrink-0', bgMap[color], colorMap[color])}
          >
            {icon}
          </div>
        </div>
        <div className="mt-1">
          {value === undefined ? (
            // Same 32px line as the value, so the card keeps its loaded height while it loads.
            <Skeleton data-slot="stat-value-skeleton" className="h-8 w-32" />
          ) : (
            <p
              data-slot="stat-value"
              // One line: a money figure never wraps or truncates. Sized by the card, not the viewport,
              // in three steps so the figure is as large as fits. Room needed (Inter, bold, tabular):
              // a signed 8-digit amount (15 chars) ~205px at text-2xl, ~171px at text-xl; the same
              // with the stale `≈ ` prefix (17 chars) ~235px and ~196px. So a figure over 15 chars
              // steps up later. leading-8 at every size: the card is as tall at text-lg as at
              // text-2xl, so one skeleton height fits every width.
              // shortcut: fit verified up to signed 8-digit amounts (`-$12,345,678.90`, and with the
              // stale `≈ ` prefix); a 9-10 digit one runs past the card padding at text-lg on the
              // narrowest cards (no wrap, no ellipsis). Switch to a compact format ($123.4M) when
              // totals reach 9 digits.
              className={cn(
                'text-lg leading-8 font-bold tabular-nums whitespace-nowrap',
                value.length > 15
                  ? '@min-[13rem]:text-xl @min-[16rem]:text-2xl'
                  : '@min-[11rem]:text-xl @min-[13rem]:text-2xl',
                colorMap[color],
              )}
            >
              {value}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
