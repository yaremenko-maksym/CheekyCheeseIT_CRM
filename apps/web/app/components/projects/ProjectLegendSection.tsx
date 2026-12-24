/**
 * ProjectLegendSection — Легенда синьора в контексте проекта.
 *
 * RBAC (per-project, subject excluded):
 *   Доступ (view == edit): ADMIN, HR из той же команды, активный JUNIOR проекта.
 *   Субъект (seniorId / dropId) — НЕ видит свою легенду.
 *   Остальные (другой SENIOR) — не видят.
 *
 * Props:
 *   projectId — UUID проекта
 *   canAccess — управляет видимостью секции целиком (вычисляется снаружи)
 */
import { useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Loader2, Pencil, Plus, Save, X } from 'lucide-react'
import { useForm } from '@tanstack/react-form'
import { upsertLegendSchema, formatDate, type Legend } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import {
  LEGEND_FIELDS,
  LegendChangedError,
  legendFormValues,
  useAddLegendEntry,
  useLegend,
  useUpsertLegend,
} from '@/hooks/use-legend'
import { useLocale } from '@/lib/i18n'
import { InfoRow, Section } from '@/routes/_authenticated/projects/components/Section'
import { BlockFailure } from './BlockFailure'
import { LegendClash } from './LegendClash'
import { resolveLegendAuthor } from './legend-author'

interface ProjectLegendSectionProps {
  projectId: string
  /** When false the section is hidden entirely (viewer lacks access). */
  canAccess: boolean
}

