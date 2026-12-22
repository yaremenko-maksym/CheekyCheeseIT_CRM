import { useLingui } from '@lingui/react/macro'
import { i18n } from '@lingui/core'
import type { FieldApi } from '@tanstack/react-form'
import type { ItDomain } from '@crm/shared'
import {
  createProjectSchema,
  DROP_PROJECT_SENIOR_SHARE_PERCENT,
  IT_DOMAINS,
  PROJECT_TEXT_MAX,
} from '@crm/shared'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ShareSlider } from '@/components/ui/share-slider'
import { ImageUploadField } from '@/components/ui/image-upload-field'
import { AmountCurrencyInput, type Currency } from '@/components/ui/amount-currency-input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { PAYMENT_TYPE_MESSAGES } from '../constants'
import { nameError, rateError } from '../project-field-errors'
import type { useCreateProjectForm } from '../use-create-project-form'

// TanStack Form field render props require all 23 FieldApi generics — use unknown to avoid any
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
/* eslint-enable @typescript-eslint/no-explicit-any */

type OptionUser = { id: string; displayName: string }
type FormValues = ReturnType<typeof useCreateProjectForm>['createForm']['state']['values']

interface ProjectCreateDialogProps {
  showCreate: boolean
  setShowCreate: (open: boolean) => void
  createForm: ReturnType<typeof useCreateProjectForm>['createForm']
  createMutation: ReturnType<typeof useCreateProjectForm>['createMutation']
  canEditPaymentType: boolean
  /** ADMIN / MANAGER: may set the senior share of a drop-project at create. */
  canEditSeniorShare: boolean
  /** The seniors the viewer may create a project for; `undefined` while they load. */
  seniorUsers: OptionUser[] | undefined
  dropUsers: OptionUser[]
}

