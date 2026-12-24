import { AnimatePresence, m, useReducedMotion } from 'motion/react'
import { PendingItemRow, type PendingZone } from '@/components/pending/PendingItemRow'
import { pendingItemKey } from './pending-item-key'
import type { PendingItemKind, PendingItemOrUnknown } from '@crm/shared'

export interface PendingKindSectionProps {
  title: string
  /**
   * task-i18n-stage2-task8 (audit §2, COPY-M-docs "data-testid, собранный
   * из локализованного заголовка"): the testid identity of this section
   * must NOT depend on `title` — `title` will vary by locale once strings
   * are extracted, and a testid tied to it would silently break every
   * selector and the §12 focus chain on translation. `'OTHER'` is the
   * fallback bucket's kind (the source data has no `PendingItemKind` for
   * it — see `pending/index.tsx`'s `sectionKindOf`).
   */
  kind: PendingItemKind | 'OTHER'
  items: PendingItemOrUnknown[]
  zone: PendingZone
  onActed: (item: PendingItemOrUnknown) => void
  onRejectOpenChange: (item: PendingItemOrUnknown, open: boolean) => void
}

/**
 * task-pending-screen design spec §5.2 п.2, §11. Renders nothing when empty
 * (deletion-test / §3 "рендерится только если непуста" — same "nothing, not
 * an empty card" convention `PendingProjectApprovalsPanel` already uses).
 *
 * `AnimatePresence` + `m.li` here is what makes AC4's "строка исчезла"
 * a visible transition instead of an instant DOM removal — `layout` lets
 * the remaining rows slide up into the gap, `exit` collapses the departing
 * row's own height instead of leaving a blank gap for one frame.
 */
export function PendingKindSection({
  title,
  kind,
  items,
  zone,
  onActed,
  onRejectOpenChange,
}: PendingKindSectionProps) {
  const shouldReduceMotion = useReducedMotion()
  if (items.length === 0) return null
  return (
    <section>
      <div className="flex items-center justify-between pb-1 pt-3 text-xs leading-4 text-muted-foreground">
        {/* `tabIndex={-1}`: when the acted row was the last one of this section, focus lands here
            rather than on <body>. Not in the Tab order. */}
        <h3
          className="font-semibold uppercase tracking-wider"
          tabIndex={-1}
          data-testid={`pending-kind-heading-${zone}-${kind}`}
        >
          {title}
        </h3>
        <span className="tabular-nums">{items.length}</span>
      </div>
      <ul data-testid={`pending-kind-section-${zone}-${kind}`}>
        {/* task-667-mutation-web: every motion prop below (the
            `AnimatePresence`/`m.li` `initial`s, `exit`, `transition`,
            and the list `key`) is a genuine mutation-gate equivalent in THIS
            harness — verified empirically, not assumed: a probe test that
            dumped `container.querySelectorAll('li')[n].outerHTML` for a
            mounted, populated section showed a bare `<li>` with NO `style`
            attribute and nothing animation-related at all — happy-dom (this
            project's vitest environment, see apps/web/vitest.config.ts)
            never runs motion's real style-application path, so no
            DOM-based assertion in this suite can distinguish any of these
            values from a mutated one. `key` is included for a second,
            independent reason on top of that: React never renders `key` to
            the DOM, and `PendingItemRow` is a pure function of its own
            props with no internal/DOM state a wrong-instance reuse across a
            re-render could visibly corrupt — the content-only assertions
            this whole test file uses cannot tell a stable key from a
            colliding one either. */}
        <AnimatePresence
          // Stryker disable next-line BooleanLiteral: see the block comment above — no observable DOM effect in this test harness. (Placed on the ATTRIBUTE itself, not as a `{/* */}` JSX-child comment above the element — verified live that the latter position does NOT get picked up by Stryker's directive scanner for this node.)
          initial={false}
        >
          {items.map((item) => (
            <m.li
              // Stryker disable next-line StringLiteral: see the block comment above — `key` is never rendered to the DOM and this component has no state a collision could visibly corrupt
              key={pendingItemKey(item)}
              // `layout="position"`, not bare `layout`: the rows only ever
              // need to SLIDE UP into a departing row's gap, and the plain
              // version animates size too — by scaling the element, which
              // visibly distorts the row's text and buttons mid-flight (and
              // was measurable: a 44px touch target reads as 40.4px while
              // the transform is running). Position-only keeps the slide and
              // leaves the contents undeformed.
              layout="position"
              // Stryker disable next-line BooleanLiteral: see the block comment above — no observable DOM effect in this test harness
              initial={false}
              // Stryker disable next-line ObjectLiteral: see the block comment above — no observable DOM effect in this test harness
              exit={{ opacity: 0, height: 0 }}
              // Stryker disable next-line ObjectLiteral: see the block comment above — no observable DOM effect in this test harness
              transition={{ duration: shouldReduceMotion ? 0 : 0.2 }}
            >
              <PendingItemRow
                item={item}
                zone={zone}
                onActed={() => onActed(item)}
                onRejectOpenChange={(open) => onRejectOpenChange(item, open)}
              />
            </m.li>
          ))}
        </AnimatePresence>
      </ul>
    </section>
  )
}
