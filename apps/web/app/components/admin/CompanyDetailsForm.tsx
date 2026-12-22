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
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useSaveCompanyDetails } from '@/hooks/use-company-details'
import { useReloadGuard } from '@/hooks/use-reload-guard'
import {
  getApiErrorCode,
  getApiErrorMessage,
  getUserFacingErrorMessage,
  translateZodIssue,
} from '@/lib/axios-utils'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { cn } from '@/lib/utils'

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

const WIDE_KEYS: readonly CompanyDetailKey[] = [
  'companyAddress',
  'companyAuthorityBasis',
  'companyBank',
]

// Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
const GRID_CLASS = 'grid gap-4 md:grid-cols-2'
// Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
const CONTROL_CLASS = 'h-11 lg:h-9'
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
  const save = useSaveCompanyDetails()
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
    try {
      load(await save.mutateAsync({ ...parsed.data, expectedVersion: base.version }))
      toast.success(t`Реквізити компанії збережено`)
    } catch (err) {
      // The conflict is shown inside the form, next to the button that resolves it.
      if (getApiErrorCode(err) !== 'COMPANY_DETAILS_STALE') {
        toast.error(getUserFacingErrorMessage(err))
      }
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
      <div
        key={key}
        className={cn('min-w-0 space-y-1.5', WIDE_KEYS.includes(key) && 'md:col-span-2')}
      >
        <Label htmlFor={control.id}>
          {i18n._(COMPANY_DETAIL_LABELS[key])}
          {required && (
            <span className="text-destructive" aria-hidden>
              {' *'}
            </span>
          )}
        </Label>
        {key === 'companyBank' ? (
          <Textarea
            data-testid="company-details-companyBank"
            rows={Math.max(BANK_ROWS, values.companyBank.split('\n').length)}
            autoComplete="off"
            spellCheck={false}
            className="field-sizing-content min-h-[100px] text-base md:text-sm"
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
          <p id={noteId} className="text-xs text-destructive">
            {translateZodIssue(issue)}
          </p>
        ) : showHint ? (
          <p id={noteId} className="text-xs text-muted-foreground">
            <Trans>Не заповнено — контракт із цією змінною не можна буде позначити готовим</Trans>
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <Card>
      <form
        ref={formRef}
        noValidate
        data-testid="company-details-form"
        onSubmit={(e) => {
          e.preventDefault()
          void form.handleSubmit()
        }}
      >
        <CardContent className="space-y-6 pt-6">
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
                <Button
                  type="button"
                  variant="outline"
                  // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
                  className="h-auto min-h-11 shrink-0 whitespace-normal lg:min-h-9"
                  disabled={isReloading}
                  onClick={() => void reload()}
                >
                  <Trans>Завантажити нові значення</Trans>
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {GROUPS.map(({ title, keys }) => (
            <fieldset key={keys[0]} className="min-w-0">
              <legend className="mb-3 text-sm font-semibold">{i18n._(title)}</legend>
              <div className={GRID_CLASS}>{keys.map(renderField)}</div>
            </fieldset>
          ))}
        </CardContent>
        <CardFooter className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs text-muted-foreground">
            {savedAt && (
              <p data-testid="company-details-updated-at">
                <Trans>Останнє збереження: {savedAt}</Trans>
              </p>
            )}
            <p role="status" className="text-foreground">
              {isDirty && <Trans>Є незбережені зміни</Trans>}
            </p>
          </div>
          <Button
            type="submit"
            // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            className={cn(CONTROL_CLASS, 'w-full sm:w-auto')}
            disabled={!isDirty || isSaving}
            data-testid="company-details-save"
          >
            {isSaving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            <Trans>Зберегти</Trans>
          </Button>
        </CardFooter>
      </form>
      <AlertDialog
        open={blocker.status === 'blocked'}
        // Stryker disable next-line OptionalChaining: the dialog closes only while blocked, when `reset` exists.
        onOpenChange={(open) => !open && blocker.reset?.()}
      >
        <AlertDialogContent data-testid="company-details-leave-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Покинути сторінку «Реквізити компанії»?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>Є незбережені зміни — якщо перейти, їх буде втрачено</Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11 lg:min-h-9">
              <Trans>Залишитися</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              // Losing the typed details is the destructive choice, so it does not look like the main action.
              // Outline, not filled: white on --destructive fails AA contrast (foundation.md "Ink vs fill").
              className="min-h-11 border border-destructive/60 bg-transparent text-destructive hover:bg-destructive/10 lg:min-h-9"
              // Stryker disable next-line OptionalChaining: the button exists only while blocked, when `proceed` exists.
              onClick={() => blocker.proceed?.()}
            >
              <Trans>Покинути</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

/** Same groups and control heights as the form, so nothing jumps when the values arrive. */
export function CompanyDetailsSkeleton() {
  return (
    <Card data-testid="company-details-skeleton">
      <CardContent className="space-y-6 pt-6">
        {GROUPS.map(({ keys }) => (
          <div key={keys[0]}>
            <Skeleton className="mb-3 h-5 w-28" />
            <div className={GRID_CLASS}>
              {keys.map((key) => (
                <div
                  key={key}
                  className={cn('space-y-1.5', WIDE_KEYS.includes(key) && 'md:col-span-2')}
                >
                  <Skeleton className="h-[18px] w-32" />
                  <Skeleton
                    className={cn(
                      // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
                      'w-full',
                      key === 'companyBank' ? 'h-[114px] md:h-[100px]' : CONTROL_CLASS,
                    )}
                  />
                </div>
              ))}
            </div>
          </div>
        ))}
      </CardContent>
      <CardFooter className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Skeleton className="h-4 w-48" />
        <Skeleton
          className={cn(
            CONTROL_CLASS,
            // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            'w-full sm:w-28',
          )}
        />
      </CardFooter>
    </Card>
  )
}
