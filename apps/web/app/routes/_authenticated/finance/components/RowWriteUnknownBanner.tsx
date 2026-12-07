import { useLingui } from '@lingui/react/macro'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { acknowledgeRowWrite, useRowWrite } from '../row-writes'

/**
 * §9.2 unknown outcome on the detail / pane / panel: «Невідомо, чи зміну збережено» with «Оновити»
 * (refetch; a changed status ends the marker) and «Зрозуміло» (A-3, ends it now).
 */
export function RowWriteUnknownBanner({
  txId,
  onRefresh,
}: {
  txId: string
  onRefresh: () => void
}) {
  const { t } = useLingui()
  const write = useRowWrite(txId)
  if (write?.phase !== 'unknown') return null
  return (
    <div
      role="alert"
      data-testid="row-write-unknown-banner"
      className="mb-4 flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
    >
      <p className="flex items-start gap-2 font-medium">
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-300" />
        {t`Невідомо, чи зміну збережено`}
      </p>
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-11 sm:h-8"
          onClick={onRefresh}
        >
          {t`Оновити`}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-11 sm:h-8"
          onClick={() => acknowledgeRowWrite(txId)}
        >
          {t`Зрозуміло`}
        </Button>
      </div>
    </div>
  )
}
