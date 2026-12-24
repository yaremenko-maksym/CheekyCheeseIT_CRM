import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Loader2, X } from 'lucide-react'
import type React from 'react'
import { useSyncExternalStore } from 'react'
import { useLingui } from '@lingui/react/macro'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { Button } from '@/components/ui/button'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useReturnFocus } from '@/hooks/use-return-focus'
import { keepOpenOnToast } from '@/lib/keep-open-on-toast'
import { IS_APPLE } from '@/lib/shortcuts'
import { cn, isImeKey } from '@/lib/utils'

const PRIMARY_BESIDE_SECOND =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'h-auto min-h-9 whitespace-normal px-3.5 py-1 leading-tight'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const PRIMARY_ALONE = 'px-4 min-[90rem]:px-5'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const HEAD = 'h-14 shrink-0 items-center gap-2 border-b border-border px-6'
const HEAD_WITH_LEAD =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'grid grid-cols-[minmax(max-content,1fr)_max-content_minmax(max-content,1fr)]'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const HEAD_ALONE = 'flex'

/** From here the panel stands beside the list instead of over it (spec §2.4). */
const DOCK_QUERY = '(min-width: 90rem)'

function subscribeDock(onChange: () => void): () => void {
  const query = window.matchMedia(DOCK_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

function useRoomToDock(): boolean {
  return useSyncExternalStore(subscribeDock, () => window.matchMedia(DOCK_QUERY).matches)
}

// Stryker disable next-line StringLiteral: the keys of the other system are never drawn where the tests run
const SUBMIT_KEYS = IS_APPLE ? '⌘↵' : 'Ctrl ↵'

export interface PanelAction {
  label: React.ReactNode
  onClick: () => void
  testId: string
  /** The label and the width stay; a spinner joins them, and a press does nothing. */
  pending?: boolean | undefined
  disabled?: boolean | undefined
  track?: string | undefined
}

function focusFirstField(event: Event): void {
  const field = (event.currentTarget as HTMLElement).querySelector<HTMLElement>(
    'input:not(:disabled)',
  )
  // With none yet Radix takes the first thing that can have it.
  if (field) {
    event.preventDefault()
    field.focus()
  }
}

const isBlocked = (action: PanelAction) => Boolean(action.pending || action.disabled)

function ActionButton({
  action,
  variant,
  className,
  children,
}: {
  action: PanelAction
  variant?: 'default' | 'secondary' | 'ghost'
  className?: string
  children?: React.ReactNode
}) {
  return (
    <Button
      type="button"
      variant={variant}
      data-testid={action.testId}
      data-track={action.track}
      aria-disabled={isBlocked(action) || undefined}
      aria-busy={action.pending || undefined}
      className={cn(
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        'h-11 px-8 aria-disabled:cursor-default aria-disabled:not-aria-busy:opacity-45 lg:pointer-fine:h-9',
        className,
      )}
      onClick={() => !isBlocked(action) && action.onClick()}
    >
      <span className="relative">
        {/* In the button's own padding, so nothing shifts when it appears. */}
        {action.pending ? (
          <Loader2
            aria-hidden
            className="absolute inset-y-0 right-full my-auto mr-0.5 h-3 w-3 animate-spin"
          />
        ) : null}
        {action.label}
      </span>
      {children}
    </Button>
  )
}

export interface UserFormPanelProps {
  open: boolean
  /** Asked by every way out: the lead, Esc, a swipe, a press outside. */
  onRequestClose: () => void
  /** Stand beside the list where there is room for it. */
  docked: boolean
  /** Unsaved input: a press outside the docked panel asks before it does anything. */
  dirty: boolean
  title: string
  /** The accessible name: it says more than the short visible title. */
  name: string
  closeLabel: string
  /** For now a request to close is not answered. */
  closeDisabled?: boolean
  /** For screen readers while a request is in flight. */
  status: string | null
  back?: PanelAction | undefined
  secondary?: PanelAction | undefined
  primary: PanelAction
  children: React.ReactNode
}

/**
 * The container of the user form: a full-height bottom sheet on a phone, a side panel from 640
 * (400 / 420 px over a scrim), and from 1440 a 480 px panel beside the list.
 */
export function UserFormPanel({
  open,
  onRequestClose,
  docked,
  dirty,
  title: shortTitle,
  name,
  closeLabel,
  closeDisabled,
  status,
  back,
  secondary,
  primary,
  children,
}: UserFormPanelProps) {
  const { t } = useLingui()
  const device = useDeviceClass()
  const roomToDock = useRoomToDock()
  const beside = docked && roomToDock
  // A phone or a tablet would open its keyboard; there the focus stays on the way out.
  const focus = useReturnFocus(device === 'desktop' ? focusFirstField : undefined, undefined)

  const requestClose = () => {
    if (!closeDisabled) onRequestClose()
  }
  const closeState = closeDisabled && 'cursor-default opacity-45'

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || !(IS_APPLE ? e.metaKey : e.ctrlKey)) return
    if (e.defaultPrevented || isImeKey(e.nativeEvent) || isBlocked(primary)) return
    e.preventDefault()
    primary.onClick()
  }

  const title = (
    <>
      <span aria-hidden>{shortTitle}</span>
      <span className="sr-only">{name}</span>
    </>
  )
  const announced = (
    <div role="status" className="sr-only">
      {status}
    </div>
  )

  if (device !== 'desktop') {
    const footer = (
      <div className="flex flex-col gap-2" onKeyDown={onKeyDown}>
        <div className="flex gap-2">
          {back ? (
            <ActionButton
              action={back}
              variant="secondary"
              className="min-w-24 px-4 min-[22.5rem]:min-w-31"
            />
          ) : null}
          <ActionButton
            action={primary}
            className="min-w-0 flex-1 whitespace-normal px-3 leading-tight"
          />
        </div>
        {/* Under both, so it stands in the middle of the footer. */}
        {secondary ? <ActionButton action={secondary} variant="ghost" className="w-full" /> : null}
      </div>
    )
    if (device === 'mobile') {
      return (
        <BottomSheet
          open={open}
          onOpenChange={requestClose}
          dismissible={!closeDisabled}
          // Stryker disable next-line ArrayDeclaration,StringLiteral: layout only; happy-dom computes no layout
          detents={['full']}
          closeLabel={closeLabel}
          title={title}
          footer={footer}
        >
          <div data-testid="user-dialog" onKeyDown={onKeyDown}>
            {announced}
            {children}
          </div>
        </BottomSheet>
      )
    }
    return (
      <DialogPrimitive.Root open={open} onOpenChange={requestClose}>
        <PanelContent
          beside={false}
          focus={focus}
          onKeyDown={onKeyDown}
          title={title}
          lead={
            <DialogPrimitive.Close
              aria-disabled={closeDisabled || undefined}
              className={cn(
                // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                '-ml-2 h-11 justify-self-start rounded-sm px-2 text-[17px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                closeState,
              )}
              data-testid="user-dialog-cancel"
            >
              {closeLabel}
            </DialogPrimitive.Close>
          }
          footer={footer}
        >
          {announced}
          {children}
        </PanelContent>
      </DialogPrimitive.Root>
    )
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={requestClose} modal={!beside}>
      {beside && open && dirty ? (
        <DialogPrimitive.Portal>
          {/* The list stays in view, but a press on it would lose what was typed: it asks first. */}
          <div
            aria-hidden
            data-testid="user-dialog-guard"
            className="fixed inset-0 z-40"
            onClick={requestClose}
          />
        </DialogPrimitive.Portal>
      ) : null}
      <PanelContent
        beside={beside}
        focus={focus}
        onKeyDown={onKeyDown}
        title={title}
        trail={
          <>
            <kbd
              aria-hidden
              className="hidden rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground pointer-fine:inline"
            >
              Esc
            </kbd>
            <DialogPrimitive.Close
              aria-label={t`Закрити`}
              data-testid="dialog-close"
              aria-disabled={closeDisabled || undefined}
              className={cn(
                // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                'flex h-9 w-9 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:w-11',
                closeState,
              )}
            >
              <X className="h-4 w-4" aria-hidden />
            </DialogPrimitive.Close>
          </>
        }
        footer={
          <div className="flex items-center gap-2">
            {back ? <ActionButton action={back} variant="secondary" className="px-3" /> : null}
            <div className="ml-auto flex min-w-0 items-center gap-1.5">
              <ActionButton
                action={
                  secondary ?? {
                    label: closeLabel,
                    onClick: requestClose,
                    testId: 'user-dialog-cancel',
                    disabled: closeDisabled,
                  }
                }
                variant="ghost"
                className="px-3"
              />
              {/* With a second action of its own the labels need the whole row; one may take two lines. */}
              <ActionButton
                action={primary}
                // Stryker disable next-line ConditionalExpression: layout only; happy-dom computes no layout
                className={secondary ? PRIMARY_BESIDE_SECOND : PRIMARY_ALONE}
              >
                {secondary ? null : (
                  <kbd
                    aria-hidden
                    className="hidden rounded bg-primary-foreground/10 px-1 text-[11px] min-[90rem]:pointer-fine:inline"
                  >
                    {SUBMIT_KEYS}
                  </kbd>
                )}
              </ActionButton>
            </div>
          </div>
        }
      >
        {announced}
        {children}
      </PanelContent>
    </DialogPrimitive.Root>
  )
}

