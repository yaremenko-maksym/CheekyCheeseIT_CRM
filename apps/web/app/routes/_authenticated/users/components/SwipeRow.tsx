import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface SwipeAction {
  label: string
  icon: LucideIcon
  tone: 'default' | 'destructive'
  /** Absent: the label is the reason why there is no action. */
  run?: () => void
}

const ACTION_PX = 88
/** A touch that travels less than this is a tap or a hold. */
const START_PX = 10

const FILL = {
  default: 'bg-secondary text-secondary-foreground active:brightness-125',
  // `--destructive-solid` of the foundation: white text on `--destructive` has 3.58:1 only.
  destructive: 'bg-[oklch(0.52_0.2_24)] text-white active:brightness-110',
}

interface Touch {
  id: number
  /** Where it went down. */
  x: number
  y: number
  /** Where the content was then, and where it is now. */
  from: number
  at: number
  /** Sideways: the finger holds the content. */
  swipes: boolean
}

/**
 * The content of a phone row that a swipe to the left moves off its actions (users.md §2.2). Only a
 * shortcut for the finger: the same actions are in the long-press sheet and in the profile, so a
 * keyboard and a screen reader never meet this layer.
 */
export function SwipeRow({
  actions,
  className,
  children,
}: {
  actions: readonly SwipeAction[]
  className?: string
  children: ReactNode
}) {
  const row = useRef<HTMLDivElement>(null)
  const width = actions.length * ACTION_PX
  const [open, setOpen] = useState(false)
  /** Where the finger holds the content; `null` while it does not. */
  const [held, setHeld] = useState<number | null>(null)
  /** The touch that is down; `null` while there is none, or once it scrolls. */
  const touch = useRef<Touch | null>(null)
  const swallow = useRef(false)

  // Not taken from it, the browser ends a quick swipe with a fling that nobody sees, and while that
  // runs it eats the next tap: the open row would not close and its buttons would not answer.
  useEffect(
    () =>
      row.current!.addEventListener(
        'touchmove',
        (e) => {
          if (touch.current?.swipes) e.preventDefault()
        },
        { passive: false },
      ),
    // Stryker disable next-line ArrayDeclaration: equivalent, a constant list runs once
    [],
  )

  // A touch anywhere else closes it, so one row is open at a time.
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!row.current!.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open])

  const end = (e: PointerEvent) => {
    const at = touch.current
    if (at?.id !== e.pointerId) return
    touch.current = null
    setHeld(null)
    // A third of the way in the direction of the swipe settles it; a cancelled one goes back.
    const line = at.from < 0 ? (width * 2) / 3 : width / 3
    setOpen(e.type === 'pointerup' ? -at.at > line : at.from < 0)
  }
  const handlers = {
    onPointerDown: (e: PointerEvent) => {
      swallow.current = false
      if (e.pointerType === 'mouse' || touch.current) return
      const from = open ? -width : 0
      touch.current = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        from,
        swipes: false,
        at: from,
      }
    },
    onPointerMove: (e: PointerEvent) => {
      const at = touch.current
      if (at?.id !== e.pointerId) return
      const x = e.clientX - at.x
      const y = e.clientY - at.y
      if (!at.swipes) {
        if (Math.hypot(x, y) <= START_PX) return
        // Up or down it is a scroll.
        if (Math.abs(x) <= Math.abs(y)) {
          touch.current = null
          return
        }
        at.swipes = true
        swallow.current = true
      }
      at.at = Math.max(-width, Math.min(0, at.from + x))
      setHeld(at.at)
    },
    onPointerUp: end,
    onPointerCancel: end,
    onClickCapture: (e: MouseEvent) => {
      // `detail` is 0 for a click made from the keyboard.
      if (e.detail === 0 || !(open || swallow.current)) return
      e.preventDefault()
      e.stopPropagation()
      if (!swallow.current) setOpen(false)
      swallow.current = false
    },
  }
  const shift = held ?? (open ? -width : 0)

  return (
    <div ref={row} data-swipe={open ? 'open' : undefined} className="relative min-w-0 flex-1">
      {actions.length > 0 ? (
        <div
          aria-hidden
          data-testid="user-swipe-actions"
          // Out of the way at rest: only the row itself takes a touch.
          className={cn(
            // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
            'absolute inset-y-0 right-0 flex transition-[visibility] duration-200',
            shift === 0 && 'invisible',
          )}
        >
          {actions.map(({ label, icon: Icon, tone, run }) =>
            run ? (
              <button
                key={label}
                type="button"
                tabIndex={-1}
                onClick={() => {
                  setOpen(false)
                  run()
                }}
                className={cn(
                  // As wide as ACTION_PX, by which the row opens.
                  'w-[88px]',
                  // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
                  'flex flex-col items-center justify-center gap-1 px-1 text-[13px] font-medium',
                  FILL[tone],
                )}
              >
                <Icon aria-hidden className="h-5 w-5" />
                {label}
              </button>
            ) : (
              <span
                key={label}
                className="flex w-[88px] flex-col items-center justify-center gap-1 bg-muted px-1 text-center text-xs leading-[14px] text-muted-foreground"
              >
                <Icon aria-hidden className="h-5 w-5" />
                {label}
              </span>
            ),
          )}
        </div>
      ) : null}
      <div
        data-testid="user-swipe-content"
        style={shift === 0 ? undefined : { transform: `translateX(${shift}px)` }}
        className={cn(
          // Up and down stay with the browser.
          'relative touch-pan-y',
          held === null &&
            'transition-transform duration-200 ease-out motion-reduce:transition-none',
          className,
        )}
        {...handlers}
      >
        {children}
      </div>
    </div>
  )
}
