import { useId, useRef } from 'react'
import { useForm } from '@tanstack/react-form'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { z } from 'zod'
import { Loader2 } from 'lucide-react'
import { useLingui, Trans } from '@lingui/react/macro'
import type { CreateInterviewDto, InterviewDto, InterviewStage } from '@crm/shared'
import { createInterviewSchema } from '@crm/shared'
import { api } from '@/lib/axios'
import { getUserFacingErrorMessage, translateZodIssue } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'
import { refreshBoardSeniorsOnNotExclusive } from '../use-board-seniors'
import { ALL_STAGES, STAGE_LABEL_MESSAGES } from '../constants'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SheetInitialFocus } from './SheetInitialFocus'

type UserDto = {
  id: string
  displayName: string
}

// HIRED needs the project flow and ARCHIVED is not a place to start a card.
const CREATE_STAGES = ALL_STAGES.filter((s) => s !== 'HIRED' && s !== 'ARCHIVED')
const DEFAULT_STAGE: InterviewStage = 'HR_SCREEN'

// primitives-v2 §4 "Form field": 48 px tall, 16 px text.
// Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
const FIELD = 'h-12 px-4 text-base md:text-base'
// The frames draw the pickers like the inputs: same border and fill tokens.
// Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
const SELECT_TRIGGER = 'border-border bg-input'
// Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
const FIELD_ERROR = 'border-destructive focus-visible:ring-destructive/30'

type CreateVars = { body: CreateInterviewDto; stage: InterviewStage }

function FieldError({ id, error }: { id: string; error: unknown }) {
  if (!error) return null
  return (
    <p id={id} role="alert" className="text-xs text-destructive">
      {String(error)}
    </p>
  )
}

