import { Trans, useLingui } from '@lingui/react/macro'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { FIELD_LABEL } from '../create-transaction/shared'
import { useAutoHeight } from '../use-auto-height'

export function EditNotes({
  value,
  onChange,
}: {
  value: string
  onChange: (notes: string) => void
}) {
  const { t } = useLingui()
  const ref = useAutoHeight(value)
  return (
    <div className="space-y-1.5">
      <Label htmlFor="edit-notes" className={FIELD_LABEL}>
        <Trans>Опис</Trans>
      </Label>
      <Textarea
        ref={ref}
        id="edit-notes"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t`Додаткова інформація`}
        rows={2}
        // Six lines of 24 px and the padding.
        className="max-h-[168px] resize-none bg-secondary/40 py-3 text-base leading-6"
      />
    </div>
  )
}
