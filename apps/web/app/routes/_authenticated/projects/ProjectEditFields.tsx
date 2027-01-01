import { useState } from 'react'
import type { FieldApi, ReactFormExtendedApi } from '@tanstack/react-form'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ProjectDetailDto } from '@crm/shared'
import { IT_DOMAINS, PROJECT_TEXT_MAX } from '@crm/shared'
import { AmountCurrencyInput, type Currency } from '@/components/ui/amount-currency-input'
import type { SeniorShareInForce } from '@/components/projects/senior-share-in-force'
import { cn } from '@/lib/utils'
import { useRoleLabel } from '@/components/ui/role-select'
import { PendingShareEditNotice } from '@/components/pending-share/cancel-pending-share'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ImageUploadField } from '@/components/ui/image-upload-field'
import { ShareSlider } from '@/components/ui/share-slider'
import { EDIT_FIELD_LABEL_MESSAGES, PAYMENT_TYPE_MESSAGES } from './constants'
import { nameError, rateError } from './project-field-errors'
import type { ProjectFormValues } from './project-edit-values'

// TanStack Form field/form render props require many generics — suppress with eslint
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyField = FieldApi<
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any
>
type AnyForm = ReactFormExtendedApi<any, any, any, any, any, any, any, any, any, any, any, any>
/* eslint-enable @typescript-eslint/no-explicit-any */

