import { useEffect, useRef } from 'react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import type { CreateStep } from './user-dialog/create-steps'

const STEPS: Record<CreateStep, MessageDescriptor> = {
  1: msg`Особа`,
  2: msg`Роль і команда`,
  3: msg`Виплати`,
}

/** Where the create form is: «Крок 1 з 3», the step's name and three bars. */
export function CreateWizardStepper({ current }: { current: CreateStep }) {
  const { i18n } = useLingui()
  const heading = useRef<HTMLHeadingElement>(null)
  const shown = useRef(current)
  // A new step starts at its top, and a screen reader hears its name. Not on open: there the
  // container places the focus.
  useEffect(() => {
    if (shown.current === current) return
    shown.current = current
    // Stryker disable next-line OptionalChaining: equivalent, the heading is mounted when effects run
    heading.current?.focus()
  }, [current])
  return (
    <div className="pb-4" data-testid="wizard-stepper" data-step={current}>
      <h2 ref={heading} tabIndex={-1} className="scroll-mt-4 outline-none">
        <span className="block text-xs text-muted-foreground">
          <Trans>Крок {current} з 3</Trans>
        </span>
        <span className="block text-base font-semibold">{i18n._(STEPS[current])}</span>
      </h2>
      <div aria-hidden className="mt-2 grid grid-cols-3 gap-1.5">
        {[1, 2, 3].map((step) => (
          <div
            key={step}
            data-testid={`wizard-step-${step}`}
            data-state={step <= current ? 'done' : 'upcoming'}
            className="h-1 rounded-full bg-border data-[state=done]:bg-primary"
          />
        ))}
      </div>
    </div>
  )
}
