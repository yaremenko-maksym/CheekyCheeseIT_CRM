import { useLingui } from '@lingui/react/macro'
import { ArrowDown, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode, type TouchEvent } from 'react'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useAnyDialogOpen } from '@/hooks/use-any-dialog-open'
import { cn } from '@/lib/utils'

// Pull distance (after damping) that arms a refresh, and the cap on the drawn indicator.
const ARM_DISTANCE = 64
const MAX_PULL = 96
const DAMPING = 0.5
const HOLD_HEIGHT = 50
const DONE_VISIBLE_MS = 1000

type Phase = 'idle' | 'pulling' | 'armed' | 'refreshing' | 'done'

interface PullToRefreshProps {
  /** Refetches the list's own query. Must never reload the page. */
  onRefresh: () => Promise<unknown>
  children: ReactNode
}

/**
 * Pull-to-refresh on the list scroller, phone only. Inert on tablet and desktop, while a dialog
 * or sheet is open, and while a refresh is running. It never calls `location.reload`.
 */
export function PullToRefresh({ onRefresh, children }: PullToRefreshProps) {
  const { t } = useLingui()
  const device = useDeviceClass()
  const dialogOpen = useAnyDialogOpen()
  const [phase, setPhase] = useState<Phase>('idle')
  const [distance, setDistance] = useState(0)
  const startY = useRef<number | null>(null)
  const distanceRef = useRef(0)
  // Stryker disable next-line BooleanLiteral: the effect below sets it true before any touch or refresh can run, so the initial value is never read
  const mounted = useRef(true)
  const doneTimer = useRef<number | undefined>(undefined)
  const inert = device !== 'mobile' || dialogOpen || phase === 'refreshing'

  useEffect(
    () => {
      mounted.current = true
      return () => {
        mounted.current = false
        if (doneTimer.current !== undefined) window.clearTimeout(doneTimer.current)
      }
    },
    // Stryker disable next-line ArrayDeclaration: the dependency list is constant, so the effect runs once either way
    [],
  )

  function reset() {
    startY.current = null
    distanceRef.current = 0
    setDistance(0)
    setPhase('idle')
  }

  function onTouchStart(event: TouchEvent<HTMLDivElement>) {
    if (inert || event.currentTarget.scrollTop > 0) return
    startY.current = event.touches[0]?.clientY ?? null
  }

  function onTouchMove(event: TouchEvent<HTMLDivElement>) {
    if (startY.current === null) return
    // The list scrolled under the finger: this gesture is a scroll, not a pull.
    if (event.currentTarget.scrollTop > 0) return reset()
    const dy = (event.touches[0]?.clientY ?? startY.current) - startY.current
    const next = Math.max(0, Math.min(dy * DAMPING, MAX_PULL))
    distanceRef.current = next
    setDistance(next)
    setPhase(next === 0 ? 'idle' : next >= ARM_DISTANCE ? 'armed' : 'pulling')
  }

  async function onTouchEnd() {
    // No pull is in progress (inert start, or a refresh already running): leave the phase alone.
    if (startY.current === null) return
    const armed = distanceRef.current >= ARM_DISTANCE
    reset()
    if (!armed) return
    setPhase('refreshing')
    try {
      await onRefresh()
      if (!mounted.current) return
      setPhase('done')
      doneTimer.current = window.setTimeout(() => setPhase('idle'), DONE_VISIBLE_MS)
    } catch {
      // The query layer owns the error state; the list keeps its rows.
      // Stryker disable next-line ConditionalExpression: React ignores a state update on an unmounted component, so the guard only skips no-op work
      if (mounted.current) setPhase('idle')
    }
  }

  function onTouchCancel() {
    // A system interruption ends the pull; a running refresh (no start recorded) is left alone.
    if (startY.current !== null) reset()
  }

  const label =
    phase === 'refreshing'
      ? t`Оновлення…`
      : phase === 'done'
        ? t`Оновлено щойно`
        : phase === 'armed'
          ? t`Відпустіть, щоб оновити`
          : phase === 'pulling'
            ? t`Потягніть, щоб оновити`
            : ''
  // The indicator stays open through the done label; it collapses when the timer returns to idle.
  const indicatorHeight = phase === 'refreshing' || phase === 'done' ? HOLD_HEIGHT : distance

  return (
    <div
      data-slot="pull-to-refresh"
      className="flex h-full min-h-0 flex-col overflow-y-auto overscroll-y-contain"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchCancel}
    >
      <div
        role="status"
        aria-live="polite"
        data-phase={phase}
        className="flex items-center justify-center gap-2 overflow-hidden text-xs text-muted-foreground transition-[height] duration-150 motion-reduce:transition-none"
        style={{ height: indicatorHeight }}
      >
        {phase === 'refreshing' ? (
          <LoaderCircle
            aria-hidden="true"
            className="size-5 animate-spin motion-reduce:animate-none"
          />
        ) : phase === 'done' ? null : (
          <ArrowDown
            aria-hidden="true"
            className={cn(
              'size-5 transition-transform duration-150 motion-reduce:rotate-0 motion-reduce:transition-none',
              phase === 'armed' ? 'rotate-180 text-primary' : 'text-muted-foreground',
            )}
          />
        )}
        <span>{label}</span>
      </div>
      {children}
    </div>
  )
}
