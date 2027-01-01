import { useContext, useId } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { cn } from '@/lib/utils'
import { Label } from '@/components/ui/label'
import { FieldNotesContext, useFieldIssue } from './form-issues'

/**
 * Generic section wrapper for sectioned dialogs
 * (Identity / Contacts / Tech / Finance / Team).
 *
 * Uses semantic `<section aria-labelledby>` + `<h3>` so screen readers
 * announce the section title when navigating into the group.
 */
export function Section({
  title,
  children,
  hideTitle,
}: {
  title: string
  children: React.ReactNode
  /** The step name above already says it: the heading stays for screen readers. */
  hideTitle?: boolean | undefined
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h3
        id={headingId}
        className={cn(
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          'text-xs font-medium uppercase tracking-wide text-muted-foreground',
          hideTitle && 'sr-only',
        )}
      >
        {title}
      </h3>
      {children}
    </section>
  )
}

/** 44 px controls under 1024 px and under a finger, whatever the shared component's own height is. */
export const TOUCH_CONTROLS =
  'max-lg:[&_input:not([type=range])]:h-11 pointer-coarse:[&_input:not([type=range])]:h-11 max-lg:[&_[role=combobox]]:h-11 pointer-coarse:[&_[role=combobox]]:h-11 max-lg:[&_[role=radio]]:min-h-11 pointer-coarse:[&_[role=radio]]:min-h-11'

/** What a `Field` gives its control: the label, the hint and the error are tied to it. */
export interface FieldControl {
  id: string
  'aria-invalid': true | undefined
  'aria-describedby': string | undefined
}

/** «Ваше: …» under a field that shows the server's newer value (R7-02). */
export function FieldNote({ name }: { name: string }) {
  const { i18n, t } = useLingui()
  const note = useContext(FieldNotesContext)[name]
  if (!note) return null
  const mine = note.map((part) => (typeof part === 'string' ? part : i18n._(part))).join(', ')
  return (
    <p
      className="text-xs text-amber-300 [overflow-wrap:anywhere]"
      data-testid={`field-note-${name}`}
    >
      <Trans>Ваше: {mine || t`Не вказано`}</Trans>
    </p>
  )
}

export function Field({
  label,
  name,
  error: ownError,
  required,
  hint,
  children,
}: {
  label: string
  /** Form field: shows its issue from `FormIssuesContext` and keeps the room for the message. */
  name?: string | undefined
  error?: string | undefined
  required?: boolean | undefined
  /** Helper text under the control; an error takes its place without moving the next field. */
  hint?: string | undefined
  /** A control that takes `FieldControl`, or a group that names itself. */
  children: React.ReactNode | ((control: FieldControl) => React.ReactNode)
}) {
  const id = useId()
  const messageId = `${id}message`
  const issue = useFieldIssue(name)
  const error = ownError ?? issue
  const wired = typeof children === 'function'
  return (
    <div className="grid gap-1.5">
      <Label
        {...(wired && { htmlFor: id })}
        // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: colour only, the message and `aria-invalid` say it
        className={cn('text-muted-foreground', error && 'text-destructive')}
      >
        {label}
        {required && <span className="ml-0.5 text-destructive">*</span>}
      </Label>
      {wired
        ? children({
            id,
            'aria-invalid': error ? true : undefined,
            'aria-describedby': error || hint ? messageId : undefined,
          })
        : children}
      {name ? <FieldNote name={name} /> : null}
      <div
        // Stryker disable next-line ConditionalExpression,StringLiteral: layout only; happy-dom computes no layout
        className={cn('grid text-xs', name ? 'min-h-8' : 'empty:hidden')}
      >
        {hint ? (
          <p
            {...(!error && { id: messageId })}
            className={cn(
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'text-muted-foreground [grid-area:1/1]',
              // The hidden hint keeps its lines, so an error moves nothing.
              error && 'invisible',
            )}
          >
            {hint}
          </p>
        ) : null}
        {error ? (
          // Announced when it appears: the focus may be on another control by then.
          <p id={messageId} role="alert" className="text-destructive [grid-area:1/1]">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  )
}
