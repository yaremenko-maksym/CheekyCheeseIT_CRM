import * as React from 'react'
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
  children: React.ReactElement<ControlProps>
}

/**
 * Label above, control, then hint and error under it, so neither ever moves the input box. The
 * error slot is always rendered with one line reserved (OD-4: a blur error must not push the field
 * the user is tapping next). shortcut: an error longer than one line still grows the slot; keep
 * field errors to one line.
 */
export function FormField({
  label,
  error,
  hint,
  required,
  children,
}: FormFieldProps): React.JSX.Element {
  const autoId = React.useId()
  const id = children.props.id ?? autoId
  const hintId = `${autoId}-hint`
  const errorId = `${autoId}-error`
  const describedBy =
    [children.props['aria-describedby'], hint ? hintId : null, error ? errorId : null]
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <div className="flex flex-col gap-2">
      <label
        htmlFor={id}
        className="text-[15px] leading-5 text-muted-foreground lg:pointer-fine:text-[13px] lg:pointer-fine:leading-4"
      >
        {label}
      </label>
      {React.cloneElement(children, {
        id,
        'aria-describedby': describedBy,
        // Set only when FormField has a value, so a child's own aria-invalid / aria-required survive.
        ...(error ? { 'aria-invalid': true } : {}),
        ...(required ? { 'aria-required': true } : {}),
        className: cn(children.props.className, CONTROL_CLASS),
      } as ControlProps)}
      {hint ? (
        <p
          id={hintId}
          className="text-[13px] leading-[18px] text-muted-foreground lg:pointer-fine:text-xs lg:pointer-fine:leading-4"
        >
          {hint}
        </p>
      ) : null}
      <p
        data-testid="form-field-error-slot"
        className="flex min-h-[18px] gap-2 text-[13px] leading-[18px] text-destructive lg:pointer-fine:min-h-4 lg:pointer-fine:text-xs lg:pointer-fine:leading-4"
      >
        {error ? (
          <>
            <CircleAlert aria-hidden className="mt-px size-4 shrink-0" />
            <span id={errorId}>{error}</span>
          </>
        ) : null}
      </p>
    </div>
  )
}
