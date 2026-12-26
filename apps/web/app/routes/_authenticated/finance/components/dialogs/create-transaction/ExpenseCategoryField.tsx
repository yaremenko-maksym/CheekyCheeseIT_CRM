import { Trans, useLingui } from '@lingui/react/macro'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_MESSAGES } from '../../../constants'
import { FIELD, FIELD_ERROR, FIELD_LABEL } from './shared'

// Expense category — owner override 2026-09-28 (i18n-3d-pr3): FREE TEXT, not a
// closed Select (see the identical note in `AdminEditTransactionDialog`). The
// Input IS the field; the chips below are translated quick-fill suggestions
// only — clicking one fills the input, it does not validate or lock the
// operator into these three.
export function ExpenseCategoryField({
  category,
  setCategory,
  error,
  idPrefix = 'create-transaction',
}: {
  category: string
  setCategory: (v: string) => void
  error?: string | undefined
  idPrefix?: string
}) {
  const { t, i18n } = useLingui()
  return (
    <div className="space-y-1.5">
      <Label htmlFor={`${idPrefix}-expense-category-input`} className={FIELD_LABEL}>
        <Trans>Категорія</Trans>
      </Label>
      <Input
        id={`${idPrefix}-expense-category-input`}
        value={category}
        onChange={(e) => setCategory(e.target.value)}
        enterKeyHint="next"
        placeholder={t`Категорія витрати`}
        className={cn(FIELD, error && 'border-destructive')}
        aria-invalid={!!error}
        aria-describedby={error ? `${idPrefix}-category-error` : undefined}
        data-testid={`${idPrefix}-expense-category-input`}
      />
      {error && (
        <p
          id={`${idPrefix}-category-error`}
          className={FIELD_ERROR}
          data-testid={`${idPrefix}-error-category`}
        >
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {EXPENSE_CATEGORIES.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => setCategory(i18n._(EXPENSE_CATEGORY_MESSAGES[c]!))}
            className={cn(
              'flex min-h-11 items-center rounded-lg border px-4 text-sm transition-colors',
              category === i18n._(EXPENSE_CATEGORY_MESSAGES[c]!)
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-border text-muted-foreground hover:border-border/80 hover:bg-muted/50',
            )}
            data-testid={`${idPrefix}-expense-category-suggestion-${EXPENSE_CATEGORIES.indexOf(c)}`}
          >
            {i18n._(EXPENSE_CATEGORY_MESSAGES[c]!)}
          </button>
        ))}
      </div>
    </div>
  )
}
