import { Loader2 } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button, buttonVariants } from '@/components/ui/button'
import { ResponsiveSheet, ResponsiveSheetClose } from '@/components/ui/responsive-sheet'
import { useDeviceClass } from '@/hooks/use-device-class'
import { cn } from '@/lib/utils'

export interface HireConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  companyName: string
  seniorName?: string | undefined // row «Сеньйор» only when given (the caller omits it for a SENIOR viewer)
  onConfirm: () => void // «Перемістити»
  pending?: boolean // true: «Перемістити» shows the pending state and both buttons are disabled
}

// Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
const BUTTON_SIZE = 'min-h-11 whitespace-nowrap lg:min-h-9'

/**
 * The confirm before a first move to «Найнято» (spec §5). Tablet/desktop: a centred alert dialog
 * (`ResponsiveSheet` cannot carry `role="alertdialog"`); phone: the bottom sheet.
 * Presentational: «Перемістити» only calls `onConfirm` (it never closes, so the caller does not read
 * it as a dismiss); «Скасувати», Escape and the sheet's own close call `onOpenChange(false)`.
 */
export function HireConfirmDialog({
  open,
  onOpenChange,
  companyName,
  seniorName,
  onConfirm,
  pending = false,
}: HireConfirmDialogProps): React.JSX.Element {
  const device = useDeviceClass()
  const title = <Trans>Перемістити на стадію «Найнято»?</Trans>
  const text = (
    <Trans>
      Буде створено проєкт, який чекатиме на рішення сеньйора. Картку можна буде повернути на стадію
      «Оффер», але створений проєкт залишиться.
    </Trans>
  )

  // Pending primary per primitives-v2 §2.y: keeps its label and width, spinner inside, activation blocked in code.
  const confirm = (
    <Button
      type="button"
      aria-disabled={pending || undefined}
      aria-busy={pending || undefined}
      onClick={() => {
        if (!pending) onConfirm()
      }}
      // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: style classes only — no unit test can observe a look; manual-qa checks it
      className={cn(BUTTON_SIZE, 'w-full', pending && 'cursor-not-allowed opacity-70')}
    >
      {pending ? (
        <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
      ) : null}
      <Trans>Перемістити</Trans>
    </Button>
  )
  const cancelLabel = <Trans>Скасувати</Trans>
  // Stryker disable next-line ObjectLiteral,StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
  const cancelClass = cn(buttonVariants({ variant: 'secondary' }), BUTTON_SIZE, 'mt-0 w-full')

  const details = (
    <dl className="divide-y divide-border border-y border-border text-sm">
      <DetailRow term={<Trans>Компанія</Trans>} value={companyName} />
      {seniorName ? <DetailRow term={<Trans>Сеньйор</Trans>} value={seniorName} /> : null}
      <DetailRow term={<Trans>Стадія</Trans>} value={<Trans>Найнято</Trans>} />
    </dl>
  )

  if (device === 'mobile') {
    return (
      <ResponsiveSheet
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        description={text}
        dismissible={!pending}
        footer={
          // Phone footer (spec §9): stacked full width, primary on top.
          <div className="flex w-full flex-col gap-2">
            {confirm}
            <ResponsiveSheetClose className={cancelClass} disabled={pending}>
              {cancelLabel}
            </ResponsiveSheetClose>
          </div>
        }
      >
        {details}
      </ResponsiveSheet>
    )
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (next || !pending) onOpenChange(next)
      }}
    >
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        {details}
        {/* Tablet/desktop footer (spec §9): two equal halves, secondary left, primary right. */}
        <div className="grid grid-cols-2 gap-2">
          <AlertDialogCancel className={cancelClass} disabled={pending}>
            {cancelLabel}
          </AlertDialogCancel>
          {confirm}
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function DetailRow({ term, value }: { term: React.ReactNode; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-3 py-2.5">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="break-words">{value}</dd>
    </div>
  )
}