export function ProjectLegendSection({ projectId, canAccess }: ProjectLegendSectionProps) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const query = useLegend(projectId, canAccess)
  const { data: legend } = query
  const upsert = useUpsertLegend(projectId)
  const addEntry = useAddLegendEntry(projectId)
  const [editing, setEditing] = useState(false)
  /** The legend the open form was filled from. */
  const [from, setFrom] = useState<Legend | null>(null)
  const [clash, setClash] = useState<LegendChangedError | null>(null)
  const [entryText, setEntryText] = useState('')
  const [showEntryForm, setShowEntryForm] = useState(false)

  const form = useForm({
    defaultValues: legendFormValues(legend ?? null),
    onSubmit: async ({ value }) => {
      const dto = upsertLegendSchema.parse({
        fullName: value.fullName,
        dateOfBirth: value.dateOfBirth || null,
        address: value.address || null,
        presentedRole: value.presentedRole || null,
        presentedStack: value.presentedStack || null,
        backstory: value.backstory || null,
        hobbies: value.hobbies || null,
        notes: value.notes || null,
      })
      try {
        await upsert.mutateAsync({ values: dto, from })
        setEditing(false)
      } catch (error) {
        // Any other failure is told by the hook; the form stays with the text.
        if (!(error instanceof LegendChangedError)) return
        const now = legendFormValues(error.now)
        const before = legendFormValues(from)
        for (const field of LEGEND_FIELDS)
          if (value[field] === before[field]) form.setFieldValue(field, now[field])
        setFrom(error.now)
        setClash(error)
      }
    },
  })

  if (!canAccess || query.refused) return null

  const retry = { busy: query.isFetching, onRetry: () => void query.refetch() }

  // No answer is not an empty legend: «Створити» here would write over the one that exists.
  // After a failed refresh an old "none yet" is no answer either, except for a form already open.
  const unanswered = query.errorUpdateCount > 0 || query.isPaused
  if ((legend === undefined && unanswered) || (legend === null && query.isError && !editing)) {
    return (
      <Section testId="legend-section" title={t`Легенда`}>
        <div>
          <BlockFailure testId="legend-error" {...retry}>
            {t`Не вдалося завантажити легенду.`}
          </BlockFailure>
        </div>
      </Section>
    )
  }

  if (legend === undefined) {
    return (
      <Section testId="legend-section" title={t`Легенда`}>
        <div className="space-y-2 pb-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </Section>
    )
  }

  const stale = query.isError ? (
    <BlockFailure testId="legend-stale" {...retry}>
      {t`Не вдалося оновити легенду. Показано завантажену раніше.`}
    </BlockFailure>
  ) : null

  const handleEdit = () => {
    form.reset(legendFormValues(legend))
    setFrom(legend)
    setClash(null)
    setEditing(true)
  }

  const handleCancel = () => {
    form.reset()
    setEditing(false)
  }

  const handleAddEntry = async () => {
    if (!entryText.trim()) return
    await addEntry.mutateAsync({ text: entryText.trim() })
    setEntryText('')
    setShowEntryForm(false)
  }

  // ── Read-only view ────────────────────────────────────────────────────────
  if (!editing) {
    return (
      <Section
        testId="legend-section"
        title={t`Легенда`}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={handleEdit}
            disabled={upsert.isPending}
            data-testid="legend-edit-button"
            className="h-11 gap-1.5 text-[13px] lg:pointer-fine:h-8"
          >
            <Pencil className="h-3 w-3" />
            {legend ? t`Редагувати` : t`Створити`}
          </Button>
        }
      >
        <div className="border-t border-border/60 py-2">
          {stale}
          {!legend ? (
            <p className="text-[15px] leading-5 text-muted-foreground">{t`Легенда не заповнена`}</p>
          ) : (
            <div className="space-y-4">
              <dl data-testid="legend-readonly" className="*:first:border-t-0">
                {legend.fullName && (
                  <InfoRow label={t`ПІБ`}>
                    <span data-testid="legend-fullname">{legend.fullName}</span>
                  </InfoRow>
                )}
                {legend.dateOfBirth && (
                  <InfoRow label={t`Дата народження`}>
                    <span data-testid="legend-dob">{formatDate(legend.dateOfBirth, locale)}</span>
                  </InfoRow>
                )}
                {legend.address && (
                  <InfoRow label={t`Адреса`}>
                    <span data-testid="legend-address">{legend.address}</span>
                  </InfoRow>
                )}
                {legend.presentedRole && (
                  <InfoRow label={t`Посада для клієнта`}>
                    <span data-testid="legend-presented-role">{legend.presentedRole}</span>
                  </InfoRow>
                )}
                {legend.presentedStack && (
                  <InfoRow label={t`Стек для клієнта`}>
                    <span data-testid="legend-presented-stack">{legend.presentedStack}</span>
                  </InfoRow>
                )}
                {legend.backstory && (
                  <InfoRow label={t`Бекстори`}>
                    <span className="whitespace-pre-wrap" data-testid="legend-backstory">
                      {legend.backstory}
                    </span>
                  </InfoRow>
                )}
                {legend.hobbies && (
                  <InfoRow label={t`Хобі`}>
                    <span data-testid="legend-hobbies">{legend.hobbies}</span>
                  </InfoRow>
                )}
                {legend.notes && (
                  <InfoRow label={t`Примітки`}>
                    <span className="whitespace-pre-wrap" data-testid="legend-notes">
                      {legend.notes}
                    </span>
                  </InfoRow>
                )}
              </dl>

              {/* Journal entries */}
              {legend.entries.length > 0 && (
                <div className="border-t border-border/60 pt-3" data-testid="legend-entries">
                  <p className="mb-2 text-xs font-semibold uppercase leading-4 tracking-wider text-muted-foreground">
                    {t`Журнал`}
                  </p>
                  <ol className="space-y-2">
                    {legend.entries.map((entry) => (
                      <li key={entry.id} className="text-sm" data-testid="legend-entry">
                        <span className="text-muted-foreground text-xs mr-1.5">
                          {formatDate(entry.createdAt, locale, 'short')}
                          {', '}
                          {resolveLegendAuthor(i18n, entry.authorName)}:
                        </span>
                        <span className="whitespace-pre-wrap">{entry.text}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {/* Add journal entry */}
              {!showEntryForm ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowEntryForm(true)}
                  data-testid="legend-add-entry-button"
                  className="h-11 gap-1.5 text-[13px] lg:pointer-fine:h-8"
                >
                  <Plus className="h-3 w-3" />
                  {t`Додати запис`}
                </Button>
              ) : (
                <div className="space-y-2 pt-2" data-testid="legend-entry-form">
                  <Textarea
                    value={entryText}
                    onChange={(e) => setEntryText(e.target.value)}
                    placeholder={t`Новий запис у журнал легенди`}
                    rows={3}
                    data-testid="legend-entry-input"
                    className="text-sm"
                  />
                  <div className="flex flex-wrap gap-2 max-lg:*:min-h-11">
                    <Button
                      size="sm"
                      onClick={() => void handleAddEntry()}
                      disabled={addEntry.isPending || !entryText.trim()}
                      data-testid="legend-entry-save-button"
                    >
                      {addEntry.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                      ) : (
                        <Save className="h-3.5 w-3.5 mr-1" />
                      )}
                      {t`Зберегти запис`}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setShowEntryForm(false)
                        setEntryText('')
                      }}
                      data-testid="legend-entry-cancel-button"
                    >
                      <X className="h-3.5 w-3.5 mr-1" />
                      {t`Скасувати`}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </Section>
    )
  }

  // ── Edit form ─────────────────────────────────────────────────────────────
  return (
    <Section
      testId="legend-section"
      title={t`Легенда`}
      action={
        <Button
          variant="secondary"
          size="sm"
          onClick={handleCancel}
          data-testid="legend-cancel-button"
          className="h-11 gap-1.5 text-[13px] lg:pointer-fine:h-8"
        >
          <X className="h-3.5 w-3.5" />
          {t`Скасувати`}
        </Button>
      }
    >
      <div className="border-t border-border/60 py-2">
        {stale}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation()
            // Enter in a field gets here past the disabled button.
            if (!upsert.isPending) void form.handleSubmit()
          }}
          className="space-y-4 max-lg:[&_:is(button,input)]:min-h-11"
          data-testid="legend-form"
        >
          {clash ? <LegendClash clash={clash} /> : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <form.Field name="fullName">
              {(field) => (
                <div className="space-y-1">
                  <Label htmlFor="legend-fullName">{t`ПІБ *`}</Label>
                  <Input
                    id="legend-fullName"
                    data-testid="legend-input-fullname"
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder={t`Іваненко Іван Іванович`}
                    autoCapitalize="words"
                    autoComplete="off"
                  />
                  {field.state.meta.errors.length > 0 && (
                    <p className="text-xs text-destructive">{String(field.state.meta.errors[0])}</p>
                  )}
                </div>
              )}
            </form.Field>

            <form.Field name="dateOfBirth">
              {(field) => (
                <div className="space-y-1">
                  <Label htmlFor="legend-dateOfBirth">{t`Дата народження`}</Label>
                  <Input
                    id="legend-dateOfBirth"
                    data-testid="legend-input-dob"
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder="1990-01-15"
                  />
                </div>
              )}
            </form.Field>

            <form.Field name="presentedRole">
              {(field) => (
                <div className="space-y-1">
                  <Label htmlFor="legend-presentedRole">{t`Посада для клієнта`}</Label>
                  <Input
                    id="legend-presentedRole"
                    data-testid="legend-input-presented-role"
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder="Senior Frontend Developer"
                  />
                </div>
              )}
            </form.Field>

            <form.Field name="presentedStack">
              {(field) => (
                <div className="space-y-1">
                  <Label htmlFor="legend-presentedStack">{t`Стек для клієнта`}</Label>
                  <Input
                    id="legend-presentedStack"
                    data-testid="legend-input-presented-stack"
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder="React, TypeScript, Node.js"
                  />
                </div>
              )}
            </form.Field>
          </div>

          <form.Field name="address">
            {(field) => (
              <div className="space-y-1">
                <Label htmlFor="legend-address">{t`Адреса`}</Label>
                <Input
                  id="legend-address"
                  data-testid="legend-input-address"
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder={t`Київ, вул. Хрещатик, 1`}
                />
              </div>
            )}
          </form.Field>

          <form.Field name="backstory">
            {(field) => (
              <div className="space-y-1">
                <Label htmlFor="legend-backstory">{t`Бекстори`}</Label>
                <Textarea
                  id="legend-backstory"
                  data-testid="legend-input-backstory"
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder={t`Коротка історія для клієнтської компанії`}
                  rows={3}
                />
              </div>
            )}
          </form.Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <form.Field name="hobbies">
              {(field) => (
                <div className="space-y-1">
                  <Label htmlFor="legend-hobbies">{t`Хобі`}</Label>
                  <Input
                    id="legend-hobbies"
                    data-testid="legend-input-hobbies"
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder={t`Читання, плавання`}
                  />
                </div>
              )}
            </form.Field>
          </div>

          <form.Field name="notes">
            {(field) => (
              <div className="space-y-1">
                <Label htmlFor="legend-notes">{t`Примітки`}</Label>
                <Textarea
                  id="legend-notes"
                  data-testid="legend-input-notes"
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder={t`Додаткова інформація`}
                  rows={3}
                />
              </div>
            )}
          </form.Field>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCancel}
              data-testid="legend-cancel-button-bottom"
            >
              {t`Скасувати`}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={upsert.isPending}
              data-testid="legend-save-button"
            >
              {upsert.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              ) : (
                <Save className="h-4 w-4 mr-1" />
              )}
              {t`Зберегти`}
            </Button>
          </div>
        </form>
      </div>
    </Section>
  )
}
