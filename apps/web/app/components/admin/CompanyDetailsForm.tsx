import { useEffect, useRef, useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { useBlocker, type ShouldBlockFn } from '@tanstack/react-router'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  COMPANY_DETAIL_KEYS,
  COMPANY_DETAIL_LABELS,
  companyDetailsSchema,
  type CompanyDetailKey,
  type CompanyDetails,
  type CompanyDetailsResponse,
} from '@crm/shared'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { OUTLINE_DESTRUCTIVE } from '@/components/ui/outline-destructive'
import { cn } from '@/lib/utils'
import { BusyButton } from '@/components/ui/busy-button'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingSkeleton } from '@/components/ui/loading-skeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useSaveCompanyDetails } from '@/hooks/use-company-details'
import { useOfflineRefusal } from '@/hooks/use-offline-refusal'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { useReloadGuard } from '@/hooks/use-reload-guard'
import {
  getApiErrorCode,
  getApiErrorMessage,
  getUserFacingErrorMessage,
  hasNoAnswer,
  translateZodIssue,
} from '@/lib/axios-utils'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'

const GROUPS: { title: MessageDescriptor; keys: CompanyDetailKey[] }[] = [
  {
    title: msg`Компанія`,
    keys: [
      'companyName',
      'companyLegalName',
      'companyAddress',
      'companyCountry',
      'companyContactEmail',
    ],
  },
  { title: msg`Реєстрація`, keys: ['companyRegNumber', 'companyVat', 'companyAuthorityBasis'] },
  { title: msg`Банк`, keys: ['companyBank'] },
]

// Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
const CARD_CLASS = 'rounded-xl border border-border bg-card px-4 pt-4 pb-1'
// Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
const ROWS_CLASS = 'mt-2 divide-y divide-border border-t border-border'
// The name stands beside the field, over it on a phone.
// Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
const ROW_CLASS = 'grid gap-x-4 gap-y-1.5 py-3 sm:grid-cols-[112px_minmax(0,1fr)]'
const LABEL_CLASS =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'text-[13px] leading-[18px] font-normal text-muted-foreground sm:pt-3 sm:text-[15px] sm:leading-5 lg:pointer-fine:pt-2'
// The words take the room and stay unseen; a grey bar stands in their first line.
const GHOST_LABEL_CLASS =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'invisible relative animate-pulse motion-reduce:animate-none after:visible after:absolute after:top-0.5 after:left-0 after:h-3.5 after:w-24 after:rounded-md after:bg-muted sm:after:top-[15px] lg:pointer-fine:after:top-[11px]'
const CONTROL_CLASS = 'h-11 lg:pointer-fine:h-9'
const BANK_ROWS = 4

const leavesPage: ShouldBlockFn = ({ current, next }) => current.pathname !== next.pathname

type Issue = Parameters<typeof translateZodIssue>[0]
type Issues = Partial<Record<CompanyDetailKey, Issue>>

function toValues(details: CompanyDetailsResponse): CompanyDetails {
  const { version: _version, updatedAt: _updatedAt, ...values } = details
  return values
}

const isRequired = (key: CompanyDetailKey) => !companyDetailsSchema.shape[key].safeParse('').success

/** Same trimming as the shared schema, but it also works on values the schema refuses. */
function normalize(value: string): string {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
}

interface CompanyDetailsFormProps {
  details: CompanyDetailsResponse
  /** Loads the current values from the server; rejects when that fails. */
  onReload: () => Promise<CompanyDetailsResponse>
}