export function ProjectCreateDialog({
  showCreate,
  setShowCreate,
  createForm,
  createMutation,
  canEditPaymentType,
  canEditSeniorShare,
  seniorUsers,
  dropUsers,
}: ProjectCreateDialogProps) {
  const { t } = useLingui()
  const dropSeniorPct = DROP_PROJECT_SENIOR_SHARE_PERCENT
  return (
    <Dialog
      open={showCreate}
      onOpenChange={(open) => {
        if (!open) {
          setShowCreate(false)
          createForm.reset()
        }
      }}
    >
      <CrmDialogContent maxWidth="max-w-md">
        <CrmDialogHeader>
          <DialogTitle>{t`Новий проєкт`}</DialogTitle>
          <DialogDescription className="sr-only">{t`Створення проєкту`}</DialogDescription>
        </CrmDialogHeader>
        <CrmDialogBody>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label asChild>
                <span id="create-project-logo-label">{t`Логотип компанії`}</span>
              </Label>
              <createForm.Subscribe selector={(s: { values: FormValues }) => s.values}>
                {(values: FormValues) => (
                  <ImageUploadField
                    labelledBy="create-project-logo-label"
                    value={{
                      documentId: values.logoDocumentId,
                      externalUrl: values.logoExternalUrl,
                    }}
                    onChange={(v) => {
                      createForm.setFieldValue('logoDocumentId', v.documentId)
                      createForm.setFieldValue('logoExternalUrl', v.externalUrl)
                    }}
                    category="LOGO"
                    urlPlaceholder="https://example.com/logo.png"
                    testId="create-project-logo"
                  />
                )}
              </createForm.Subscribe>
            </div>

            <createForm.Field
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
                      htmlFor="create-project-name"
                      className={cn(err && 'text-destructive')}
                    >{t`Назва проєкту`}</Label>
                    <Input
                      id="create-project-name"
                      value={field.state.value}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        field.handleChange(e.target.value)
                      }
                      onBlur={field.handleBlur}
                      aria-invalid={err ? true : undefined}
                      aria-describedby={err ? 'create-project-name-error' : undefined}
                      placeholder="AI Platform v2"
                      className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                    />
                    {err && (
                      <p id="create-project-name-error" className="text-xs text-destructive">
                        {err}
                      </p>
                    )}
                  </div>
                )
              }}
            </createForm.Field>

            <createForm.Field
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
                      htmlFor="create-project-companyName"
                      className={cn(err && 'text-destructive')}
                    >{t`Компанія`}</Label>
                    <Input
                      id="create-project-companyName"
                      value={field.state.value}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        field.handleChange(e.target.value)
                      }
                      onBlur={field.handleBlur}
                      aria-invalid={err ? true : undefined}
                      aria-describedby={err ? 'create-project-companyName-error' : undefined}
                      placeholder="TechCorp AI"
                      className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                    />
                    {err && (
                      <p id="create-project-companyName-error" className="text-xs text-destructive">
                        {err}
                      </p>
                    )}
                  </div>
                )
              }}
            </createForm.Field>

            <createForm.Field name="domain">
              {(field: AnyField) => (
                <div className="space-y-1.5">
                  <Label htmlFor="create-project-domain">{t`Домен`}</Label>
                  <select
                    id="create-project-domain"
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring"
                    value={field.state.value}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                      field.handleChange(e.target.value as ItDomain)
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
            </createForm.Field>

            <createForm.Field
              name="seniorId"
              validators={{
                onBlur: ({ value }: { value: string }) => {
                  const r = createProjectSchema.shape.seniorId.safeParse(value)
                  return r.success ? undefined : t`Виберіть сеньйора`
                },
              }}
            >
              {(field: AnyField) => {
                const err = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
                return (
                  <div className="space-y-1.5">
                    <Label
                      htmlFor="create-project-senior"
                      className={cn(err && 'text-destructive')}
                    >{t`Сеньйор`}</Label>
                    <select
                      id="create-project-senior"
                      className={cn(
                        'w-full rounded-md border bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring',
                        err ? 'border-destructive' : 'border-input',
                      )}
                      value={field.state.value}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                        field.handleChange(e.target.value)
                      }
                      onBlur={field.handleBlur}
                      aria-invalid={err ? true : undefined}
                      aria-describedby={err ? 'create-project-senior-error' : undefined}
                    >
                      <option value="">{t`— виберіть сеньйора —`}</option>
                      {seniorUsers?.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.displayName}
                        </option>
                      ))}
                    </select>
                    {seniorUsers?.length === 0 && (
                      <p className="text-xs text-muted-foreground">{t`Немає сеньйорів`}</p>
                    )}
                    {err && (
                      <p id="create-project-senior-error" className="text-xs text-destructive">
                        {err}
                      </p>
                    )}
                  </div>
                )
              }}
            </createForm.Field>

            {/* Drop role - phase 2. Optional Select shown only when at least
                one DROP user exists. Empty = «не выбран» — regular senior-
                project (legacy regression path). Otherwise — drop-project. */}
            {dropUsers.length > 0 && (
              <createForm.Field name="dropId">
                {(field: AnyField) => (
                  <div className="space-y-1.5">
                    <Label htmlFor="create-project-drop">{t`Дроп (опційно)`}</Label>
                    <select
                      id="create-project-drop"
                      data-testid="create-project-drop-select"
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring"
                      value={field.state.value}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                        field.handleChange(e.target.value)
                      }
                      onBlur={field.handleBlur}
                    >
                      <option value="">{t`— не обрано —`}</option>
                      {dropUsers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.displayName}
                        </option>
                      ))}
                    </select>
                    <p className="text-xs text-muted-foreground">
                      {t`Якщо обрано — надходження за проєктом підуть через дропа. Діє частка з профілю дропа (5%, якщо її не змінювали).`}
                    </p>
                  </div>
                )}
              </createForm.Field>
            )}

            {/* Owner decision 2026-12-06: a drop-project's senior share defaults to 20%.
                Field-scoped RBAC mirrors the backend: only ADMIN / MANAGER may send the
                override; anyone else sees the default read-only and the server applies it. */}
            <createForm.Subscribe selector={(s: { values: { dropId: string } }) => s.values.dropId}>
              {(dropId: string) =>
                dropId.trim() ? (
                  <div className="space-y-1.5" data-testid="create-project-senior-share-section">
                    <Label htmlFor={canEditSeniorShare ? 'create-project-seniorShare' : undefined}>
                      {t`Частка сеньйора (%)`}
                    </Label>
                    {canEditSeniorShare ? (
                      <createForm.Field name="seniorSharePercentOverride">
                        {(field: AnyField) => (
                          <ShareSlider
                            inputId="create-project-seniorShare"
                            value={field.state.value as number}
                            min={0}
                            max={100}
                            onChange={(v) => field.handleChange(v)}
                            onBlur={field.handleBlur}
                            inputTestId="create-project-senior-share"
                          />
                        )}
                      </createForm.Field>
                    ) : (
                      <p
                        className="text-sm font-medium tabular-nums"
                        data-testid="create-project-senior-share-readonly"
                      >
                        {dropSeniorPct}%
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {t`Для проєкту з дропом частка сеньйора за замовчуванням — ${dropSeniorPct}%.`}
                    </p>
                  </div>
                ) : null
              }
            </createForm.Subscribe>

            <createForm.Field
              name="rate"
              validators={{ onSubmit: ({ value }: { value: string }) => rateError(value) }}
            >
              {(field: AnyField) => (
                <createForm.Subscribe selector={(s: { values: FormValues }) => s.values.currency}>
                  {(currency: Currency) => (
                    <AmountCurrencyInput
                      amount={field.state.value}
                      currency={currency}
                      onAmountChange={field.handleChange}
                      onCurrencyChange={(v) => createForm.setFieldValue('currency', v)}
                      label={t`Ставка`}
                      placeholder="5000"
                      wholeNumber
                      error={field.state.meta.errors[0]}
                      errorTestId="create-project-rate-error"
                    />
                  )}
                </createForm.Subscribe>
              )}
            </createForm.Field>

            <createForm.Field
              name="startDate"
              validators={{
                onSubmit: ({ value }: { value: string }) => (value ? undefined : t`Виберіть дату`),
              }}
            >
              {(field: AnyField) => {
                const err = field.state.meta.errors[0]
                return (
                  <div className="space-y-1.5">
                    <Label
                      htmlFor="create-project-startDate"
                      className={cn(err && 'text-destructive')}
                    >{t`Дата початку`}</Label>
                    <Input
                      id="create-project-startDate"
                      type="date"
                      value={field.state.value}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        field.handleChange(e.target.value)
                      }
                      aria-invalid={err ? true : undefined}
                      aria-describedby={err ? 'create-project-startDate-error' : undefined}
                      className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                    />
                    {err && (
                      <p id="create-project-startDate-error" className="text-xs text-destructive">
                        {err}
                      </p>
                    )}
                  </div>
                )
              }}
            </createForm.Field>

            <div className="border-t border-border pt-3 space-y-3">
              {(
                [
                  'techStack',
                  'teamSize',
                  'benefits',
                  'paymentType',
                  'salaryReview',
                  'corpTech',
                ] as const
              ).map((fieldName) => {
                const labels: Record<string, string> = {
                  techStack: t`Стек технологій`,
                  teamSize: t`Склад команди`,
                  benefits: t`Бенефіти`,
                  // Stryker disable next-line StringLiteral: dead entry - the paymentType branch below returns before labels[fieldName] is read
                  paymentType: t`Тип оплати`,
                  salaryReview: t`Перегляд зарплати`,
                  corpTech: t`Корпоративна техніка`,
                }
                // task-drop-share-override-and-receiver (Surface C).
                // paymentType moves from free-text Input to a 3-value
                // Select — same field-scoped RBAC pattern as the edit form.
                if (fieldName === 'paymentType') {
                  return (
                    <createForm.Field key="paymentType" name="paymentType">
                      {(field: AnyField) => (
                        <div className="space-y-1.5">
                          <Label htmlFor="create-project-paymentType">{t`Тип оплати`}</Label>
                          <Select
                            value={field.state.value as string}
                            onValueChange={(v) => field.handleChange(v)}
                            disabled={!canEditPaymentType}
                          >
                            <SelectTrigger
                              id="create-project-paymentType"
                              className="h-9 text-sm"
                              data-testid="project-payment-type-trigger"
                            >
                              <SelectValue placeholder={t`Виберіть тип оплати`} />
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
                          {!canEditPaymentType && (
                            <p className="text-xs text-muted-foreground italic">
                              {t`Змінювати може лише адміністратор.`}
                            </p>
                          )}
                        </div>
                      )}
                    </createForm.Field>
                  )
                }
                return (
                  <createForm.Field key={fieldName} name={fieldName}>
                    {(field: AnyField) => (
                      <div className="space-y-1.5">
                        <Label htmlFor={`create-project-${fieldName}`}>{labels[fieldName]}</Label>
                        <Input
                          id={`create-project-${fieldName}`}
                          maxLength={PROJECT_TEXT_MAX[fieldName]}
                          value={field.state.value as string}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            field.handleChange(e.target.value)
                          }
                          placeholder=""
                        />
                      </div>
                    )}
                  </createForm.Field>
                )
              })}
              <createForm.Field name="notesGeneral">
                {(field: AnyField) => (
                  <div className="space-y-1.5">
                    <Label htmlFor="create-project-notesGeneral">{t`Загальні нотатки`}</Label>
                    <textarea
                      id="create-project-notesGeneral"
                      maxLength={PROJECT_TEXT_MAX.notesGeneral}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring min-h-20 resize-y"
                      value={field.state.value as string}
                      onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                        field.handleChange(e.target.value)
                      }
                      placeholder=""
                    />
                  </div>
                )}
              </createForm.Field>
            </div>
          </div>
        </CrmDialogBody>
        <CrmDialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              setShowCreate(false)
              createForm.reset()
            }}
          >
            {t`Скасувати`}
          </Button>
          <Button
            onClick={() => void createForm.handleSubmit()}
            disabled={createMutation.isPending}
            data-track="project-create"
          >
            {createMutation.isPending ? t`Створення…` : t`Створити`}
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