export function CreateInterviewDialog({
  open,
  onClose,
  seniors,
  defaultSeniorId,
  isSenior,
}: {
  open: boolean
  onClose: () => void
  seniors: UserDto[]
  defaultSeniorId: string
  isSenior: boolean
}): React.JSX.Element {
  const { t, i18n } = useLingui()
  const queryClient = useQueryClient()
  const companyRef = useRef<HTMLInputElement>(null)
  const id = useId()
  const ids = {
    form: `${id}-form`,
    senior: `${id}-senior`,
    company: `${id}-company`,
    vacancy: `${id}-vacancy`,
    call: `${id}-call`,
    stage: `${id}-stage`,
  }

  const createMutation = useMutation({
    // The API takes no stage and creates in HR_SCREEN; another stage is a move of the created card.
    mutationFn: async ({ body, stage }: CreateVars): Promise<{ moveError: unknown }> => {
      const created = await api.post<InterviewDto>('/interviews', body).then((r) => r.data)
      // Stryker disable next-line ObjectLiteral: an empty object leaves moveError undefined, as falsy as null, and onSuccess reads it only through if (moveError)
      if (stage === DEFAULT_STAGE) return { moveError: null }
      try {
        // The API clamps `position` to the column length: the card lands last, as a create does.
        await api.patch(`/interviews/${created.id}/move`, {
          stage,
          position: Number.MAX_SAFE_INTEGER,
        })
        // Stryker disable next-line ObjectLiteral: an empty object leaves moveError undefined, as falsy as null, and onSuccess reads it only through if (moveError)
        return { moveError: null }
      } catch (moveError) {
        return { moveError }
      }
    },
    onError: (error) => {
      refreshBoardSeniorsOnNotExclusive(queryClient, error)
      toast.error(getUserFacingErrorMessage(error))
    },
    onSuccess: ({ moveError }) => {
      queryClient.invalidateQueries({ queryKey: ['interviews'] })
      if (moveError) {
        // The card exists in HR_SCREEN; closing keeps a re-submit from duplicating it.
        refreshBoardSeniorsOnNotExclusive(queryClient, moveError)
        toast.error(getUserFacingErrorMessage(moveError))
      }
      form.reset()
      onClose()
    },
  })
  const pending = createMutation.isPending

  const urlSchema = z.string().url('zod.LINK_FORMAT').or(z.literal(''))
  const urlValidator = ({ value }: { value: string }) => {
    const r = urlSchema.safeParse(value)
    return r.success ? undefined : translateZodIssue(r.error.issues[0])
  }

  const form = useForm({
    defaultValues: {
      seniorId: defaultSeniorId,
      companyName: '',
      vacancyUrl: '',
      callUrl: '',
      stage: DEFAULT_STAGE as InterviewStage,
    },
    onSubmit: async ({ value }) => {
      createMutation.mutate({
        body: {
          seniorId: value.seniorId,
          companyName: value.companyName.trim(),
          vacancyUrl: value.vacancyUrl || null,
          callUrl: value.callUrl || null,
        },
        stage: value.stage,
      })
    },
  })

  const optional = (
    <span className="text-muted-foreground">
      {' '}
      <Trans>(необов’язково)</Trans>
    </span>
  )

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose()
      }}
      title={<Trans>Нова співбесіда</Trans>}
      dismissible={!pending}
      footer={
        // spec §9: phone = stacked, primary on top; tablet/desktop = two equal halves.
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row">
          <Button
            type="button"
            variant="secondary"
            className="h-12 w-full text-base sm:h-11 sm:flex-1 lg:h-10"
            onClick={onClose}
            disabled={pending}
          >
            <Trans>Скасувати</Trans>
          </Button>
          <Button
            type="submit"
            form={ids.form}
            className="h-12 w-full text-base sm:h-11 sm:flex-1 lg:h-10"
            aria-disabled={pending || undefined}
            aria-busy={pending || undefined}
          >
            {pending && (
              <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
            )}
            <Trans>Створити</Trans>
          </Button>
          <span role="status" className="sr-only">
            {pending ? t`Створюємо` : ''}
          </span>
        </div>
      }
    >
      <SheetInitialFocus targetRef={companyRef} />
      <form
        id={ids.form}
        noValidate
        className="flex flex-col gap-5 pb-2"
        onSubmit={(e) => {
          e.preventDefault()
          // primitives-v2 §2.y: the pending button stays focusable; activation is blocked here.
          if (!pending) void form.handleSubmit()
        }}
      >
        <form.Field
          name="companyName"
          validators={{
            onBlur: ({ value }) => {
              const r = createInterviewSchema.shape.companyName.safeParse(value.trim())
              return r.success ? undefined : translateZodIssue(r.error.issues[0])
            },
          }}
        >
          {(field) => {
            const error = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
            return (
              <div className="space-y-2">
                <Label
                  htmlFor={ids.company}
                  // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: style classes only — no unit test can observe a look; manual-qa checks it
                  className={cn('text-muted-foreground', error && 'text-destructive')}
                >
                  <Trans>Назва компанії</Trans>
                </Label>
                <Input
                  ref={companyRef}
                  id={ids.company}
                  aria-required="true"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${ids.company}-error` : undefined}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                  placeholder={t`Наприклад, Northwind Pay`}
                  // Stryker disable next-line ConditionalExpression,LogicalOperator: style classes only — no unit test can observe a look; manual-qa checks it
                  className={cn(FIELD, error && FIELD_ERROR)}
                />
                <FieldError id={`${ids.company}-error`} error={error} />
              </div>
            )
          }}
        </form.Field>

        <form.Field name="vacancyUrl" validators={{ onBlur: urlValidator }}>
          {(field) => {
            const error = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
            return (
              <div className="space-y-2">
                <Label
                  htmlFor={ids.vacancy}
                  // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: style classes only — no unit test can observe a look; manual-qa checks it
                  className={cn('text-muted-foreground', error && 'text-destructive')}
                >
                  <Trans>Посилання на вакансію</Trans>
                  {optional}
                </Label>
                <Input
                  id={ids.vacancy}
                  type="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${ids.vacancy}-error` : undefined}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                  placeholder="https://"
                  // Stryker disable next-line ConditionalExpression,LogicalOperator: style classes only — no unit test can observe a look; manual-qa checks it
                  className={cn(FIELD, error && FIELD_ERROR)}
                />
                <FieldError id={`${ids.vacancy}-error`} error={error} />
              </div>
            )
          }}
        </form.Field>

        {/* Not drawn in the frames; kept because the API takes it, placed after the vacancy link. */}
        <form.Field name="callUrl" validators={{ onBlur: urlValidator }}>
          {(field) => {
            const error = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
            return (
              <div className="space-y-2">
                <Label
                  htmlFor={ids.call}
                  // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: style classes only — no unit test can observe a look; manual-qa checks it
                  className={cn('text-muted-foreground', error && 'text-destructive')}
                >
                  <Trans>Посилання на дзвінок</Trans>
                  {optional}
                </Label>
                <Input
                  id={ids.call}
                  type="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${ids.call}-error` : undefined}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                  placeholder="https://meet.google.com/..."
                  // Stryker disable next-line ConditionalExpression,LogicalOperator: style classes only — no unit test can observe a look; manual-qa checks it
                  className={cn(FIELD, error && FIELD_ERROR)}
                />
                <FieldError id={`${ids.call}-error`} error={error} />
              </div>
            )
          }}
        </form.Field>

        {!isSenior && seniors.length > 0 && (
          <form.Field
            name="seniorId"
            // the board «Сеньйор: усі» opens the form without a senior: the viewer picks one
            validators={{ onSubmit: ({ value }) => (value ? undefined : t`Оберіть сеньйора`) }}
          >
            {(field) => {
              const error = field.state.meta.errors[0]
              return (
                <div className="space-y-2">
                  <Label
                    htmlFor={ids.senior}
                    // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: style classes only — no unit test can observe a look; manual-qa checks it
                    className={cn('text-muted-foreground', error && 'text-destructive')}
                  >
                    <Trans>Сеньйор</Trans>
                  </Label>
                  <Select value={field.state.value} onValueChange={field.handleChange}>
                    <SelectTrigger
                      id={ids.senior}
                      aria-required="true"
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? `${ids.senior}-error` : undefined}
                      // Stryker disable next-line ConditionalExpression,LogicalOperator: style classes only — no unit test can observe a look; manual-qa checks it
                      className={cn(FIELD, SELECT_TRIGGER, error && FIELD_ERROR)}
                    >
                      <SelectValue placeholder={t`Оберіть сеньйора`} />
                    </SelectTrigger>
                    <SelectContent>
                      {seniors.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.displayName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldError id={`${ids.senior}-error`} error={error} />
                </div>
              )
            }}
          </form.Field>
        )}

        <form.Field name="stage">
          {(field) => (
            <div className="space-y-2">
              <Label htmlFor={ids.stage} className="text-muted-foreground">
                <Trans>Стадія</Trans>
              </Label>
              <Select
                value={field.state.value}
                onValueChange={(v) => field.handleChange(v as InterviewStage)}
              >
                <SelectTrigger id={ids.stage} className={cn(FIELD, SELECT_TRIGGER)}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CREATE_STAGES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {i18n._(STAGE_LABEL_MESSAGES[s])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </form.Field>
      </form>
    </ResponsiveSheet>
  )
}
