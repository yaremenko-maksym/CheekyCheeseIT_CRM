import { useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { CheckResult } from '../project-writes'
import type { ProjectWriter } from '../use-project-writer'

/**
 * A write that got no answer is neither saved nor lost: this says so and asks the server. It cannot
 * be closed, because until a check settles the write no other one of this project is sent.
 */
export function UnansweredWrite({
  writer,
  onSettled,
}: {
  writer: Pick<ProjectWriter, 'state' | 'check' | 'release'>
  onSettled?: (result: 'saved' | 'unchanged') => void
}) {
  const { t } = useLingui()
  const [last, setLast] = useState<CheckResult | null>(null)
  if (writer.state !== 'unknown' && writer.state !== 'checking') return null
  const busy = writer.state === 'checking'

  const check = async () => {
    const result = await writer.check()
    setLast(result)
    if (result === 'saved' || result === 'unchanged') onSettled?.(result)
  }

  return (
    <div
      role="alert"
      data-testid="project-write-unanswered"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3"
    >
      <div className="min-w-0 flex-1 basis-56 text-[15px] leading-5">
        <p>{t`Відповіді не було. Невідомо, чи зміни збережено.`}</p>
        <p className="text-[13px] leading-[18px] text-muted-foreground">
          {last === 'running'
            ? t`Сервер ще може зберегти зміни. Перевірте ще раз за хвилину.`
            : last === 'unseen'
              ? t`Ви не бачите чернеток проєктів, тому перевірити звідси не можна. Запитайте адміністратора, чи є там цей проєкт, і лише тоді дозвольте новий запис.`
              : last === 'failed'
                ? t`Перевірити не вдалося. Спробуйте ще раз.`
                : t`Перевірте, перш ніж змінювати щось ще.`}
        </p>
      </div>
      {last === 'unseen' && !busy ? (
        <Button
          type="button"
          variant="ghost"
          className="h-11 px-4 lg:pointer-fine:h-9"
          onClick={writer.release}
        >
          {t`Дозволити новий запис`}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        className="relative h-11 px-7 lg:pointer-fine:h-9"
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        onClick={() => !busy && void check()}
      >
        {busy ? <Loader2 aria-hidden className="absolute left-2 h-4 w-4 animate-spin" /> : null}
        {t`Перевірити`}
      </Button>
    </div>
  )
}
