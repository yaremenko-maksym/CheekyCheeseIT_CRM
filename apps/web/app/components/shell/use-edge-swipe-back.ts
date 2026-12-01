import { useEffect } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useAnyDialogOpen } from '@/hooks/use-any-dialog-open'

const EDGE_PX = 20
const MIN_DISTANCE_PX = 80

function insideHorizontalScroller(target: EventTarget | null): boolean {
  let el = target instanceof Element ? target : null
  while (el && el !== document.body) {
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth) {
      const overflowX = getComputedStyle(el).overflowX
      if (overflowX === 'auto' || overflowX === 'scroll') return true
    }
    el = el.parentElement
  }
  return false
}

/**
 * Standalone PWA only (a Safari tab has the browser's own back swipe): a touch that starts
 * ≤ 20 px from the left edge and travels right > 80 px, mostly horizontally, goes back. Ignored
 * when it starts inside a horizontal scroller or while a sheet or dialog is open.
 */
export function useEdgeSwipeBack(enabled: boolean): void {
  const router = useRouter()
  const dialogOpen = useAnyDialogOpen()

  useEffect(() => {
    if (!enabled || dialogOpen) return
    let start: { x: number; y: number } | null = null

    const onStart = (event: TouchEvent) => {
      const point = event.touches[0]
      start =
        point && point.clientX <= EDGE_PX && !insideHorizontalScroller(event.target)
          ? { x: point.clientX, y: point.clientY }
          : null
    }
    const onEnd = (event: TouchEvent) => {
      const point = event.changedTouches[0]
      if (!start || !point) return
      const dx = point.clientX - start.x
      const dy = Math.abs(point.clientY - start.y)
      start = null
      // No history (a cold launch onto this screen): back would leave the app.
      if (dx > MIN_DISTANCE_PX && dx > dy * 2 && router.history.canGoBack()) router.history.back()
    }

    document.addEventListener('touchstart', onStart, { passive: true })
    document.addEventListener('touchend', onEnd, { passive: true })
    return () => {
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchend', onEnd)
    }
  }, [enabled, dialogOpen, router])
}
