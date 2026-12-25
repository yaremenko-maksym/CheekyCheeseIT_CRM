import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import { cn } from '@/lib/utils'

/** The width of the revealed action. */
const REVEAL_PX = 96
/** A finger that moved less than this is still a tap or a scroll. */
const START_PX = 10
/** A click later than this after a finger is not the finger's: the keyboard or a screen reader. */
const CLICK_MS = 500

/**
 * A left swipe of a finger slides the row away from a red «Приховати»; a swipe over half of the row
 * presses it at once. The same action is in the row's «Дії» menu, so nothing depends on the gesture.
 */
export function SwipeToHide({ onHide, children }: { onHide: () => void; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null)
  const finger = useRef<{ phase: 'up' | 'down' | 'swiping'; x: number; y: number; from: number }>({
    phase: 'up',
    x: 0,
    y: 0,
    from: 0,
  })
  /** The click that ends a swipe, or a tap that put the row back, opens nothing. */
  const swiped = useRef(false)
  const forget = useRef<number>(undefined)
  const [offset, setOffset] = useState(0)
  const [dragging, setDragging] = useState(false)
  const open = offset === -REVEAL_PX && !dragging

  useEffect(() => {
    if (!open) return
    const close = (event: Event) => {
      if (!row.current!.contains(event.target as Node)) setOffset(0)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])

  // A swipe left to the browser ends in a fling, and Chromium drops the tap that stops one: the next
  // tap, on the row or on «Приховати», would be lost. React's own listener is passive.
  useEffect(() => {
    const moving = row.current!
    const keep = (event: TouchEvent) => {
      if (finger.current.phase === 'swiping') event.preventDefault()
    }
    moving.addEventListener('touchmove', keep, { passive: false })
    return () => moving.removeEventListener('touchmove', keep)
    // Stryker disable next-line ArrayDeclaration: any constant dependency list listens once and stops on unmount
  }, [])

  const end = () => {
    setDragging(false)
    finger.current.phase = 'up'
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const at = finger.current
    if (at.phase === 'up') return
    const x = event.clientX - at.x
    if (at.phase === 'down') {
      const y = Math.abs(event.clientY - at.y)
      // a scroll of the list: the row lets go of this finger
      if (y > START_PX && y >= Math.abs(x)) return end()
      if (Math.abs(x) <= START_PX) return
      at.phase = 'swiping'
      swiped.current = true
      setDragging(true)
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    setOffset(Math.min(0, at.from + x))
  }
  const onPointerUp = () => {
    // Not left to the click: a browser may send none, as Chromium after a quick swipe.
    const putBack = finger.current.phase === 'down' && finger.current.from === -REVEAL_PX
    if (putBack) swiped.current = true
    end()
    forget.current = window.setTimeout(() => {
      swiped.current = false
    }, CLICK_MS)
    if (putBack) setOffset(0)
    else if (offset < -row.current!.offsetWidth / 2) {
      setOffset(0)
      onHide()
    } else setOffset(offset <= -REVEAL_PX / 2 ? -REVEAL_PX : 0)
  }

  return (
    <div ref={row} className="relative overflow-hidden">
      <button
        type="button"
        data-testid="job-queue-swipe-hide"
        // out of reach until the row has moved off it
        inert={!open}
        onClick={() => {
          setOffset(0)
          onHide()
        }}
        className="absolute inset-y-0 right-0 flex w-24 items-center justify-center bg-red-400 text-sm font-semibold text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-black"
      >
        <Trans>Приховати</Trans>
      </button>
      <div
        data-testid="job-queue-swipe-row"
        onPointerDown={(event) => {
          window.clearTimeout(forget.current)
          swiped.current = false
          // the row's menu is a portal, but its events come up through React
          if (event.pointerType !== 'touch' || !event.currentTarget.contains(event.target as Node))
            return
          finger.current = { phase: 'down', x: event.clientX, y: event.clientY, from: offset }
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          end()
          setOffset(0)
        }}
        onClickCapture={(event) => {
          if (!swiped.current && !open) return
          event.preventDefault()
          event.stopPropagation()
          // a press of a mouse or a key on a row that is aside puts it back
          if (!swiped.current) setOffset(0)
          swiped.current = false
        }}
        style={{ transform: `translateX(${offset}px)` }}
        className={cn(
          'relative touch-pan-y bg-background',
          !dragging && 'transition-transform duration-200 motion-reduce:transition-none',
        )}
      >
        {children}
      </div>
    </div>
  )
}
