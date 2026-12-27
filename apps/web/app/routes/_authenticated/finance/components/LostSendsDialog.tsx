import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { useLocale } from '@/lib/i18n'
import { amountFieldText } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { since, tagForLost, useCheckedList } from '../check-list'
import { openPrefilled } from '../create-drafts'
import { dropSendMarker, lostSends, type LostSend } from '../create-send-markers'
import { viewerMoney } from '../draft-view'
import { tValues } from '../constants'
import { CheckedRows, moment } from './dialogs/create-transaction/CheckedRows'
import { useViewer } from './dialogs/edit/use-viewer'
import { ConfirmCard } from './dialogs/create-transaction/ConfirmCard'

// Module-level `msg` plurals, not the `plural()` macro (breaks under Stryker, see TxDateField).
const SENT_MANY = msg`{n, plural, one {Результат збереження # транзакції невідомий.} other {Результат збереження # транзакцій невідомий.}}`
const FAILED_MANY = msg`{n, plural, one {# транзакцію не збережено: збереження не вдалося.} few {# транзакції не збережено: збереження не вдалося.} many {# транзакцій не збережено: збереження не вдалося.} other {# транзакції не збережено: збереження не вдалося.}}`

/** The longest a request sent just before the close may still be written. */
const LATE_COMMIT_MS = 160_000

function onReturn(look: () => void): () => void {
  const onVisible = () => document.visibilityState === 'visible' && look()
  window.addEventListener('focus', look)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    window.removeEventListener('focus', look)
    document.removeEventListener('visibilitychange', onVisible)
  }
}

/**
 * What a closed or reloaded tab left behind: the drafts are gone with its memory, their markers are
 * not. Creates without an answer come first, then the ones that had failed.
 */
export const LostSendsDialog = ({ userId }: { userId: string }): React.JSX.Element => (
  <LostSends key={userId} userId={userId} />
)

function LostSends({ userId }: { userId: string }) {
  // The markers of this page load and of other open tabs have their drafts, and never show here.
  const [lost, setLost] = useState<LostSend[]>([])
  // Told once on this page: one that was put off returns with the next page load.
  const told = useRef(new Set<string>())
  const [looked, setLooked] = useState({})
  const look = () => setLooked({})
  useEffect(() => {
    void lostSends(userId).then((found) =>
      // An open card does not change under the hand: what came meanwhile is told after it.
      setLost((shown) => (shown.length > 0 ? shown : found.filter((m) => !told.current.has(m.id)))),
    )
  }, [userId, looked])
  // Another tab may close at any time, and nothing tells: this one looks when the person is back.
  // Stryker disable next-line ArrayDeclaration: equivalent, a constant in the list never changes.
  useEffect(() => onReturn(look), [])
  const sent = lost.filter((m) => m.phase === 'sent')

  const close = (markers: LostSend[]) => {
    for (const { id } of markers) told.current.add(id)
    setLost((all) => all.filter((m) => !markers.includes(m)))
    look()
  }
  const forget = (markers: LostSend[]) => {
    for (const { id } of markers) dropSendMarker(userId, id)
    close(markers)
  }
  if (sent.length > 0)
    return (
      <SentAlert
        lost={sent}
        userId={userId}
        onForget={() => forget(sent)}
        // The server may still be writing.
        onLater={() => close(sent)}
      />
    )
  // Only failed ones are left here.
  const [first] = lost
  return first ? (
    <FailedAlert first={first} count={lost.length} onForget={() => forget(lost)} userId={userId} />
  ) : null
}

