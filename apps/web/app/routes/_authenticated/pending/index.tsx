/**
 * `/pending`: the decisions that wait, first the viewer's own, then those they wait for from others
 * (see `use-pending-items.ts` for the contract of `GET /pending`).
 */
import { useEffect, useRef, useState } from 'react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import type { RejectState } from '@/components/pending/DecisionActions'
import { createFileRoute } from '@tanstack/react-router'
import { CloudAlert, Inbox, RefreshCw, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { PendingKindSection } from '@/components/pending/PendingKindSection'
import type { PendingZone } from '@/components/pending/PendingItemRow'
import { pendingItemKey } from '@/components/pending/pending-item-key'
import { useAuth } from '@/context/auth'
import type { PendingItemKind, PendingItemOrUnknown } from '@crm/shared'
import { useOnline } from '@/hooks/use-online'
import { usePendingItems } from '@/hooks/use-pending-items'
import { useRoutePending } from '@/hooks/use-route-pending'
import { snackbar } from '@/lib/undo-toast'
import {
  ProjectsNotice,
  STATE_BUTTON,
  StateBlock,
} from '@/routes/_authenticated/projects/components/ProjectsState'

export const Route = createFileRoute('/_authenticated/pending/')({
  component: PendingPage,
})

const KIND_SECTIONS: ReadonlyArray<{
  kind: PendingItemKind
  title: MessageDescriptor
}> = [
  { kind: 'PROJECT_APPROVAL', title: msg`Проєкти` },
  { kind: 'SHARE_APPROVAL', title: msg`Частки` },
  { kind: 'CONTRACT_TO_SIGN', title: msg`Контракти` },
]

// task-i18n-stage3e-pr4: a `msg` descriptor, not a string. `sectionTitleOf`
// is only ever compared by reference against another call to itself
// (`handleActed`'s grouping) — each descriptor is created once at module
// load, so identity equals «same section» exactly as the equal strings did.
// The VISIBLE «Інше» heading text is resolved from this same descriptor at
// render (`i18n._(OTHER_SECTION_TITLE)`), covered by the AC6 grouping test.
const OTHER_SECTION_TITLE: MessageDescriptor = msg`Інше`

/** Which section a row is rendered in — the same grouping the JSX below
 * applies, extracted so the focus chain asks the question once. */
function sectionTitleOf(item: PendingItemOrUnknown): MessageDescriptor {
  return KIND_SECTIONS.find((s) => s.kind === item.kind)?.title ?? OTHER_SECTION_TITLE
}

/**
 * task-i18n-stage2-task8: the `kind`-based counterpart of `sectionTitleOf`
 * — used ONLY for the testid-selector half of the focus chain (§12), which
 * must stay stable across locales. `sectionTitleOf` keeps doing the
 * grouping (`handleActed`'s `sectionTitleOf(i) === sectionTitleOf(item)`)
 * and the VISIBLE heading text — neither of those is a selector.
 */
function sectionKindOf(item: PendingItemOrUnknown): PendingItemKind | 'OTHER' {
  return KIND_SECTIONS.find((s) => s.kind === item.kind)?.kind ?? 'OTHER'
}

/**
 * Design spec §12 / integration decision 3: where focus goes once the acted
 * row leaves the DOM. An ORDERED list of candidates rather than a single
 * computed target — the caller takes the first one that actually exists
 * after the re-render, which is also the answer to "what if the whole
 * section, or the whole zone, went away with that row": the question never
 * has to be predicted, only asked in the right order.
 *
 * Order: the next row of the SAME section → that section's heading → the
 * zone's own heading → the page root. (No "previous row" step: the spec
 * says next-or-heading, and a user who just acted on the last row of a
 * section is looking at that section's remaining rows ABOVE the heading —
 * jumping backwards into them reads as a lost place, the heading as a
 * deliberate one.)
 */
export function focusSelectorsAfterActing(
  section: PendingItemOrUnknown[],
  acted: PendingItemOrUnknown,
  zone: PendingZone,
): string[] {
  const index = section.findIndex((i) => pendingItemKey(i) === pendingItemKey(acted))
  const next = index === -1 ? undefined : section[index + 1]
  return [
    ...(next ? [`[data-testid="pending-item-row-${next.kind}-${next.subjectId}"]`] : []),
    `[data-testid="pending-kind-heading-${zone}-${sectionKindOf(acted)}"]`,
    zone === 'mine' ? '#pending-mine-heading' : '#pending-others-heading',
    '[data-testid="pending-page"]',
  ]
}

/** Keyed by the account: a form or a dismissal of the one who left never meets the one who came. */
export function PendingPage() {
  const { user } = useAuth()
  return <PendingScreen key={user?.id} />
}

function PendingScreen() {
  const { t } = useLingui()
  const online = useOnline()
  const query = usePendingItems()
  const { mine, proposedByMe } = query
  const { pending, showSkeleton } = useRoutePending(query.isLoading)

  // An answered row leaves at once instead of waiting for the list to be read again. A dismissal is of
  // one proposal, and a later one for the same project has a key of its own.
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())

  /** The proposal whose reject form is open: the form goes with its row, so the page tells why. */
  const rejecting = useRef<{ key: string; state: RejectState } | null>(null)
  useEffect(() => {
    const open = rejecting.current
    if (!open || [...mine, ...proposedByMe].some((i) => pendingItemKey(i) === open.key)) return
    rejecting.current = null
    // On its way: its own answer tells how it went. Only a project this viewer had decided before says
    // nothing: the earlier answer is the one that counts.
    if (open.state === 'sending') return
    snackbar({
      message:
        open.state === 'typing'
          ? msg`Пропозицію вже закрито або змінено. Причину не надіслано.`
          : // It was sent and may be what closed the proposal.
            msg`Пропозицію вже закрито або змінено.`,
    })
  }, [mine, proposedByMe])

  const visibleMine = mine.filter((i) => !dismissed.has(pendingItemKey(i)))
  const visibleOther = proposedByMe.filter((i) => !dismissed.has(pendingItemKey(i)))

  function handleActed(item: PendingItemOrUnknown, zone: PendingZone) {
    const list = zone === 'mine' ? visibleMine : visibleOther
    const section = list.filter((i) => sectionTitleOf(i) === sectionTitleOf(item))
    setFocusSelectors(focusSelectorsAfterActing(section, item, zone))
    setDismissed((prev) => new Set(prev).add(pendingItemKey(item)))
  }

  // Runs after the render that removed the row, so it looks at what is left on the screen.
  const [focusSelectors, setFocusSelectors] = useState<string[] | null>(null)
  useEffect(() => {
    if (!focusSelectors) return
    for (const selector of focusSelectors) {
      const el = document.querySelector<HTMLElement>(selector)
      if (el) {
        el.focus()
        break
      }
    }
    setFocusSelectors(null)
  }, [focusSelectors])

  const zone = (id: PendingZone, items: PendingItemOrUnknown[]) => (
    <Zone
      zone={id}
      items={items}
      onActed={(item) => handleActed(item, id)}
      onRejectStateChange={(item, state) => {
        const key = pendingItemKey(item)
        if (state !== 'closed') rejecting.current = { key, state }
        else if (rejecting.current?.key === key) rejecting.current = null
      }}
    />
  )

  const content = () => {
    if (pending) return showSkeleton ? <PendingSkeleton /> : null
    // Data that came before stays, with a warning above it; a row still in the list may be decided.
    const nothingYet = query.data === undefined
    if (nothingYet && !online) {
      return (
        <StateBlock
          icon={WifiOff}
          testId="pending-offline"
          title={t`Немає з’єднання`}
          text={t`Рішення з’являться, щойно з’єднання повернеться.`}
        />
      )
    }
    if (nothingYet && query.isError) {
      return (
        <StateBlock
          failed
          icon={CloudAlert}
          testId="pending-error"
          title={t`Не вдалося завантажити, що чекає на рішення`}
          text={t`Спробуйте ще раз трохи пізніше.`}
        >
          <Button
            type="button"
            variant="secondary"
            className={STATE_BUTTON}
            onClick={() => query.refetch()}
            aria-label={t`Повторити завантаження`}
            aria-busy={query.isFetching || undefined}
          >
            <RefreshCw aria-hidden className="mr-2 size-4" />
            {t`Повторити`}
          </Button>
        </StateBlock>
      )
    }
    return (
      <>
        <ProjectsNotice
          of="decisions"
          online={online}
          failed={query.isError}
          busy={query.isFetching}
          onRetry={() => query.refetch()}
        />
        {visibleMine.length + visibleOther.length === 0 ? (
          <StateBlock
            icon={Inbox}
            testId="pending-empty"
            title={t`Нічого не чекає на ваше рішення`}
            text={t`Нові проєкти, частки та контракти з’являться тут.`}
          />
        ) : (
          <div className={CARD} data-testid="pending-card">
            {zone('mine', visibleMine)}
            {zone('proposedByMe', visibleOther)}
          </div>
        )}
      </>
    )
  }

  return (
    <div
      data-testid="pending-page"
      tabIndex={-1}
      className="h-full min-h-0 overflow-y-auto outline-none"
      aria-busy={pending || undefined}
    >
      <div className="flex max-w-[680px] flex-col gap-3 px-4 pb-6 pt-3 lg:max-w-[992px]">
        <h1 className="text-[28px] font-bold leading-9 sm:sr-only">
          <Trans>Чекають рішення</Trans>
        </h1>
        {content()}
      </div>
    </div>
  )
}

