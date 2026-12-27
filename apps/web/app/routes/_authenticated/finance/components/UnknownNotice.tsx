import { useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { AlertTriangle, Loader2, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { clock } from '../draft-view'

/** The widest clock time, so the line under the title has its height before the first check. */
const MIDDAY = new Date(2026, 0, 1, 20, 0).getTime()

/**
 * A write whose answer was lost: what to do, a check that says what it found, and the way to let the
 * row go. An unchanged row proves nothing right after a lost answer, so the check then only says that
 * it is still not known. The three texts share one place: the notice never changes its height.
 */
export function UnknownNotice({
  testId,
  className,
  advice,
  onCheck,
  onAcknowledge,
}: {
  testId: string
  className?: string
  advice: string
  /** `false`: the row could not be read. */
  onCheck: () => Promise<boolean>
  onAcknowledge?: (() => void) | undefined
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const [isChecking, setChecking] = useState(false)
  const [found, setFound] = useState<{ isRead: boolean; at: number } | null>(null)
  const time = clock(found?.at ?? MIDDAY, locale)
  const texts = {
    advice,
    same: t`Поки невідомо. Перевірено о ${time}.`,
    failed: `${t`Не вдалося перевірити.`} ${t`Спробуйте ще раз трохи пізніше.`}`,
  }
  const shown = !found ? 'advice' : found.isRead ? 'same' : 'failed'
  const check = async () => {
    if (isChecking) return
    setChecking(true)
    const isRead = await onCheck()
    setFound({ isRead, at: Date.now() })
    setChecking(false)
  }
  return (
    <div
      data-testid={testId}
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        'flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm',
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-300" />
        <div className="min-w-0 flex-1 space-y-1">
          <p role="alert" className="font-medium">
            {t`Невідомо, чи збережено зміни`}
          </p>
          <div className="grid text-muted-foreground [&>p]:[grid-area:1/1]">
            {Object.entries(texts).map(([key, text]) => (
              <p
                key={key}
                data-testid={key === shown ? `${testId}-text` : undefined}
                // What a check found is read out by the region below, once.
                aria-hidden={key !== 'advice' || shown !== 'advice'}
                className={key === shown ? undefined : 'invisible'}
              >
                {text}
              </p>
            ))}
          </div>
          <span role="status" className="sr-only">
            {!isChecking && shown !== 'advice' && texts[shown]}
          </span>
        </div>
      </div>
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-11 aria-disabled:cursor-progress sm:h-8 sm:pointer-coarse:h-11"
          onClick={() => void check()}
          aria-disabled={isChecking || undefined}
          aria-busy={isChecking || undefined}
        >
          {isChecking ? (
            <Loader2
              aria-hidden="true"
              className="size-4 animate-spin motion-reduce:animate-none"
            />
          ) : (
            <RotateCw aria-hidden="true" className="size-4" />
          )}
          {t`Оновити`}
        </Button>
        {onAcknowledge && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-11 sm:h-8 sm:pointer-coarse:h-11"
            onClick={onAcknowledge}
          >
            {t`Зрозуміло`}
          </Button>
        )}
      </div>
    </div>
  )
}
