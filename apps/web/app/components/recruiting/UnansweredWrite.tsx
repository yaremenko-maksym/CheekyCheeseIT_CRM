import { useEffect, useRef, useState } from 'react'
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
  takesFocus = false,
  onSettled,
}: {
  writer: ObjectWriter
  /** The object, where the notice stands away from it. */
  subject?: string
  /** In a long form the pressed button is out of sight of the notice, so the focus goes to it. */
  takesFocus?: boolean
  onSettled?: (result: 'saved' | 'unchanged') => void
}) {
  const { t } = useLingui()
  const [last, setLast] = useState<CheckResult | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const shown = writer.state === 'unknown' || writer.state === 'checking'
  // A form opened again with the notice in it starts from its first field as usual.
  const wasShown = useRef(shown)
  useEffect(() => {
    if (takesFocus && shown && !wasShown.current) box.current!.focus()
    wasShown.current = shown
  }, [takesFocus, shown])
  if (!shown) return null

  const check = async () => {
    const result = await writer.check()
    setLast(result)
    if (result === 'saved' || result === 'unchanged') onSettled?.(result)
  }

  return (
    <div
      ref={box}
      role="alert"
      tabIndex={-1}
      data-testid="write-unanswered"
      className="flex outline-none flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3"
    >
      <div className="min-w-0 flex-1 basis-56 text-[15px] leading-5">
        {subject ? <p className="font-semibold wrap-anywhere">{subject}</p> : null}
        <p>{t`Сервер не відповів. Невідомо, чи зміни збережено.`}</p>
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
