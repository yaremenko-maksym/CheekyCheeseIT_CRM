import { Trans, useLingui } from '@lingui/react/macro'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { FIELD_LABEL } from '../create-transaction/shared'

export function EditNotes({
  value,
  onChange,
}: {
  value: string
  onChange: (notes: string) => void
}) {
  const { t } = useLingui()
  return (
    <div className="space-y-1.5">
      <Label htmlFor="edit-notes" className={FIELD_LABEL}>
        <Trans>Опис</Trans>
      </Label>
      <Textarea
        id="edit-notes"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t`Додаткова інформація`}
        rows={2}
        className="resize-none bg-secondary/40 text-base"
      />
    </div>
  )
}
