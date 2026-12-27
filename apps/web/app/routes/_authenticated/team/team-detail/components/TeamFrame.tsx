import { useRef, type ReactNode } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TeamDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useHeldFocus } from '@/hooks/use-held-focus'
import { keepOpenOnToast } from '@/lib/keep-open-on-toast'
import { cn } from '@/lib/utils'
import { teamInitials } from '../../team-list/components/TeamRows'
import type { TeamFrameKind } from '../../use-team-frame'

function TeamType({ type }: { type: TeamDto['type'] }) {
  return type === 'DROP' ? (
    <span data-testid="team-drop-badge">
      <Trans context="the kind of a team">Команда дропа</Trans>
    </span>
  ) : (
    <Trans>Команда сеньйора</Trans>
  )
}

/** On a page: the mark, the name as the heading of the page, the kind of the team. */
function Identity({
  team,
  skeleton,
  actions,
}: {
  team: TeamDto | undefined
  skeleton: boolean
  actions: ReactNode
}) {
  if (!team) {
    return (
      <div className="flex h-[84px] items-start gap-4 px-4 pt-4 sm:px-0 lg:h-[92px]">
        {skeleton ? (
          <>
            <Skeleton className="size-14 rounded-xl lg:size-16" />
            <div className="pt-1">
              <Skeleton className="my-1 h-5 w-40" />
              <Skeleton className="mt-3 h-3 w-28" />
            </div>
          </>
        ) : null}
      </div>
    )
  }
  return (
    <div className="flex items-start gap-4 px-4 pt-4 pb-3 sm:px-0">
      <span
        aria-hidden
        className={cn(
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          'flex size-14 shrink-0 items-center justify-center rounded-xl text-xl font-bold lg:size-16 lg:text-2xl',
          // Stryker disable next-line StringLiteral: colour only; a test tells the archived mark from a live one
          team.archivedAt ? 'bg-muted text-muted-foreground' : 'bg-primary/15 text-primary',
        )}
      >
        {teamInitials(team.name)}
      </span>
      <div className="min-w-0 flex-1 pt-1">
        <h1 className="text-xl leading-7 font-semibold [overflow-wrap:anywhere]">{team.name}</h1>
        <div className="text-[13px] leading-5 text-muted-foreground">
          <TeamType type={team.type} />
        </div>
      </div>
      {actions}
    </div>
  )
}

/** One function for every render, so the frame does not take the focus again with each of them. */
const focusFrame = (e: Event) => {
  e.preventDefault()
  ;(e.currentTarget as HTMLElement).focus()
}

/**
 * The container of one team: the page on a phone, the pane beside the list on a wide tablet, the
 * panel beside or over the table on a desktop. What is in it is the same everywhere.
 */
export function TeamFrame({
  kind,
  team,
  label,
  loading,
  skeleton,
  actions,
  readOnly,
  onClose,
  children,
}: {
  kind: TeamFrameKind
  /** `undefined`: nothing to say about it yet, or it did not come. */
  team: TeamDto | undefined
  /** The name of the frame while there is no team. */
  label: string
  /** The team is on its way: its room is kept. */
  loading: boolean
  /** It takes long enough for a skeleton. */
  skeleton: boolean
  /** «Інші дії». */
  actions: ReactNode
  /** Beside the list the head says that there is nothing to do here. */
  readOnly: boolean
  onClose: () => void
  children: ReactNode
}) {
  const { t } = useLingui()
  const frame = useRef<HTMLDivElement>(null)
  const held = useHeldFocus(frame)
  const root = {
    ref: frame,
    tabIndex: -1,
    // Stryker disable next-line BooleanLiteral: equivalent, only the presence of the attribute is asked for
    'data-focus-holder': true,
    'data-frame': kind,
    'data-testid': 'team-detail-page',
    ...held,
  }

  if (kind === 'page') {
    return (
      <div {...root} className="h-full w-full overflow-y-auto pb-6 outline-none">
        <div className="mx-auto w-full max-w-[720px] sm:px-6 lg:mx-0">
          {team || loading ? (
            <>
              <Identity team={team} skeleton={skeleton} actions={actions} />
              <div className="px-4 sm:px-0">{children}</div>
            </>
          ) : (
            // A message in the place of the team: nothing to name, and it has a padding of its own.
            children
          )}
        </div>
      </div>
    )
  }

  // Without a team it is only said: a skeleton or the message under it is what is drawn.
  const heading = team
    ? // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
      'text-[17px] leading-6 font-semibold [overflow-wrap:anywhere]'
    : 'sr-only'
  const head = (
    <div className="flex min-h-14 shrink-0 items-start gap-1 border-b border-border py-1.5 pr-2 pl-6">
      <div className="min-w-0 flex-1">
        {team ? (
          <div className="text-xs leading-5 text-muted-foreground">
            <TeamType type={team.type} />
          </div>
        ) : skeleton ? (
          <>
            <Skeleton className="my-1 h-3 w-24" />
            <Skeleton className="mt-2 h-4 w-40" />
          </>
        ) : null}
        {kind === 'modal' ? (
          <DialogPrimitive.Title className={heading}>{team?.name ?? label}</DialogPrimitive.Title>
        ) : (
          <h2 className={heading}>{team?.name ?? label}</h2>
        )}
      </div>
      {readOnly ? (
        <span className="shrink-0 self-center px-2 text-[13px] text-muted-foreground">
          <Trans>Лише перегляд</Trans>
        </span>
      ) : (
        actions
      )}
      {kind === 'pane' ? null : (
        <Button
          variant="ghost"
          size="icon"
          className="size-11 shrink-0"
          aria-label={t`Закрити`}
          data-testid="team-close"
          onClick={onClose}
        >
          <X aria-hidden className="size-4" />
        </Button>
      )}
    </div>
  )
  // The keys stand on the track of the panel, 128 px, not on the 144 of a profile.
  const body = (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-2 pb-6 [scrollbar-gutter:stable] sm:[&_dl>div]:grid-cols-[128px_minmax(0,1fr)]">
      {children}
    </div>
  )

  if (kind === 'modal') {
    return (
      <DialogPrimitive.Root open onOpenChange={onClose}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60" />
          <DialogPrimitive.Content
            {...root}
            aria-describedby={undefined}
            onOpenAutoFocus={focusFrame}
            onInteractOutside={keepOpenOnToast(undefined)}
            className="fixed top-[var(--safe-top)] right-0 bottom-[var(--modal-bottom)] z-50 flex w-[420px] flex-col border-l border-border bg-card shadow-xl outline-none"
          >
            {head}
            {body}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    )
  }

  return (
    <section
      {...root}
      aria-label={team?.name ?? label}
      onKeyDown={(e) => {
        // A menu or a dialog of the panel has its own way out, and says that it took the key.
        if (kind === 'panel' && e.key === 'Escape' && !e.defaultPrevented) onClose()
      }}
      className="flex h-full min-h-0 flex-col outline-none"
    >
      {head}
      {body}
    </section>
  )
}