function PanelContent({
  beside,
  focus,
  onKeyDown,
  title,
  lead,
  trail,
  footer,
  children,
}: {
  beside: boolean
  focus: ReturnType<typeof useReturnFocus>
  onKeyDown: (e: React.KeyboardEvent) => void
  title: React.ReactNode
  lead?: React.ReactNode
  trail?: React.ReactNode
  footer: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <DialogPrimitive.Portal>
      {beside ? null : (
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none" />
      )}
      <DialogPrimitive.Content
        data-testid="user-dialog"
        aria-describedby={undefined}
        onKeyDown={onKeyDown}
        onOpenAutoFocus={focus.onOpenAutoFocus}
        onCloseAutoFocus={focus.onCloseAutoFocus}
        // Beside the list a press on it is a press on the list, not a way out of the form.
        onInteractOutside={beside ? (e) => e.preventDefault() : keepOpenOnToast(undefined)}
        className={cn(
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          'fixed bottom-[var(--modal-bottom)] right-0 flex flex-col border-l border-border bg-card shadow-xl outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-right motion-reduce:animate-none',
          beside
            ? // Over the guard, which joins the page later and would cover the form at the same level.
              'top-[calc(var(--safe-top)+3.5rem)] z-41 w-[480px] shadow-none'
            : // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'top-[var(--safe-top)] z-50 w-[400px] lg:w-[420px] min-[90rem]:w-[480px]',
        )}
      >
        <div className={cn(HEAD, lead ? HEAD_WITH_LEAD : HEAD_ALONE)}>
          {lead}
          <DialogPrimitive.Title className="text-[17px] font-semibold">
            {title}
          </DialogPrimitive.Title>
          {trail ? <div className="ml-auto flex items-center gap-2">{trail}</div> : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-4">
          {children}
        </div>
        <div className="shrink-0 border-t border-border px-6 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {footer}
        </div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}
