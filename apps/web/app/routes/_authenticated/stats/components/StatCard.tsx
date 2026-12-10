import { HelpCircle, TrendingDown, TrendingUp } from 'lucide-react'

import { cn } from '@/lib/utils'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Tooltip as UITooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'

// ── KPI card with tooltip ──────────────────────────────────────────────────────

export function StatCard({
  title,
  hint,
  value,
  sub,
  icon,
  color = 'default',
  trend,
  testId,
}: {
  title: string
  /** Hover-only tooltip; omit it and pass the text as `sub` when it must reach keyboard, screen reader and touch. */
  hint?: string
  /** Omit while the figure loads: a placeholder bar of the value's height stands in. */
  value?: string | undefined
  sub?: string
  icon: React.ReactNode
  color?: 'default' | 'green' | 'red' | 'blue' | 'yellow' | 'purple' | 'cyan'
  trend?: { value: number; label: string }
  testId?: string
}) {
  const colorMap: Record<string, string> = {
    default: 'text-foreground',
    green: 'text-green-500',
    red: 'text-red-500',
    blue: 'text-blue-500',
    yellow: 'text-yellow-500',
    purple: 'text-purple-500',
    cyan: 'text-cyan-500',
  }
  const bgMap: Record<string, string> = {
    default: 'bg-muted',
    green: 'bg-green-500/10',
    red: 'bg-red-500/10',
    blue: 'bg-blue-500/10',
    yellow: 'bg-yellow-500/10',
    purple: 'bg-purple-500/10',
    cyan: 'bg-cyan-500/10',
  }

  return (
    <Card data-slot="stat-card" {...(testId ? { 'data-testid': testId } : {})}>
      <CardContent className="@container pt-5">
        {/* The icon sits in the title row, so the value below gets the card's full width. */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            <p className="text-xs text-muted-foreground">{title}</p>
            {hint && (
              <TooltipProvider delayDuration={200}>
                <UITooltip>
                  <TooltipTrigger asChild>
                    <HelpCircle className="h-3 w-3 text-muted-foreground/50 cursor-help shrink-0" />
                  </TooltipTrigger>
                  <TooltipContent side="top" className="max-w-56 text-xs leading-relaxed">
                    {hint}
                  </TooltipContent>
                </UITooltip>
              </TooltipProvider>
            )}
          </div>
          <div
            data-slot="stat-icon"
            className={cn('rounded-lg p-2 shrink-0', bgMap[color], colorMap[color])}
          >
            {icon}
          </div>
        </div>
        <div className="mt-1 space-y-1">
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
          {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
          {trend && (
            <div
              className={cn(
                'flex items-center gap-1 text-xs font-medium',
                trend.value >= 0 ? 'text-green-500' : 'text-red-500',
              )}
            >
              {trend.value >= 0 ? (
                <TrendingUp className="h-3 w-3" />
              ) : (
                <TrendingDown className="h-3 w-3" />
              )}
              {trend.value >= 0 ? '+' : ''}
              {trend.value.toFixed(1)}% {trend.label}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