/** Who has to decide. Empty kinds are left out, and so is an empty zone. */
function Zone({
  zone,
  items,
  onActed,
  onRejectStateChange,
}: {
  zone: PendingZone
  items: PendingItemOrUnknown[]
  onActed: (item: PendingItemOrUnknown) => void
  onRejectStateChange: (item: PendingItemOrUnknown, state: RejectState) => void
}) {
  const { t, i18n } = useLingui()
  if (items.length === 0) return null
  const headingId = zone === 'mine' ? 'pending-mine-heading' : 'pending-others-heading'
  return (
    <section aria-labelledby={headingId} className="pt-3">
      <div className="flex items-baseline gap-2">
        <h2 id={headingId} tabIndex={-1} className="text-[17px] font-semibold leading-6">
          {zone === 'mine' ? t`Очікують вашого рішення` : t`Очікують рішення інших`}
        </h2>
        <span className="text-[13px] tabular-nums text-muted-foreground">{items.length}</span>
      </div>
      {[...KIND_SECTIONS, { kind: 'OTHER' as const, title: OTHER_SECTION_TITLE }].map(
        ({ kind, title }) => (
          <PendingKindSection
            key={kind}
            kind={kind}
            title={i18n._(title)}
            items={items.filter((i) => sectionKindOf(i) === kind)}
            zone={zone}
            onActed={onActed}
            onRejectStateChange={onRejectStateChange}
          />
        ),
      )}
    </section>
  )
}

