import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import type { LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { holdPresses } from '@/lib/hold-presses'
import { cn } from '@/lib/utils'

export type SwipeTileTone = 'primary' | 'edit' | 'del'

/**
 * OP-19 / P5: the tile colours of the spec's `TILE` override (`assets/src/roles.mjs`). The
 * «Видалити» pair measures 5.35:1; the foundation's white on `--destructive` is only 3.58:1.
 */
export const SWIPE_TILE_TONE: Record<SwipeTileTone, string> = {
  primary: 'bg-primary text-primary-foreground',
  edit: 'bg-[oklch(0.42_0.02_250)] text-foreground',
  del: 'bg-[oklch(0.55_0.19_25)] text-white',
}

export interface SwipeTile {
  key: string
  label: string
  icon: LucideIcon
  tone: SwipeTileTone
  run: () => void
  /** §9.2: the row's money action is held; the tile is dimmed and a tap keeps the tray open. */
  disabledReason?: string
}

/** Long labels («Сплатити компанії») get the wide tile, as in `swipe-senior-375`. */
export const tileWidth = (label: string): number => (label.length > 12 ? 144 : 84)

/** A touch must travel this far sideways before the row moves (a tap stays a tap). */
const SLOP = 8

/**
 * §6.2 swipe (M10): touch only, trailing edge only. It reveals the tiles; a tile opens the same
 * dialog as the detail button, and a full swipe never writes. The tiles are hidden from assistive
 * tech and the tab order: every one is also a detail button (SC 2.5.7). A row without tiles does
 * not move at all.
 */
export function SwipeRow({ tiles, children }: { tiles: SwipeTile[]; children: ReactNode }) {
  const width = tiles.reduce((sum, t) => sum + tileWidth(t.label), 0)
  const [open, setOpen] = useState(false)
  const [drag, setDrag] = useState<number | null>(null)
  const start = useRef<{ x: number; y: number; base: number; moved: boolean } | null>(null)

  // A quick swipe would start a fling of the browser, and the next tap only stops a fling: for over
  // a second a tile would not answer. React listens passively, so the listener is a native one.
  const contentRef = useRef<HTMLDivElement>(null)
  const hasTiles = tiles.length > 0
  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    const keepSwipe = (e: TouchEvent) => {
      if (start.current?.moved) e.preventDefault()
    }
    // Stryker disable next-line ObjectLiteral,BooleanLiteral: only a browser tells a passive listener apart; the tiles of `finance-double-press.spec.ts` do.
    content.addEventListener('touchmove', keepSwipe, { passive: false })
    return () => content.removeEventListener('touchmove', keepSwipe)
  }, [hasTiles])

  if (!hasTiles) return <>{children}</>

  const offset = drag ?? (open ? width : 0)

  const onPointerDown = (e: PointerEvent) => {
    // Any other pointer clears a finished drag, so its click is never swallowed (CR-FIN4-L-1).
    start.current =
      e.pointerType === 'touch'
        ? { x: e.clientX, y: e.clientY, base: open ? width : 0, moved: false }
        : null
  }
  const onPointerMove = (e: PointerEvent) => {
    const s = start.current
    if (!s) return
    const dx = s.x - e.clientX
    const dy = e.clientY - s.y
    if (!s.moved) {
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > SLOP) {
        start.current = null // a vertical scroll, not a swipe
        return
      }
      if (Math.abs(dx) <= SLOP) return
      s.moved = true
    }
    setDrag(Math.min(width, Math.max(0, s.base + dx)))
  }
  const onPointerEnd = () => {
    const s = start.current
    if (s?.moved && drag !== null) setOpen(drag > width / 2)
    setDrag(null)
  }
  const onClickCapture = (e: MouseEvent) => {
    // The tap that ends a drag, or any tap on an open row, only closes it: never the detail.
    // A keyboard or assistive-tech activation (`detail` 0) is never the tap that ends a drag.
    const pointer = e.detail > 0
    const dragged = pointer && !!start.current?.moved
    start.current = null
    // SOL2-L-2: the tiles are aria-hidden, so a keyboard / AT activation closes them and goes through.
    if (open && !pointer) setOpen(false)
    if (dragged || (open && pointer)) {
      e.preventDefault()
      e.stopPropagation()
      if (!dragged) setOpen(false)
    }
  }

  return (
    <div className="relative overflow-hidden" data-testid="swipe-row" data-open={open || undefined}>
      <div aria-hidden="true" className="absolute inset-y-0 right-0 flex">
        {tiles.map((t) => {
          const Icon = t.icon
          return (
            <button
              key={t.key}
              type="button"
              tabIndex={-1}
              data-testid={`swipe-tile-${t.key}`}
              aria-disabled={t.disabledReason ? true : undefined}
              style={{ width: tileWidth(t.label) }}
              className={cn(
                // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                'flex h-full flex-col items-center justify-center gap-0.5 px-1 text-center text-xs leading-[14px] font-semibold',
                SWIPE_TILE_TONE[t.tone],
                t.disabledReason && 'opacity-50',
              )}
              onClick={() => {
                // SOL4-L-2: the tiles are aria-hidden; a tap on a held one says why (visible, and
                // announced through the toaster's status region). The tray stays open.
                if (t.disabledReason) {
                  toast(t.disabledReason)
                  return
                }
                setOpen(false)
                holdPresses()
                t.run()
              }}
            >
              <Icon aria-hidden="true" className="size-[18px]" />
              {t.label}
            </button>
          )
        })}
      </div>
      <div
        ref={contentRef}
        data-testid="swipe-row-content"
        className={cn(
          'relative touch-pan-y bg-surface',
          drag === null && 'transition-transform duration-200 motion-reduce:transition-none',
        )}
        style={{ transform: `translateX(-${offset}px)` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClickCapture={onClickCapture}
      >
        {children}
      </div>
    </div>
  )
}
