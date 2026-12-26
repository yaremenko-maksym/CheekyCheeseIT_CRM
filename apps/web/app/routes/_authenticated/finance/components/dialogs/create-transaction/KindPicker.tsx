import { useState, type KeyboardEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Check, ChevronDown } from 'lucide-react'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { useDeviceClass } from '@/hooks/use-device-class'
import { FINE_POINTER_QUERY, useMediaQuery } from '@/hooks/use-media-query'
import { cn } from '@/lib/utils'
import { TYPE_ICONS, typeDescriptionMessage, typeLabel, type DialogTxType } from './shared'

// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const PILL =
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  'h-11 w-fit gap-2 rounded-lg border-input-border bg-secondary/40 px-4 text-[15px] font-semibold shadow-none'

/**
 * The kind of the new transaction: a pill that opens a picker sheet on the phone and a listbox from
 * 640 px. Rows follow the pointer, not the width: 56 px with a subtitle under a coarse one, 36 px
 * with the number keys under a fine one.
 */
export function KindPicker({
  availableTypes,
  type,
  onSelectType,
  isAdmin,
}: {
  availableTypes: DialogTxType[]
  type: DialogTxType
  onSelectType: (txType: DialogTxType) => void
  isAdmin: boolean
}) {
  const { t, i18n } = useLingui()
  const [open, setOpen] = useState(false)
  const device = useDeviceClass()
  const finePointer = useMediaQuery(FINE_POINTER_QUERY)
  const label = typeLabel(type, i18n)
  const pick = (txType: DialogTxType) => {
    setOpen(false)
    if (txType !== type) onSelectType(txType)
  }

  if (device === 'mobile') {
    return (
      <>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={t`Тип: ${label}`}
          onClick={() => setOpen(true)}
          className={cn(
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            'flex items-center border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            PILL,
          )}
          data-testid="create-transaction-kind-trigger"
        >
          {label}
          <ChevronDown className="h-4 w-4 opacity-50" aria-hidden />
        </button>
        <BottomSheet open={open} onOpenChange={setOpen} title={t`Тип`}>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {availableTypes.map((txType) => (
              <li key={txType}>
                <button
                  type="button"
                  aria-current={txType === type}
                  onClick={() => pick(txType)}
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  data-testid={`create-transaction-type-${txType.toLowerCase()}`}
                >
                  <KindRow
                    txType={txType}
                    label={typeLabel(txType, i18n)}
                    subtitle={i18n._(typeDescriptionMessage(txType, isAdmin))}
                  />
                  {
                    // Stryker disable next-line all: the visible twin of `aria-current` above, hidden from assistive tech.
                    txType === type && (
                      <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                    )
                  }
                </button>
              </li>
            ))}
          </ul>
        </BottomSheet>
      </>
    )
  }

  const onNumberKey = (e: KeyboardEvent) => {
    const txType = availableTypes[Number(e.key) - 1]
    if (!txType) return
    e.preventDefault()
    pick(txType)
  }
  return (
    <Select
      open={open}
      onOpenChange={setOpen}
      value={type}
      onValueChange={(v) => pick(v as DialogTxType)}
    >
      <SelectTrigger
        aria-label={t`Тип: ${label}`}
        className={PILL}
        data-testid="create-transaction-kind-trigger"
      >
        {label}
      </SelectTrigger>
      <SelectContent className="min-w-[300px]" onKeyDown={onNumberKey}>
        {availableTypes.map((txType, i) => (
          <SelectItem
            key={txType}
            value={txType}
            className={finePointer ? 'h-9' : 'min-h-14 sm:min-h-14'}
            data-testid={`create-transaction-type-${txType.toLowerCase()}`}
          >
            <span className="flex items-center gap-3">
              <KindRow
                txType={txType}
                label={typeLabel(txType, i18n)}
                subtitle={finePointer ? undefined : i18n._(typeDescriptionMessage(txType, isAdmin))}
              />
              {finePointer && (
                <kbd
                  aria-hidden="true"
                  className="rounded border border-border px-1 font-mono text-[11px] leading-4 text-muted-foreground"
                >
                  {i + 1}
                </kbd>
              )}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function KindRow({
  txType,
  label,
  subtitle,
}: {
  txType: DialogTxType
  label: string
  subtitle: string | undefined
}) {
  return (
    <>
      <span className="shrink-0 text-muted-foreground" aria-hidden>
        {TYPE_ICONS[txType]}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        {
          // Stryker disable next-line LogicalOperator: without a subtitle the mutant adds an empty span.
          subtitle && <span className="block text-xs text-muted-foreground">{subtitle}</span>
        }
      </span>
    </>
  )
}