export function CompanyDetailsForm({ details, onReload }: CompanyDetailsFormProps) {
  const { t, i18n } = useLingui()
  const save = useOneAtATime(useSaveCompanyDetails())
  const refusedOffline = useOfflineRefusal()
  const formRef = useRef<HTMLFormElement>(null)
  const conflictRef = useRef<HTMLDivElement>(null)
  // The snapshot the admin started from. Its version goes with the save, so a background
  // refetch can never hide another admin's change.
  const [base, setBase] = useState(details)
  const [issues, setIssues] = useState<Issues>({})
  const [failedSubmits, setFailedSubmits] = useState(0)
  const [isReloading, setIsReloading] = useState(false)

  const form = useForm({ defaultValues: toValues(base), onSubmit: ({ value }) => submit(value) })
  const values = useStore(form.store, (state) => state.values)
  const isDirty = COMPANY_DETAIL_KEYS.some((key) => normalize(values[key]) !== normalize(base[key]))
  const isSaving = save.isPending
  const hasConflict = getApiErrorCode(save.error) === 'COMPANY_DETAILS_STALE'

  const savedAt =
    base.updatedAt &&
    new Intl.DateTimeFormat(i18n.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(base.updatedAt),
    )

  function load(next: CompanyDetailsResponse) {
    form.reset(toValues(next))
    setBase(next)
    setIssues({})
    save.reset()
  }

  async function submit(value: CompanyDetails) {
    const parsed = companyDetailsSchema.safeParse(value)
    if (!parsed.success) {
      const next: Issues = {}
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as CompanyDetailKey
        next[key] ??= issue
      }
      setIssues(next)
      setFailedSubmits((count) => count + 1)
      return
    }
    setIssues({})
    if (refusedOffline()) return
    try {
      load(await save.mutateAsync({ ...parsed.data, expectedVersion: base.version }))
      toast.success(t`Реквізити компанії збережено`)
    } catch (err) {
      // The conflict is shown inside the form, next to the button that resolves it.
      if (getApiErrorCode(err) === 'COMPANY_DETAILS_STALE') return
      // Safe to send again: if the first one was saved, the version check stops the second.
      if (hasNoAnswer(err))
        toast.warning(
          t`Невідомо, чи реквізити збережено. Збережіть ще раз. Якщо побачите повідомлення про нові значення, завантажте їх і перевірте`,
        )
      else toast.error(getUserFacingErrorMessage(err))
    }
  }

  async function reload() {
    setIsReloading(true)
    try {
      load(await onReload())
      // The pressed button is gone with the alert: without this the focus falls to the page body.
      // Stryker disable next-line OptionalChaining: the mounted form always has inputs; the chaining only satisfies the types.
      formRef.current?.querySelector('input')?.focus()
    } catch (err) {
      toast.error(getUserFacingErrorMessage(err))
    }
    setIsReloading(false)
  }

  useEffect(() => {
    if (!isDirty && !isSaving && details.version > base.version) load(details)
    // `load` is recreated on every render; only the listed values decide.
  }, [details, base.version, isDirty, isSaving])

  // In an effect, so the fields already carry `aria-invalid` when the first one is looked up.
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression,EqualityOperator: before the first failed submit no field is invalid, so there is nothing to focus.
    if (failedSubmits > 0) focusFirstInvalid(formRef.current)
  }, [failedSubmits])

  // Save is at the bottom of a long form, the alert at the top.
  useEffect(() => {
    conflictRef.current?.focus()
  }, [hasConflict])

  const blocker = useBlocker({
    shouldBlockFn: leavesPage,
    disabled: !isDirty,
    withResolver: true,
    // Closing the tab has its own handler below.
    // Stryker disable next-line BooleanLiteral: that handler already asks, so a second identical prompt is not observable.
    enableBeforeUnload: false,
  })
  // A save that finishes under the open question leaves nothing to lose.
  useEffect(() => {
    if (!isDirty) blocker.proceed?.()
  }, [isDirty, blocker])

  // Stryker disable next-line StringLiteral: the reason only names the hold in a debugger.
  useReloadGuard(isDirty, 'dirty-form')
  useEffect(() => {
    if (!isDirty) return undefined
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      // Chrome requires returnValue to be set for the native prompt to show.
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [isDirty])

  function renderField(key: CompanyDetailKey) {
    const issue = issues[key]
    const required = isRequired(key)
    const showHint = !issue && !required && normalize(values[key]) === ''
    const noteId = `company-details-${key}-note`
    const control = {
      id: `company-details-${key}`,
      value: values[key],
      readOnly: isSaving || isReloading,
      'aria-required': required,
      'aria-invalid': issue ? true : undefined,
      'aria-describedby': issue || showHint ? noteId : undefined,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        form.setFieldValue(key, e.target.value)
        setIssues((prev) => ({ ...prev, [key]: undefined }))
      },
    }

    return (
      <div key={key} className={ROW_CLASS}>
        <Label htmlFor={control.id} className={LABEL_CLASS}>
          <LabelText name={key} />
        </Label>
        <div className="grid min-w-0 gap-1.5">
          {key === 'companyBank' ? (
            <Textarea
              data-testid="company-details-companyBank"
              rows={Math.max(BANK_ROWS, values.companyBank.split('\n').length)}
              autoComplete="off"
              spellCheck={false}
              className="field-sizing-content min-h-[116px] text-base md:text-sm"
              {...control}
            />
          ) : key === 'companyContactEmail' ? (
            <Input
              data-testid="company-details-companyContactEmail"
              type="email"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className={CONTROL_CLASS}
              {...control}
            />
          ) : (
            <Input
              data-testid={`company-details-${key}`}
              autoComplete="off"
              spellCheck={false}
              className={CONTROL_CLASS}
              {...control}
            />
          )}
          {issue ? (
            <p id={noteId} className="text-[13px] leading-[18px] text-destructive">
              {translateZodIssue(issue)}
            </p>
          ) : showHint ? (
            <p id={noteId} className="text-[13px] leading-[18px] text-muted-foreground">
              <Trans>Не заповнено. Контракт із цією змінною не можна буде позначити готовим</Trans>
            </p>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <>
      <form
        ref={formRef}
        noValidate
        data-testid="company-details-form"
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          // The library lets a second press in while the first one is being checked.
          if (isDirty && !form.state.isSubmitting) void form.handleSubmit()
        }}
      >
        {hasConflict && (
          <Alert
            ref={conflictRef}
            tabIndex={-1}
            variant="destructive"
            className="scroll-mt-20"
            data-testid="company-details-conflict"
          >
            <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span>{getApiErrorMessage(save.error)}</span>
              <BusyButton
                variant="outline"
                className="h-auto min-h-11 shrink-0 whitespace-normal lg:pointer-fine:h-auto lg:pointer-fine:min-h-9"
                busy={isReloading}
                onClick={() => void reload()}
              >
                <Trans>Завантажити нові значення</Trans>
              </BusyButton>
            </AlertDescription>
          </Alert>
        )}
        {GROUPS.map(({ title, keys }) => (
          <div
            key={keys[0]}
            role="group"
            aria-labelledby={`company-details-group-${keys[0]}`}
            className={CARD_CLASS}
          >
            <h3
              id={`company-details-group-${keys[0]}`}
              className="text-[17px] leading-6 font-semibold"
            >
              {i18n._(title)}
            </h3>
            <div className={ROWS_CLASS}>{keys.map(renderField)}</div>
          </div>
        ))}
        <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-[13px] leading-[18px] text-muted-foreground">
            {savedAt && (
              <p data-testid="company-details-updated-at">
                <Trans>Останнє збереження: {savedAt}</Trans>
              </p>
            )}
            <p role="status" className="min-h-[18px] text-foreground">
              {isSaving ? (
                <Trans>Зберігаємо</Trans>
              ) : isDirty ? (
                <Trans>Є незбережені зміни</Trans>
              ) : null}
            </p>
          </div>
          <Button
            type="submit"
            // Not `disabled`: the focus stays on it during the save and after it.
            aria-disabled={!isDirty || isSaving || undefined}
            aria-busy={isSaving || undefined}
            className="relative h-11 px-10 aria-disabled:cursor-not-allowed aria-disabled:opacity-45 lg:pointer-fine:h-9"
            data-testid="company-details-save"
          >
            {isSaving && (
              <Loader2
                aria-hidden
                className="absolute left-4 h-4 w-4 animate-spin motion-reduce:animate-none"
              />
            )}
            <Trans>Зберегти</Trans>
          </Button>
        </div>
      </form>
      <AlertDialog
        open={blocker.status === 'blocked'}
        // Stryker disable next-line OptionalChaining: the dialog closes only while blocked, when `reset` exists.
        onOpenChange={(open) => !open && blocker.reset?.()}
      >
        <AlertDialogContent
          quietStart
          data-testid="company-details-leave-dialog"
          className="rounded-xl bg-card max-sm:top-auto max-sm:bottom-[var(--modal-bottom)] max-sm:translate-y-0 max-sm:rounded-b-none max-sm:p-4 sm:max-w-[440px]"
        >
          <AlertDialogHeader className="text-left">
            <AlertDialogTitle>
              <Trans>Покинути сторінку «Реквізити компанії»?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>Є незбережені зміни. Якщо перейти, їх буде втрачено</Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:grid sm:grid-cols-2 sm:space-x-0">
            <AlertDialogCancel className="mt-0 h-11 lg:pointer-fine:h-9">
              <Trans>Залишитися</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              // Losing the typed details is the destructive choice, so it does not look like the main action.
              // Outline, not filled: white on --destructive fails AA contrast (foundation.md "Ink vs fill").
              className={cn(OUTLINE_DESTRUCTIVE, 'h-11 lg:pointer-fine:h-9')}
              // Stryker disable next-line OptionalChaining: the button exists only while blocked, when `proceed` exists.
              onClick={() => blocker.proceed?.()}
            >
              <Trans>Покинути</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function LabelText({ name }: { name: CompanyDetailKey }) {
  const { i18n } = useLingui()
  const label = i18n._(COMPANY_DETAIL_LABELS[name])
  if (!isRequired(name)) return label
  const last = label.lastIndexOf(' ') + 1
  return (
    <>
      {label.slice(0, last)}
      {/* The last word goes to the next line together with the star. */}
      <span className="whitespace-nowrap">
        {label.slice(last)}
        <span className="text-destructive" aria-hidden>
          {' *'}
        </span>
      </span>
    </>
  )
}

/** Same cards, names and control heights as the form, so nothing jumps when the values arrive. */
export function CompanyDetailsSkeleton() {
  return (
    <LoadingSkeleton
      data-testid="company-details-skeleton"
      className="flex animate-none flex-col gap-3 bg-transparent"
    >
      {GROUPS.map(({ keys }) => (
        <div key={keys[0]} className={CARD_CLASS}>
          <Skeleton className="h-6 w-28" />
          <div className={ROWS_CLASS}>
            {keys.map((key) => (
              <div key={key} data-testid="company-details-skeleton-row" className={ROW_CLASS}>
                <Label
                  aria-hidden
                  data-testid="company-details-ghost"
                  className={cn(LABEL_CLASS, GHOST_LABEL_CLASS)}
                >
                  <LabelText name={key} />
                </Label>
                <Skeleton className={key === 'companyBank' ? 'h-[116px]' : CONTROL_CLASS} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </LoadingSkeleton>
  )
}
