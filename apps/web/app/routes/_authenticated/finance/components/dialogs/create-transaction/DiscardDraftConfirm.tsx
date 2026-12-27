import { Trans } from '@lingui/react/macro'
import { useLocale } from '@/lib/i18n'
import type { CreateDraft } from '../../../create-drafts'
import { draftMoney } from '../../../draft-view'
import { useViewer } from '../edit/use-viewer'
import { ConfirmCard } from './ConfirmCard'

/** «Видалити чернетку?» for a failed or an unknown draft. */
export function DiscardDraftConfirm({
  open,
  draft,
  onKeep,
  onDiscard,
}: {
  open: boolean
  draft: CreateDraft
  onKeep: () => void
  onDiscard: () => void
}) {
  const amount = draftMoney(draft, useLocale(), useViewer().role)
  return (
    <ConfirmCard
      open={open}
      title={<Trans>Видалити чернетку {amount}?</Trans>}
      safe={<Trans>Залишити</Trans>}
      act={<Trans>Видалити</Trans>}
      destructive
      onSafe={onKeep}
      onAct={onDiscard}
      testId="create-transaction-discard"
    >
      {draft.phase === 'unknown' ? (
        <Trans>
          Сума, поля й чек зникнуть із пристрою. Якщо транзакцію вже збережено, вона залишиться в
          списку.
        </Trans>
      ) : (
        <Trans>Сума, поля й чек зникнуть. Цю дію не можна скасувати.</Trans>
      )}
    </ConfirmCard>
  )
}
