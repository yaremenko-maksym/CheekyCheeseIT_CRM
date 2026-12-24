import { useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { ObjectWriter } from '@/hooks/use-object-writer'
import type { CheckResult } from '@/lib/object-writes'
import { PendingButton } from './PendingButton'

/**
 * A write that got no answer is neither saved nor lost: this says so and asks the server. It cannot
 * be closed, because until a check settles the write no other one of this object is sent.
 */
export function UnansweredWrite({
  writer,
  subject,
  onSettled,
}: {
  writer: ObjectWriter
  /** The object, where the notice stands away from it. */
  subject?: string
  onSettled?: (result: 'saved' | 'unchanged') => void
}) {
  const { t } = useLingui()
  const [last, setLast] = useState<CheckResult | null>(null)
  if (writer.state !== 'unknown' && writer.state !== 'checking') return null

  const check = async () => {
    const result = await writer.check()
    setLast(result)
    if (result === 'saved' || result === 'unchanged') onSettled?.(result)
  }

  return (
    <div
      role="alert"
      data-testid="write-unanswered"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3"
    >
      <div className="min-w-0 flex-1 basis-56 text-[15px] leading-5">
        {subject ? <p className="font-semibold wrap-anywhere">{subject}</p> : null}
        <p>{t`Відповіді не було. Невідомо, чи зміни збережено.`}</p>
        <p className="text-[13px] leading-[18px] text-muted-foreground">
          {last === 'running'
            ? t`Змін поки немає, але сервер ще може їх зберегти. Перевірте ще раз за хвилину.`
            : last === 'failed'
              ? t`Перевірити не вдалося. Спробуйте ще раз.`
              : t`Перевірте, перш ніж змінювати щось ще.`}
        </p>
      </div>
      <PendingButton
        variant="outline"
        pending={writer.state === 'checking'}
        onClick={() => void check()}
      >
        {t`Перевірити`}
      </PendingButton>
    </div>
  )
}
