import { useId, useRef, useState, type ReactNode } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Loader2 } from 'lucide-react'
import { isValidPhoneNumber } from 'react-phone-number-input'
import type { Value as PhoneValue } from 'react-phone-number-input'
import { z } from 'zod'
import type { HrCreateSeniorDto, SeniorSelectableRole, UserProfileDto } from '@crm/shared'
import { hrCreateSeniorSchema, updateProfileSchema } from '@crm/shared'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { isStillSignedInAs } from '@/context/auth'
import { useDoublePress } from '@/hooks/use-double-press'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { cn } from '@/lib/utils'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { api } from '@/lib/axios'
import {
  assertOnline,
  getApiErrorMessage,
  hasNoAnswer,
  isUserSavedViewUnavailable,
  translateZodCode,
  translateZodIssue,
} from '@/lib/axios-utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PhoneInput } from '@/components/ui/phone-input'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { ShareSlider } from '@/components/ui/share-slider'
import { toast } from 'sonner'
import { FormAlert } from '@/components/users/user-dialog/FormAlert'
import { NEW_SENIOR_SHARE_PERCENT } from '@/components/users/user-dialog/form-defaults'
import { RolesSection } from '@/components/users/user-dialog/RolesSection'
import { EmailText } from '@/components/user-profile/RecordSection'
import { LeaveConfirm } from '@/components/users/user-dialog/UserFormConfirms'
import {
  createFailure,
  NotSentError,
  OtherViewerError,
} from '@/components/users/user-dialog/useUserDialogMutations'
import { seniorRolesError } from '@/components/users/user-dialog/validation'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { NEVER_PARKED } from '@/lib/never-parked'
import { feedbackSession, snackbar } from '@/lib/undo-toast'
import { normalizeTelegram } from '@/components/users/constants'

// ── Field wrapper ─────────────────────────────────────────────────────────────

interface FieldControl {
  id: string
  'aria-invalid': true | undefined
  'aria-describedby': string | undefined
}

