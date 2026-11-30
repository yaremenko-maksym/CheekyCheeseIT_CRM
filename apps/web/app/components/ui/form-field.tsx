import * as React from 'react'
import { Trans } from '@lingui/react/macro'
import { CircleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Field sizing (primitives-v2 §4): 48 px / 16 px text under a coarse pointer at every width (no
 * iOS zoom, an iPad at 1180 included), 36 px / 14 px only on a desktop with a fine pointer.
 * `md:text-base` overrides the shared Input's own `md:text-sm`. `min-h` so a textarea still grows.
 */
const CONTROL_CLASS =
  'min-h-12 border-input-border text-base md:text-base lg:pointer-fine:min-h-9 lg:pointer-fine:text-sm ' +
  'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 ' +
  'aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/25 ' +
  'disabled:border-dashed'

interface ControlProps {
  id?: string
  className?: string
  'aria-describedby'?: string
}

export interface FormFieldProps {
  label: React.ReactNode
  error?: string
  hint?: React.ReactNode
  required?: boolean
  /** Appends the muted «(необов’язково)» suffix to the label (primitives-v2 §12 «Required and optional»). */
  optional?: boolean
  children: React.ReactElement<ControlProps>
}

/**
 * Label above, control, then one reserved 18 px message line (primitives-v2 §12 «The message slot»,
 * OD-4): the hint sits in it and an error replaces the hint in the same line, so a blur error never
 * changes the field's height or pushes the field the user is tapping next. While an error shows, the
 * hint stays in the description as a visually hidden copy. shortcut: an error longer than one line
 * still grows the slot; keep field errors to one line.
 */
export function FormField({
  label,
  error,
  hint,
  required,
  optional,
  children,
}: FormFieldProps): React.JSX.Element {
  const autoId = React.useId()
  const id = children.props.id ?? autoId
  const hintId = `${autoId}-hint`
  const errorId = `${autoId}-error`
  const describedBy =
    [children.props['aria-describedby'], error ? errorId : null, hint ? hintId : null]
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <div className="flex flex-col gap-2">
      <label
        htmlFor={id}
        className="text-[15px] leading-5 font-medium text-muted-foreground lg:pointer-fine:text-[13px] lg:pointer-fine:leading-4"
      >
        {label}
        {optional ? (
          <>
            {' '}
            <span className="font-normal">
              <Trans>(необов’язково)</Trans>
            </span>
          </>
        ) : null}
      </label>
      {React.cloneElement(children, {
        id,
        'aria-describedby': describedBy,
        // Set only when FormField has a value, so a child's own aria-invalid / aria-required survive.
        ...(error ? { 'aria-invalid': true } : {}),
        ...(required ? { 'aria-required': true } : {}),
        className: cn(children.props.className, CONTROL_CLASS),
      } as ControlProps)}
      <p
        data-testid="form-field-message-slot"
        className="flex min-h-[18px] gap-2 text-[13px] leading-[18px] lg:pointer-fine:min-h-4 lg:pointer-fine:text-xs lg:pointer-fine:leading-4"
      >
        {error ? (
          <span className="flex gap-2 text-destructive">
            {/* 1 + 16 fits the 18 px coarse line; the 16 px fine line takes no offset. */}
            <CircleAlert
              aria-hidden
              data-testid="form-field-error-icon"
              className="mt-px size-4 shrink-0 lg:pointer-fine:mt-0"
            />
            <span id={errorId}>{error}</span>
          </span>
        ) : null}
        {hint ? (
          <span id={hintId} className={error ? 'sr-only' : 'text-muted-foreground'}>
            {hint}
          </span>
        ) : null}
      </p>
    </div>
  )
}
