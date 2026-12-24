import { type ReactNode, type Ref, useEffect, useRef } from 'react'
import { AlertTriangle, CircleAlert, Loader2, type LucideIcon } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { BusyButton } from '@/components/ui/busy-button'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** One step of the wizard: its title, its content, and the slot of the one action under them. */
export function Step({
  title,
  lead,
  testId,
  action,
  children,
}: {
  title: ReactNode
  lead?: ReactNode
  testId?: string
  action?: ReactNode
  children: ReactNode
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  // The step before took the focus away with it. Focus that is somewhere else is the user's.
  useEffect(() => {
    if (document.activeElement === document.body) heading.current!.focus({ preventScroll: true })
    // Stryker disable next-line ArrayDeclaration: any list that never changes runs the effect once
  }, [])
  return (
    <div className="flex flex-1 flex-col" data-testid={testId}>
      <div className="flex w-full flex-1 flex-col gap-4 px-4 pt-4 pb-6 sm:max-w-[624px] sm:px-6 lg:max-w-[704px] lg:px-8 lg:pt-10 min-[90rem]:max-w-[824px]">
        <div className="flex flex-col gap-1.5">
          <h1
            ref={heading}
            tabIndex={-1}
            data-testid="onboarding-title"
            className="text-xl leading-7 font-semibold outline-none"
          >
            {title}
          </h1>
          {lead ? <p className="text-sm text-muted-foreground">{lead}</p> : null}
        </div>
        {children}
      </div>
      {action ? (
        <div className="sticky bottom-0 z-10 border-t border-border bg-background px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-6 lg:px-8">
          <div className="sm:max-w-[576px]">{action}</div>
        </div>
      ) : null}
    </div>
  )
}

/** The action of a step. It keeps its label and its size while it waits for the server. */
export function StepButton({
  busy,
  blockedBy,
  onClick,
  testId,
  children,
}: {
  busy: boolean
  /** The id of what has to be done first. The button stays focusable and names it. */
  blockedBy?: string | undefined
  onClick: () => void
  testId: string
  children: ReactNode
}) {
  const blocked = busy || blockedBy !== undefined
  return (
    <Button
      type="button"
      data-testid={testId}
      aria-disabled={blocked}
      aria-busy={busy || undefined}
      aria-describedby={blockedBy}
      onClick={() => {
        if (!blocked) onClick()
      }}
      className="relative h-12 w-full text-[15px] aria-disabled:cursor-not-allowed aria-disabled:opacity-45 lg:w-auto lg:min-w-[260px] lg:pointer-fine:h-10"
    >
      {busy ? (
        <Loader2
          aria-hidden
          className="absolute left-4 h-4 w-4 animate-spin motion-reduce:animate-none"
        />
      ) : null}
      {children}
    </Button>
  )
}

const TONE = {
  error: { box: 'border-destructive/50 bg-destructive/10', icon: 'text-destructive' },
  warning: { box: 'border-amber-500/40 bg-amber-500/10', icon: 'text-amber-400' },
}

export function StepAlert({
  tone,
  title,
  children,
  id,
  testId,
  alertRef,
}: {
  tone: keyof typeof TONE
  title?: ReactNode
  children?: ReactNode
  id?: string
  testId: string
  alertRef?: Ref<HTMLDivElement>
}) {
  const Icon = tone === 'error' ? CircleAlert : AlertTriangle
  return (
    <div
      ref={alertRef}
      tabIndex={-1}
      role="alert"
      id={id}
      data-testid={testId}
      className={cn(
        // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
        'flex gap-2.5 rounded-xl border p-3 text-sm outline-none',
        TONE[tone].box,
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
          'mt-0.5 h-4 w-4 shrink-0',
          TONE[tone].icon,
        )}
      />
      <div className="min-w-0">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <p>{children}</p> : null}
      </div>
    </div>
  )
}

/** The consent: the whole row ticks it. */
export function Consent({
  id,
  testId,
  checked,
  locked = false,
  hint,
  onChange,
  children,
}: {
  id: string
  testId: string
  checked: boolean
  /** It cannot be given yet. The box stays focusable and `hint` says why. */
  locked?: boolean
  hint?: ReactNode
  onChange: (checked: boolean) => void
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
        'rounded-xl border border-border bg-card transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring',
        !locked && 'hover:bg-accent',
      )}
    >
      <label
        data-testid={`${testId}-label`}
        className={cn(
          'flex min-h-12 items-start gap-3 p-3',
          hint && 'pb-1',
          locked ? 'cursor-not-allowed text-muted-foreground' : 'cursor-pointer',
        )}
      >
        <input
          type="checkbox"
          data-testid={testId}
          className="h-6 w-6 shrink-0 accent-primary outline-none aria-disabled:cursor-not-allowed aria-disabled:opacity-45"
          checked={checked}
          aria-disabled={locked}
          aria-describedby={locked ? `${id}-hint` : undefined}
          onChange={(event) => {
            if (!locked) onChange(event.target.checked)
          }}
        />
        <span id={id} className="text-sm leading-6">
          {children}
        </span>
      </label>
      {hint ? (
        // Its line stays when it has nothing to say, so that nothing moves.
        <p
          id={`${id}-hint`}
          data-testid="consent-hint"
          className={cn(
            // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            'pr-3 pb-3 pl-12 text-[13px] leading-[18px] text-muted-foreground',
            !locked && 'invisible',
          )}
        >
          {hint}
        </p>
      ) : null}
    </div>
  )
}

/** A step with nothing to do in it: an icon, what it is, and what happens next. */
export function StepNotice({
  icon: Icon,
  iconClass = 'text-muted-foreground',
  title,
  text,
  testId,
  children,
}: {
  icon: LucideIcon
  iconClass?: string
  title: ReactNode
  text: ReactNode
  testId: string
  children?: ReactNode
}) {
  return (
    <div
      data-testid={testId}
      className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-6 py-10 text-center"
    >
      <Icon
        aria-hidden
        className={cn(
          // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
          'h-8 w-8',
          iconClass,
        )}
      />
      <p className="font-semibold">{title}</p>
      <p className="max-w-xs text-sm text-balance text-muted-foreground">{text}</p>
      {children}
    </div>
  )
}

export function RetryButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <BusyButton variant="secondary" busy={busy} onClick={onClick}>
      <Trans>Спробувати ще</Trans>
    </BusyButton>
  )
}
