import { type ReactNode, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import { Question } from './Question'
import { useFocusTitle } from './use-focus-title'

// Stryker disable next-line StringLiteral: a size, which only a browser can measure
const ACTION = 'h-11 lg:pointer-fine:h-9'

/** Another version was published under the admin's unpublished text: which one goes on. */
export function ConflictNotice({
  version,
  gone,
  onTheirs,
  onMine,
}: {
  version: number | undefined
  /** Said when there is no published version any more. */
  gone: ReactNode
  onTheirs: () => void
  onMine: () => void
}) {
  const [asked, setAsked] = useState(false)
  const box = useFocusTitle()
  return (
    <div
      ref={box}
      role="alert"
      data-testid="version-conflict"
      className="flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm sm:flex-row sm:items-center"
    >
      <p className="min-w-0 flex-1">
        {version === undefined ? (
          gone
        ) : (
          <Trans>Поки ви редагували, опубліковано версію {version}. Ваш текст лишився тут.</Trans>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" className={ACTION} onClick={() => setAsked(true)}>
          <Trans>Взяти нову версію</Trans>
        </Button>
        <Button variant="secondary" className={ACTION} onClick={onMine}>
          <Trans>Лишити мій текст</Trans>
        </Button>
      </div>
      <Question
        open={asked}
        title={<Trans>Відкинути ваші зміни?</Trans>}
        text={<Trans>Замість вашого тексту відкриється опублікована версія.</Trans>}
        keep={<Trans>Лишити мій текст</Trans>}
        drop={<Trans>Відкинути</Trans>}
        onKeep={() => setAsked(false)}
        onDrop={onTheirs}
      />
    </div>
  )
}