// Exported (in addition to the default route `Route`) so
// task-drop-share-override-and-receiver unit tests can mount this subcomponent
// directly (Surface A/C interaction tests) without rendering the entire
// 2000-line route page. Purely additive — no behavior change.
export function ProjectEditFields({
  form,
  mode,
  canEditOverride,
  defaultSharePercent,
  shareInForce,
  defaultDropSharePercent,
  dropId,
  viewerRole,
  projectId,
  logoError,
  onLogoChange,
  pendingShare,
}: {
  form: AnyForm
  mode: 'info' | 'members'
  canEditOverride: boolean
  defaultSharePercent: number
  /** The senior share the project has now. The slider starts at the one of the team. */
  shareInForce: SeniorShareInForce
  // task-drop-share-override-and-receiver (Surface A). Analog of
  // defaultSharePercent for the DROP share slider — the drop's global default
  // (`project.dropSharePercentDefault ?? 5`), shown as the "reset" hint.
  defaultDropSharePercent: number
  // Surface A visibility gate — the drop-share section only renders for
  // drop-projects (`project.dropId != null`).
  dropId: string | null
  // ut-fix-round2: HR теряет видимость секции с долей синьора целиком (не disabled).
  viewerRole: string | undefined
  projectId?: string | undefined
  /** Why the server did not take the chosen logo. */
  logoError?: string | undefined
  onLogoChange?: () => void
  /**
   * task-648-fix-round-2 (UX-H-3(r2)). The live proposal, so the edit form
   * can say it exists instead of letting the operator overwrite it blind.
   * `undefined`/`null` = nothing pending. Passed in rather than re-fetched:
   * the parent already has it on the same page.
   */
  pendingShare?: ProjectDetailDto['pendingSeniorShare'] | undefined
}) {
  const { t, i18n } = useLingui()
  // FIX-H-2 (spec SPEC-M-1 / copy COPY-H-1): a raw role enum in visible text
  // is a finding (urok #702 п.13) — ADMIN is not on the
  // exemption list. Resolved once here, reused by the three "who can edit
  // this" hints below (paymentType / senior share / drop share).
  const adminLabel = useRoleLabel('ADMIN')
  const startPercent = shareInForce.source === 'TEAM' ? shareInForce.percent : defaultSharePercent
  // The form holds `null` for a slider nobody touched and for one put on the default. Beside a team
  // share these are two numbers, so this says which of them to show.
  const [touched, setTouched] = useState(false)
  if (mode === 'info') {
    return (
      <div className="space-y-3">
        <form.Field
          name="companyName"
          validators={{
            onBlur: ({ value }: { value: string }) => nameError(value),
          }}
        >
          {(field: AnyField) => {
            const err = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
            return (
              <div className="space-y-1.5">
                <Label
                  htmlFor="edit-project-companyName"
                  className={cn(err && 'text-destructive')}
                >{t`Компанія`}</Label>
                <Input
                  id="edit-project-companyName"
                  value={field.state.value}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    field.handleChange(e.target.value)
                  }
                  onBlur={field.handleBlur}
                  aria-invalid={err ? true : undefined}
                  aria-describedby={err ? 'edit-project-companyName-error' : undefined}
                  placeholder="TechCorp AI"
                  className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                />
                {err && (
                  <p id="edit-project-companyName-error" className="text-xs text-destructive">
                    {err}
                  </p>
                )}
              </div>
            )
          }}
        </form.Field>

        <form.Field
          name="name"
          validators={{
            onBlur: ({ value }: { value: string }) => nameError(value),
          }}
        >
          {(field: AnyField) => {
            const err = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
            return (
              <div className="space-y-1.5">
                <Label
                  htmlFor="edit-project-name"
                  className={cn(err && 'text-destructive')}
                >{t`Назва проєкту`}</Label>
                <Input
                  id="edit-project-name"
                  value={field.state.value}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    field.handleChange(e.target.value)
                  }
                  onBlur={field.handleBlur}
                  aria-invalid={err ? true : undefined}
                  aria-describedby={err ? 'edit-project-name-error' : undefined}
                  placeholder="AI Platform v2"
                  className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                />
                {err && (
                  <p id="edit-project-name-error" className="text-xs text-destructive">
                    {err}
                  </p>
                )}
              </div>
            )
          }}
        </form.Field>

        <form.Field
          name="rate"
          validators={{
            onSubmit: ({ value }: { value: string }) => {
              const saved = form.options.defaultValues as ProjectFormValues
              // A project hired before the hire asked for a rate has the rate 0. Its other fields stay editable.
              const unchanged =
                value === saved.rate && form.state.values.currency === saved.currency
              return unchanged ? undefined : rateError(value)
            },
          }}
        >
          {(field: AnyField) => (
            <form.Subscribe selector={(s: { values: ProjectFormValues }) => s.values.currency}>
              {(currency: Currency) => (
                <AmountCurrencyInput
                  amount={field.state.value}
                  currency={currency}
                  onAmountChange={field.handleChange}
                  onCurrencyChange={(v) => form.setFieldValue('currency', v)}
                  label={t`Ставка`}
                  placeholder="5000"
                  wholeNumber
                  error={field.state.meta.errors[0]}
                  errorTestId="edit-project-rate-error"
                />
              )}
            </form.Subscribe>
          )}
        </form.Field>

        {/* ADMIN sets it; everyone else who can open the form (HR) reads it. */}
        <form.Field name="paymentType">
          {(field: AnyField) => (
            <div className="space-y-1.5">
              <Label htmlFor="edit-project-paymentType">
                {i18n._(EDIT_FIELD_LABEL_MESSAGES.paymentType)}
              </Label>
              <Select
                value={field.state.value as string}
                onValueChange={(v) => field.handleChange(v)}
                disabled={!canEditOverride}
              >
                <SelectTrigger
                  id="edit-project-paymentType"
                  className="h-9 text-sm"
                  data-testid="project-payment-type-trigger"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="FOP" className="text-sm">
                    {i18n._(PAYMENT_TYPE_MESSAGES.FOP)}
                  </SelectItem>
                  <SelectItem value="GIG_CONTRACT" className="text-sm">
                    {i18n._(PAYMENT_TYPE_MESSAGES.GIG_CONTRACT)}
                  </SelectItem>
                  <SelectItem value="USDT" className="text-sm">
                    {i18n._(PAYMENT_TYPE_MESSAGES.USDT)}
                  </SelectItem>
                </SelectContent>
              </Select>
              {!canEditOverride && (
                <p className="text-xs text-muted-foreground italic">
                  <Trans>Змінювати може лише {adminLabel}.</Trans>
                </p>
              )}
            </div>
          )}
        </form.Field>

        <form.Field name="domain">
          {(field: AnyField) => (
            <div className="space-y-1.5">
              <Label htmlFor="edit-project-domain">{t`Домен`}</Label>
              <select
                id="edit-project-domain"
                className="w-full rounded-md border border-input-border bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring"
                value={field.state.value}
                onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                  field.handleChange(e.target.value)
                }
              >
                {IT_DOMAINS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}
        </form.Field>

        <div className="space-y-1.5">
          <Label asChild>
            <span id="edit-project-logo-label">{t`Логотип компанії`}</span>
          </Label>
          <form.Subscribe selector={(s: { values: ProjectFormValues }) => s.values}>
            {(values: ProjectFormValues) => (
              <ImageUploadField
                labelledBy="edit-project-logo-label"
                value={{
                  documentId: values.logoDocumentId,
                  externalUrl: values.logoExternalUrl,
                }}
                onChange={(v) => {
                  onLogoChange?.()
                  form.setFieldValue('logoDocumentId', v.documentId)
                  form.setFieldValue('logoExternalUrl', v.externalUrl)
                }}
                category="LOGO"
                projectId={projectId}
                urlPlaceholder="https://example.com/logo.png"
                testId="edit-project-logo"
                error={logoError}
              />
            )}
          </form.Subscribe>
        </div>

        <div className="border-t border-border pt-3 space-y-3">
          {(['techStack', 'teamSize', 'benefits', 'salaryReview', 'corpTech'] as const).map(
            (fieldName) => {
              return (
                <form.Field key={fieldName} name={fieldName}>
                  {(field: AnyField) => (
                    <div className="space-y-1.5">
                      <Label htmlFor={`edit-project-${fieldName}`}>
                        {i18n._(EDIT_FIELD_LABEL_MESSAGES[fieldName])}
                      </Label>
                      <Input
                        id={`edit-project-${fieldName}`}
                        maxLength={PROJECT_TEXT_MAX[fieldName]}
                        value={field.state.value as string}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          field.handleChange(e.target.value)
                        }
                        placeholder=""
                      />
                    </div>
                  )}
                </form.Field>
              )
            },
          )}
          <form.Field name="notesGeneral">
            {(field: AnyField) => (
              <div className="space-y-1.5">
                <Label htmlFor="edit-project-notesGeneral">{t`Загальні нотатки`}</Label>
                <textarea
                  id="edit-project-notesGeneral"
                  maxLength={PROJECT_TEXT_MAX.notesGeneral}
                  className="w-full rounded-md border border-input-border bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring min-h-20 resize-y"
                  value={field.state.value as string}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                    field.handleChange(e.target.value)
                  }
                  placeholder=""
                />
              </div>
            )}
          </form.Field>
        </div>

        {/* Per-project SENIOR share — round-3 UI (PR #39 round 2):
            ShareSlider всегда виден; implicit reset (когда value === default —
            backend пишет null). Toggle/Сбросить упразднены.
            RBAC: HR и JUNIOR не видят секцию вообще (фильтрация через viewerRole);
            у не-ADMIN слайдер disabled. */}
        {viewerRole !== 'HR' && viewerRole !== 'JUNIOR' && (
          <form.Field
            name="seniorSharePercentOverride"
            validators={{
              onBlur: ({ value }: { value: number | null }) => {
                // Stryker disable next-line ConditionalExpression,StringLiteral: the `null` and `''` guards are redundant with the range check below — `Number(null)` and `Number('')` are both 0, which passes it — so disabling either is unobservable. The `undefined` guard (`Number(undefined)` is NaN) IS observable and is pinned by the "undefined override" test.
                if (value === null || value === undefined || (value as unknown as string) === '')
                  return undefined
                const num = Number(value)
                if (!Number.isInteger(num) || num < 0 || num > 100) {
                  return t`Введіть ціле число від 0 до 100`
                }
                return undefined
              },
            }}
          >
            {(field: AnyField) => {
              const err = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
              const raw = field.state.value as number | null
              const hasOverride = raw !== null && raw !== undefined
              const withoutOwn = touched ? defaultSharePercent : startPercent
              const sliderValue = hasOverride ? (raw as number) : withoutOwn
              return (
                <div className="space-y-2" data-testid="project-edit-senior-share-section">
                  <Label
                    htmlFor="edit-project-seniorShare"
                    className={cn(err && 'text-destructive')}
                  >{t`Частка сеньйора (%)`}</Label>
                  <ShareSlider
                    inputId="edit-project-seniorShare"
                    value={sliderValue}
                    min={0}
                    max={100}
                    disabled={!canEditOverride}
                    // The usual percent is «no share of its own»: the API stores it so.
                    onChange={(v) => {
                      setTouched(true)
                      field.handleChange(v === defaultSharePercent ? null : v)
                    }}
                    onBlur={field.handleBlur}
                    error={!!err}
                    inputTestId="project-edit-senior-share-override"
                  />
                  {/* task-648-fix-round-2 (COPY-H-6): the form where the
                      change STARTS never said the change does not take
                      effect on save. It does now — one sentence, next to the
                      control it describes.

                      The round-1 wording promising that the same value also
                      CANCELS an open proposal is gone with the branch it
                      described (SR-H-2): withdrawing is the explicit button
                      below, and no text may promise a gesture that no longer
                      does anything. */}
                  {/* task-648-fix-round-3 (COPY-M-16): one tense and one
                      vocabulary. The old sentence promised in the PRESENT
                      that the same value «сбрасывает переопределение», then
                      said in the FUTURE that nothing happens until the senior
                      confirms — two contradictory claims about the same save,
                      the first of which is not true any more (nothing on this
                      form takes effect on save). And «переопределение» is not
                      a word the product uses: CONTEXT.md's «Доля синьора»
                      entry calls the personal level «(по умолчанию)», and
                      this screen's own approval banner already says
                      «индивидуальная доля». */}
                  {/* task-648-fix-round-4 (COPY-L-16): the caveat leads now.
                      Sentence two promised an action, and the "not until the
                      senior agrees" qualifier arrived only in sentence three
                      — so the reader had to hold two claims at once to answer
                      one question. Reordered rather than reworded: both
                      clauses stay in the FUTURE, which is what COPY-M-16
                      fixed one round ago and what «снимает» in the review's
                      suggested phrasing would have undone. */}
                  {shareInForce.source === 'TEAM' ? (
                    <p className="text-xs text-muted-foreground">
                      <Trans>Зараз діє частка команди, {startPercent}%.</Trans>
                    </p>
                  ) : null}
                  {shareInForce.percent === null ? (
                    <p className="text-xs text-muted-foreground">
                      <Trans>
                        Частка, що діє зараз, невідома. Повзунок починається зі значення за
                        замовчуванням.
                      </Trans>
                    </p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    <Trans>
                      Будь-яка зміна почне діяти після підтвердження сеньйора. За замовчуванням{' '}
                      {defaultSharePercent}%: те саме значення знімає індивідуальну частку за
                      проєктом, і тоді діє частка команди, якщо її задано.
                    </Trans>
                  </p>
                  {/* task-648-fix-round-2 (UX-H-3(r2)): an ADMIN who opens
                      this form to "fix" the percent saw a slider holding the
                      ACTIVE value and nothing about the proposal already
                      awaiting an answer — so the natural gesture silently
                      superseded it. */}
                  {canEditOverride && pendingShare && projectId && (
                    <PendingShareEditNotice
                      scope="project"
                      id={projectId}
                      pendingPercent={
                        pendingShare.percent === null
                          ? pendingShare.effectivePercentAfterApproval
                          : pendingShare.percent
                      }
                      approverName={pendingShare.approverName}
                    />
                  )}
                  {!canEditOverride && (
                    <p className="text-xs text-muted-foreground italic">
                      <Trans>Змінювати може лише {adminLabel}.</Trans>
                    </p>
                  )}
                  {err && <p className="text-xs text-destructive">{err}</p>}
                </div>
              )
            }}
          </form.Field>
        )}

        {/* Per-project DROP share — task-drop-share-override-and-receiver
            (Surface A). Full analog of seniorSharePercentOverride above:
            differs only in field name / label / role / visibility gate
            (drop-projects only, `project.dropId != null`). Same RBAC —
            HR/JUNIOR never see the section; non-ADMIN see it
            disabled. */}
        {viewerRole !== 'HR' && viewerRole !== 'JUNIOR' && dropId != null && (
          <form.Field
            name="dropSharePercentOverride"
            validators={{
              onBlur: ({ value }: { value: number | null }) => {
                // Stryker disable next-line ConditionalExpression,StringLiteral: the `null` and `''` guards are redundant with the range check below — `Number(null)` and `Number('')` are both 0, which passes it — so disabling either is unobservable. The `undefined` guard (`Number(undefined)` is NaN) IS observable and is pinned by the "undefined override" test.
                if (value === null || value === undefined || (value as unknown as string) === '')
                  return undefined
                const num = Number(value)
                if (!Number.isInteger(num) || num < 0 || num > 100) {
                  return t`Введіть ціле число від 0 до 100`
                }
                return undefined
              },
            }}
          >
            {(field: AnyField) => {
              const err = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
              const raw = field.state.value as number | null
              const hasOverride = raw !== null && raw !== undefined
              // Initial / current slider value — effective % (override OR default).
              const sliderValue = hasOverride ? (raw as number) : defaultDropSharePercent
              return (
                <div className="space-y-2" data-testid="project-edit-drop-share-section">
                  <Label
                    htmlFor="edit-project-dropShare"
                    className={cn(err && 'text-destructive')}
                  >{t`Частка дропа (%)`}</Label>
                  <ShareSlider
                    inputId="edit-project-dropShare"
                    value={sliderValue}
                    min={0}
                    max={100}
                    disabled={!canEditOverride}
                    onChange={(v) => field.handleChange(v === defaultDropSharePercent ? null : v)}
                    onBlur={field.handleBlur}
                    error={!!err}
                    inputTestId="project-edit-drop-share-override"
                    role="DROP"
                  />
                  {/* task-648-fix-round-3 (COPY-M-16, follow-through): the
                      senior twin ~60 lines above stopped saying
                      «переопределение» in this round. Leaving this one alone
                      would put two words for one operation in ONE dialog —
                      the defect COPY-M-16 is about, merely moved. */}
                  <p className="text-xs text-muted-foreground">
                    <Trans>
                      За замовчуванням {defaultDropSharePercent}%. Те саме значення знімає
                      індивідуальну частку дропа за проєктом.
                    </Trans>
                  </p>
                  {!canEditOverride && (
                    <p className="text-xs text-muted-foreground italic">
                      <Trans>Змінювати може лише {adminLabel}.</Trans>
                    </p>
                  )}
                  {err && <p className="text-xs text-destructive">{err}</p>}
                </div>
              )
            }}
          </form.Field>
        )}
      </div>
    )
  }
  return null
}
