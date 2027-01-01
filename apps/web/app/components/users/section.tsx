import { useId } from 'react'
import { cn } from '@/lib/utils'
import { Label } from '@/components/ui/label'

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
  className,
}: {
  title: string
  children: React.ReactNode
  className?: string
}) {
  const headingId = useId()
  return (
    <section
      aria-labelledby={headingId}
      className={cn('rounded-md border border-border/60 bg-muted/20 p-3 space-y-3', className)}
    >
      <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  )
}

/** What a field gives its control: the name comes from the label, the error or hint describes it. */
export type FieldControlProps = { id: string; 'aria-describedby': string | undefined }

export function Field({
  label,
  error,
  required,
  hint,
  hintId,
  errorId,
  children,
}: {
  label: string
  error?: string | undefined
  /** `id` of the error line, for a control that sets its own `aria-describedby`. */
  errorId?: string | undefined
  required?: boolean | undefined
  /** Inline helper text below the label — shown before/instead of error. */
  hint?: string | undefined
  /** `id` of the hint line, for a control that sets its own `aria-describedby`. */
  hintId?: string | undefined
  /** A function for a single control, which spreads the props it gets; nodes for anything else. */
  children: React.ReactNode | ((control: FieldControlProps) => React.ReactNode)
}) {
  const ownId = useId()
  const errorLineId = errorId ?? `${ownId}-error`
  const hintLineId = hintId ?? `${ownId}-hint`
  const wired = typeof children === 'function'
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={wired ? ownId : undefined} className={cn(error && 'text-destructive')}>
        {label}
        {required && <span className="ml-0.5 text-destructive">*</span>}
      </Label>
      {wired
        ? children({
            id: ownId,
            'aria-describedby': error ? errorLineId : hint ? hintLineId : undefined,
          })
        : children}
      {error ? (
        // Announced when it appears: the focus may be on another control by then.
        <p id={errorLineId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={hintLineId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  )
}