function FailedAlert({
  first,
  count,
  onForget,
  userId,
}: {
  first: LostSend
  count: number
  onForget: () => void
  userId: string
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const { role } = useViewer()
  const amount = viewerMoney(first.amount, first.currency, locale, role)
  const text = amountFieldText(String(Math.abs(first.amount)))
  const time = moment(first.t, locale)
  const isOne = count === 1
  return (
    <ConfirmCard
      open
      title={isOne ? t`Транзакцію не збережено` : tValues(FAILED_MANY, { n: count })}
      safe={<Trans>Зрозуміло</Trans>}
      act={isOne ? <Trans>Створити ще раз</Trans> : null}
      onSafe={onForget}
      onAct={() => {
        onForget()
        openPrefilled(userId, {
          amount: locale === 'uk' ? text.replace('.', ',') : text,
          currency: first.currency,
        })
      }}
      testId="lost-failed"
    >
      {isOne ? (
        <Trans>
          Транзакцію {amount} не збережено: о {time} збереження не вдалося.
        </Trans>
      ) : (
        <Trans>Найраніший час надсилання: {time}.</Trans>
      )}
    </ConfirmCard>
  )
}

function SentAlert({
  lost,
  userId,
  onForget,
  onLater,
}: {
  lost: LostSend[]
  userId: string
  onForget: () => void
  onLater: () => void
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const [isChecking, setChecking] = useState(false)
  const earliest = Math.min(...lost.map((m) => m.t))
  const checked = useCheckedList(
    isChecking,
    userId,
    Math.max(...lost.map((m) => m.last ?? m.t)) + LATE_COMMIT_MS,
  )
  const { list, isSettled } = checked
  const offset = list?.offset ?? null
  // Stryker disable next-line ArrayDeclaration: equivalent, a stray string has no `createdAt` and the filter drops it.
  const rows = (list?.rows ?? [])
    .filter((tx) => Date.parse(tx.createdAt) >= since(earliest))
    .map((tx) => tagForLost(tx, lost, offset))
  const hasSimilar = rows.some((row) => row.tag === 'similar')
  const [first] = lost
  const { role } = useViewer()
  const amount = first && viewerMoney(first.amount, first.currency, locale, role)
  const time = moment(earliest, locale)
  const close = isSettled ? onForget : onLater

  return (
    <>
      <ConfirmCard
        open={!isChecking}
        title={t`Результат невідомий`}
        safe={<Trans>Закрити</Trans>}
        act={<Trans>Оновити список</Trans>}
        onSafe={onLater}
        onAct={() => setChecking(true)}
        testId="lost-sent"
      >
        {lost.length === 1 ? (
          <Trans>
            Результат збереження транзакції {amount} о {time} невідомий. Вона могла зберегтися:
            перевірте нові записи, перш ніж створювати її знову.
          </Trans>
        ) : (
          <>
            {tValues(SENT_MANY, { n: lost.length })}{' '}
            <Trans>
              Найраніший час надсилання: {time}. Вони могли зберегтися: перевірте нові записи, перш
              ніж створювати їх знову.
            </Trans>
          </>
        )}
      </ConfirmCard>
      <ResponsiveSheet
        open={isChecking}
        onOpenChange={(next) => !next && close()}
        side="center"
        // Stryker disable next-line ArrayDeclaration,StringLiteral: the height of the phone sheet; happy-dom computes no layout.
        detents={['full']}
        testId="lost-check-sheet"
        title={<Trans>Нові записи</Trans>}
        footer={
          <div className="w-full space-y-3">
            <p className="text-[13px] text-muted-foreground">
              {isSettled
                ? t`Якщо транзакції тут немає, створіть її знову.`
                : t`Сервер міг зберегти транзакцію із запізненням. Список оновиться сам.`}
            </p>
            <Button
              onClick={close}
              className="h-11 w-full text-base"
              data-testid="lost-check-close"
            >
              {isSettled ? <Trans>Зрозуміло</Trans> : <Trans>Закрити</Trans>}
            </Button>
          </div>
        }
      >
        <CheckedRows
          since={since(earliest)}
          checked={checked}
          rows={rows}
          note={hasSimilar ? t`Знайдено схожу` : null}
        />
      </ResponsiveSheet>
    </>
  )
}
