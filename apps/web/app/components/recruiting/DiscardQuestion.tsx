import { useLingui } from '@lingui/react/macro'
import { ConfirmCard } from './ConfirmCard'

/** «Закрити без збереження?»: the one question before typed text is lost. */
export function DiscardQuestion({
  open,
  onBack,
  onAct,
}: {
  open: boolean
  onBack: () => void
  onAct: () => void
}) {
  const { t } = useLingui()
  return (
    <ConfirmCard
      open={open}
      title={t`Закрити без збереження?`}
      description={t`Введене у формі буде втрачено.`}
      back={t`Повернутися до форми`}
      act={t`Закрити`}
      destructive
      testId="form-discard"
      onBack={onBack}
      onAct={onAct}
    />
  )
}