/** The list and its skeleton stand in the same card. */
const CARD = 'lg:rounded-xl lg:border lg:border-border lg:bg-card lg:px-4 lg:pb-2'

function PendingSkeleton() {
  const { t } = useLingui()
  return (
    <div
      role="status"
      aria-label={t`Завантаження рішень`}
      data-testid="pending-loading"
      className={`pt-3 ${CARD}`}
    >
      <Skeleton className="h-6 w-56" />
      <div className="pb-1 pt-3">
        <Skeleton className="h-4 w-20" />
      </div>
      {/* A share row: its title, meta line, numbers and buttons have these heights. */}
      {[0, 1, 2].map((row) => (
        <div key={row} data-testid="pending-loading-row" className="flex gap-x-3">
          <Skeleton className="mt-2 size-9 shrink-0 rounded-[10px]" />
          <div className="grid min-w-0 flex-1 gap-y-2.5 border-b border-border/60 py-2.5 lg:grid-cols-[minmax(0,1fr)_260px]">
            <div className="h-[82px] space-y-2">
              <Skeleton className="h-5 w-64 max-w-full" />
              <Skeleton className="h-4 w-40 max-w-full" />
            </div>
            <Skeleton className="h-11 w-full max-w-60 lg:h-9 lg:justify-self-end" />
          </div>
        </div>
      ))}
    </div>
  )
}
