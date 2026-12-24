import { Check } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { InterviewStage } from '@crm/shared'
import { buttonVariants } from '@/components/ui/button'
import { ResponsiveSheet, ResponsiveSheetClose } from '@/components/ui/responsive-sheet'
import { cn } from '@/lib/utils'
import { ALL_STAGES, STAGE_LABEL_MESSAGES } from '../constants'

export interface StagePickerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  current: InterviewStage
  onPick: (stage: InterviewStage) => void // called for a stage other than `current`; the picker then closes itself
  companyName?: string | undefined // the card being moved, shown under the title as in the move-* frames
}

// Focus the current row on mount: committed before the dialog's focus scope mounts, so it keeps it.
const focusOnMount = (el: HTMLButtonElement | null) => el?.focus()

/**
 * The stage list (spec §5): a bottom sheet on the phone, a centred dialog on tablet and desktop.
 * Presentational: it never sends a move, the caller wires `onPick`.
 */
export function StagePicker({
  open,
  onOpenChange,
  current,
  onPick,
  companyName,
}: StagePickerProps): React.JSX.Element {
  const { i18n } = useLingui()

  const pick = (stage: InterviewStage) => {
    if (stage !== current) onPick(stage)
    onOpenChange(false)
  }

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      side="center"
      title={<Trans>Перемістити на стадію</Trans>}
      description={companyName}
      footer={
        <ResponsiveSheetClose
          className={cn(
            // Stryker disable next-line ObjectLiteral,StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            buttonVariants({ variant: 'secondary' }),
            // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            'min-h-11 w-full whitespace-nowrap sm:w-auto lg:min-h-9',
          )}
        >
          <Trans>Скасувати</Trans>
        </ResponsiveSheetClose>
      }
    >
      <ul className="divide-y divide-border">
        {ALL_STAGES.map((stage) => {
          const isCurrent = stage === current
          return (
            <li key={stage}>
              <button
                type="button"
                ref={isCurrent ? focusOnMount : undefined}
                aria-current={isCurrent ? 'true' : undefined}
                onClick={() => pick(stage)}
                className="flex min-h-11 w-full items-center gap-3 rounded-sm px-2 text-left text-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-8"
              >
                <span className="min-w-0 flex-1 truncate">
                  {i18n._(STAGE_LABEL_MESSAGES[stage])}
                </span>
                {isCurrent ? (
                  <>
                    <span className="text-xs text-muted-foreground">
                      <Trans>зараз</Trans>
                    </span>
                    <Check aria-hidden="true" className="size-4 shrink-0 text-primary" />
                  </>
                ) : null}
              </button>
            </li>
          )
        })}
      </ul>
      {/* A short phone cuts the list between two rows: the fade says that it goes on. -bottom-4 covers the sheet's pb-4. */}
      <div
        aria-hidden="true"
        className="pointer-events-none sticky -bottom-4 h-6 bg-gradient-to-t from-card to-transparent sm:hidden"
      />
    </ResponsiveSheet>
  )
}