function Field({
  label,
  error,
  required,
  children,
}: {
  label: string
  error?: string | undefined
  required?: boolean | undefined
  /** Gets what ties the control to its label and its error. */
  children: (control: FieldControl) => ReactNode
}) {
  const id = useId()
  const errorId = `${id}-error`
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className={cn(error && 'text-destructive')}>
        {label}
        {required && <span className="ml-0.5 text-destructive">*</span>}
      </Label>
      {children({
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': error ? errorId : undefined,
      })}
      {error && (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

// ── Share slider ──────────────────────────────────────────────────────────────
// The component lives in `@/components/ui/share-slider` (relocated from
// `components/users/` in PR #39 round 1). `value` is the SENIOR's share
// (matches API field `seniorSharePercent`). Visual order [company %] [senior %].

const telegramFieldSchema = updateProfileSchema.shape.telegram.unwrap().unwrap()
const phoneFieldSchema = z.string().max(30)

// PhoneInput seeds this calling code (UA default) into an untouched field on mount.
const SEEDED_CALLING_CODE = '+380'

/** The phone the user actually entered, or undefined when empty / only the seeded calling code. */
function enteredPhone(value: string): string | undefined {
  return value && value !== SEEDED_CALLING_CODE ? value : undefined
}

// ── HR: Create Senior Dialog ──────────────────────────────────────────────────
// HR uses this to create a new SENIOR user (which auto-creates the team).
// hrIds is pre-filled with the current HR user.

export function HrCreateSeniorDialog({
  open,
  onClose,
  hrUserId,
}: {
  open: boolean
  onClose: () => void
  hrUserId: string
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()

  /** One opened form: an answer that comes after its close has nothing to close or to show in. */
  const opened = useRef({})
  const [session] = useState(feedbackSession)
  const body = useRef<HTMLDivElement>(null)
  const [asksToLeave, setAsksToLeave] = useState(false)
  const sentBefore = useRef(false)
  /** The last send of this form got no answer: it may have created the senior. */
  const unanswered = useRef(false)
  /** The emails of the sends without an answer: a senior with one of them may be there already. */
  const lostEmails = useRef(new Set<string>())
  const presses = useDoublePress()

  const mutation = useOneAtATime(
    useMutation({
      ...NEVER_PARKED,
      mutationFn: async (data: HrCreateSeniorDto) => {
        // After a lost answer the question below fails offline, and the outcome stays unknown.
        if (!unanswered.current) assertOnline()
        // Another account may be signed in since the last send (another tab).
        if (sentBefore.current) {
          const same = await isStillSignedInAs(queryClient, hrUserId).catch(() => {
            throw new NotSentError(unanswered.current)
          })
          if (!same) throw new OtherViewerError()
        }
        sentBefore.current = true
        return api.post<UserProfileDto>('/users', data).catch((error: unknown) => {
          if (hasNoAnswer(error)) lostEmails.current.add(data.email)
          throw error
        })
      },
      onMutate: ({ email }) => ({
        from: opened.current,
        afterUnknown: lostEmails.current.has(email),
      }),
      onSuccess: (_created, _data, { from }) => {
        refresh()
        if (session === feedbackSession())
          snackbar({ message: msg`Сеньйора створено, команду сформовано` })
        if (from === opened.current) close()
      },
      onError: (error, _data, sent) => {
        const isSaved = isUserSavedViewUnavailable(error)
        // Stryker disable next-line OptionalChaining: equivalent, `onMutate` cannot fail, so an error always has its context
        const kind = createFailure(error, sent?.afterUnknown === true)
        // With no answer the server may have saved it: the list knows.
        if (kind === 'unknown' || kind === 'exists') refresh()
        // Stryker disable next-line OptionalChaining: equivalent, `onMutate` cannot fail, so an error always has its context
        const here = sent?.from === opened.current
        if (here) unanswered.current = kind === 'unknown'
        if (error instanceof OtherViewerError) {
          if (here) close()
          return
        }
        if ((isSaved || !here) && session === feedbackSession())
          toast.error(
            kind === 'exists' && !isSaved
              ? t`Схоже, цього користувача вже створено`
              : failure(error),
          )
        if (!here) mutation.reset()
      },
    }),
  )
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['teams'] })
    void queryClient.invalidateQueries({ queryKey: ['users'] })
  }
  const failure = (error: unknown) =>
    getApiErrorMessage(error, t`Не вдалося створити сеньйора. Спробуйте ще раз трохи пізніше.`)

  const form = useForm({
    // UX-M-2: after a failed submit, take the user to the first invalid control.
    onSubmitInvalid: () => {
      requestAnimationFrame(() => focusFirstInvalid(body.current))
    },
    defaultValues: {
      email: '',
      displayName: '',
      telegram: '',
      phone: '' as PhoneValue | '',
      technicalRoles: [] as SeniorSelectableRole[],
      seniorSharePercent: NEW_SENIOR_SHARE_PERCENT as number,
    },
    onSubmit: async ({ value }) => {
      const payload: HrCreateSeniorDto = {
        email: value.email.trim(),
        displayName: value.displayName.trim(),
        role: 'SENIOR',
        telegram: value.telegram.trim() ? normalizeTelegram(value.telegram) : undefined,
        phone: enteredPhone(value.phone as string),
        // Never `[]` here: the field validator stops a submit with no role.
        technicalRoles: value.technicalRoles,
        seniorSharePercent: value.seniorSharePercent,
        hrIds: [hrUserId],
      }
      const result = hrCreateSeniorSchema.safeParse(payload)
      if (!result.success) {
        // fix-round 2 (SR-M-6/COPY-H-3): translate the actual issue when it
        // is a migrated code, same pattern as every other submit-toast in
        // UserDialog.tsx — was a fixed Russian literal regardless of which
        // field actually failed.
        toast.error(translateZodIssue(result.error.issues[0]))
        return
      }
      mutation.mutate(result.data)
    },
  })

  const dirty = useStore(
    form.store,
    ({ values }) =>
      values.email !== '' ||
      values.displayName !== '' ||
      values.telegram !== '' ||
      enteredPhone(values.phone as string) !== undefined ||
      values.technicalRoles.length > 0 ||
      values.seniorSharePercent !== NEW_SENIOR_SHARE_PERCENT,
  )
  const kind = mutation.isError
    ? // Stryker disable next-line OptionalChaining: equivalent, `onMutate` cannot fail, so an error always has its context
      createFailure(mutation.error, mutation.context?.afterUnknown === true)
    : null
  // Stryker disable next-line StringLiteral: equivalent, the email is read only after a send
  const email = mutation.variables?.email ?? ''
  /** Created, only the answer could not be built: a toast says so, and nothing typed is at stake. */
  const saved = isUserSavedViewUnavailable(mutation.error)
  const holds = open && ((dirty && kind !== 'exists') || mutation.isPending)
  const leaving = useLeaveGuard(holds)

  function close() {
    opened.current = {}
    unanswered.current = false
    setAsksToLeave(false)
    form.reset()
    if (mutation.isError) mutation.reset()
    onClose()
  }
  const requestClose = () => (holds ? setAsksToLeave(true) : close())

  return (
    <>
      <ResponsiveSheet
        open={open}
        onOpenChange={(next) => !next && requestClose()}
        side="center"
        title={<Trans>Створити сеньйора</Trans>}
        description={
          <Trans>
            Буде створено обліковий запис сеньйора та сформовано команду з вами в ролі HR.
          </Trans>
        }
        footer={
          // Two equal halves, the primary on the right; on the phone under each other, it on top.
          <div className="flex w-full flex-col-reverse gap-2 sm:flex-row">
            <Button
              variant="secondary"
              className="h-11 sm:flex-1 lg:pointer-fine:h-9"
              onClick={requestClose}
            >
              <Trans>Скасувати</Trans>
            </Button>
            <Button
              className="h-11 aria-disabled:cursor-default sm:flex-1 lg:pointer-fine:h-9"
              aria-disabled={mutation.isPending || undefined}
              aria-busy={mutation.isPending || undefined}
              onClick={() => {
                if (!mutation.isPending && !presses.tooSoon()) void form.handleSubmit()
              }}
            >
              <span className="relative">
                {/* In the button's own padding, so nothing shifts when it appears. */}
                {mutation.isPending ? (
                  <Loader2
                    aria-hidden
                    className="absolute inset-y-0 right-full my-auto mr-1 size-3.5 animate-spin motion-reduce:animate-none"
                  />
                ) : null}
                <Trans>Створити</Trans>
              </span>
            </Button>
          </div>
        }
      >
        <div ref={body}>
          {kind === 'unknown' ? (
            <FormAlert
              // Another try says it again.
              key={mutation.submittedAt}
              tone="unknown"
              testId="create-senior-unknown"
              title={<Trans>Невідомо, чи сеньйора створено</Trans>}
            >
              <Trans>Запит ще може виконуватися. Перевірте список команд і спробуйте ще раз.</Trans>
            </FormAlert>
          ) : kind === 'exists' && !saved ? (
            <FormAlert
              key={mutation.submittedAt}
              tone="notice"
              testId="create-senior-exists"
              title={<Trans>Схоже, цього користувача вже створено</Trans>}
            >
              <Trans>
                Користувач з email <EmailText>{email}</EmailText> уже є в списку. Перевірте його,
                перш ніж створювати ще раз.
              </Trans>
            </FormAlert>
          ) : mutation.isError && !saved ? (
            <FormAlert
              key={mutation.submittedAt}
              testId="create-senior-error"
              title={<Trans>Сеньйора не створено</Trans>}
            >
              {failure(mutation.error)}
            </FormAlert>
          ) : null}
          <fieldset disabled={mutation.isPending} className="grid gap-4 py-2">
            {/* Email */}
            <form.Field
              name="email"
              validators={{
                onBlur: ({ value }) => {
                  const r = hrCreateSeniorSchema.shape.email.safeParse(value.trim())
                  return r.success ? undefined : translateZodIssue(r.error.issues[0])
                },
              }}
            >
              {(field) => {
                const err = field.state.meta.isTouched
                  ? (field.state.meta.errors[0] as string | undefined)
                  : undefined
                return (
                  <Field label="Email" error={err} required>
                    {(control) => (
                      <Input
                        {...control}
                        type="email"
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        placeholder="senior@cheekycheese.dev"
                        value={field.state.value}
                        onChange={(e) => field.handleChange(e.target.value)}
                        onBlur={field.handleBlur}
                        className={cn(
                          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                          'h-11 lg:pointer-fine:h-9',
                          err && 'border-destructive focus-visible:ring-destructive/30',
                        )}
                        autoComplete="off"
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>

            {/* Name */}
            <form.Field
              name="displayName"
              validators={{
                onBlur: ({ value }) => {
                  const r = hrCreateSeniorSchema.shape.displayName.safeParse(value.trim())
                  return r.success ? undefined : translateZodIssue(r.error.issues[0])
                },
              }}
            >
              {(field) => {
                const err = field.state.meta.isTouched
                  ? (field.state.meta.errors[0] as string | undefined)
                  : undefined
                return (
                  <Field label={t`Ім’я та прізвище`} error={err} required>
                    {(control) => (
                      <Input
                        {...control}
                        placeholder={t`Іван Іваненко`}
                        value={field.state.value}
                        onChange={(e) => field.handleChange(e.target.value)}
                        onBlur={field.handleBlur}
                        autoCapitalize="words"
                        autoComplete="off"
                        className={cn(
                          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                          'h-11 lg:pointer-fine:h-9',
                          err && 'border-destructive focus-visible:ring-destructive/30',
                        )}
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>

            {/* Technical roles: a SENIOR needs at least one (shared rule, SENIOR_MIN_ROLES). */}
            <form.Subscribe selector={(s) => s.submissionAttempts}>
              {(attempts) => (
                <form.Field
                  name="technicalRoles"
                  validators={{ onSubmit: ({ value }) => seniorRolesError('SENIOR', value) }}
                >
                  {(field) => (
                    <RolesSection
                      value={field.state.value}
                      onChange={field.handleChange}
                      // Recomputed after the first submit, so it follows every change.
                      error={
                        attempts > 0 ? seniorRolesError('SENIOR', field.state.value) : undefined
                      }
                    />
                  )}
                </form.Field>
              )}
            </form.Subscribe>

            {/* Telegram */}
            <form.Field
              name="telegram"
              validators={{
                onBlur: ({ value }) => {
                  if (!value.trim()) return undefined
                  const r = telegramFieldSchema.safeParse(value.trim())
                  return r.success ? undefined : translateZodIssue(r.error.issues[0])
                },
              }}
            >
              {(field) => {
                const err = field.state.meta.isTouched
                  ? (field.state.meta.errors[0] as string | undefined)
                  : undefined
                return (
                  <Field label="Telegram" error={err}>
                    {(control) => (
                      <Input
                        {...control}
                        placeholder="@username"
                        value={field.state.value}
                        onChange={(e) => field.handleChange(e.target.value)}
                        onBlur={field.handleBlur}
                        autoCapitalize="off"
                        autoCorrect="off"
                        className={cn(
                          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                          'h-11 lg:pointer-fine:h-9',
                          err && 'border-destructive focus-visible:ring-destructive/30',
                        )}
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>

            {/* Phone */}
            <form.Field
              name="phone"
              validators={{
                onBlur: ({ value }) => {
                  // The optional phone holding only the seeded calling code is "no phone",
                  // not an invalid one — otherwise a pristine form could not be submitted.
                  const v = enteredPhone(value as string)
                  if (!v) return undefined
                  const r = phoneFieldSchema.safeParse(v)
                  if (!r.success) return translateZodIssue(r.error.issues[0])
                  if (!isValidPhoneNumber(v)) return translateZodCode('PHONE_INVALID')
                  return undefined
                },
              }}
            >
              {(field) => {
                const err = field.state.meta.isTouched
                  ? (field.state.meta.errors[0] as string | undefined)
                  : undefined
                return (
                  <Field label={t`Телефон`} error={err}>
                    {(control) => (
                      <PhoneInput
                        {...control}
                        value={field.state.value as PhoneValue | undefined}
                        onChange={(v) => field.handleChange((v ?? '') as PhoneValue | '')}
                        onBlur={field.handleBlur}
                        className={cn(
                          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                          '[&_button]:h-11 [&_input]:h-11 lg:pointer-fine:[&_button]:h-9 lg:pointer-fine:[&_input]:h-9',
                          err && '[&_input]:border-destructive',
                        )}
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>

            {/* Financials + team */}
            <div className="rounded-md border border-border/60 bg-muted/20 p-3 space-y-3">
              <p className="text-xs font-medium text-muted-foreground">
                <Trans>Фінанси та команда</Trans>
              </p>

              {/* Share % */}
              <form.Field
                name="seniorSharePercent"
                validators={{
                  onBlur: ({ value }) => {
                    if (value < 1 || value > 100)
                      return translateZodCode('SHARE_PERCENT_RANGE_1_100')
                    return undefined
                  },
                }}
              >
                {(field) => {
                  // ut-31: value is SENIOR's share (a new senior defaults to 40 → 60% company / 40% senior).
                  const val = field.state.value ?? NEW_SENIOR_SHARE_PERCENT
                  const err = field.state.meta.isTouched
                    ? (field.state.meta.errors[0] as string | undefined)
                    : undefined
                  return (
                    <Field label={t`Частка сеньйора, %`} error={err} required>
                      {() => (
                        <ShareSlider
                          value={val}
                          onChange={(v) => field.handleChange(v)}
                          onBlur={field.handleBlur}
                          error={!!err}
                        />
                      )}
                    </Field>
                  )
                }}
              </form.Field>

              {/* HR — auto (current user) */}
              <Field label={t`HR`}>
                {() => (
                  <div className="flex items-center gap-2 rounded-md border border-input-border bg-muted/30 px-3 py-2 text-sm">
                    <Check className="h-3.5 w-3.5 text-green-500 shrink-0" />
                    <span>
                      <Trans>Ви</Trans>
                    </span>
                    <span className="text-xs text-muted-foreground ml-auto">
                      <Trans>авто</Trans>
                    </span>
                  </div>
                )}
              </Field>
            </div>
          </fieldset>
        </div>
      </ResponsiveSheet>
      <LeaveConfirm
        open={asksToLeave || leaving.status === 'blocked'}
        reason={mutation.isPending || kind === 'unknown' ? 'writing' : 'create'}
        // Stryker disable next-line StringLiteral: these two reasons do not name the email
        email=""
        onStay={() => {
          // «Створити» comes under the pointer that has just pressed «Залишитися».
          presses.changed()
          leaving.reset?.()
          setAsksToLeave(false)
        }}
        onLeave={() => {
          leaving.proceed?.()
          close()
        }}
      />
    </>
  )
}
