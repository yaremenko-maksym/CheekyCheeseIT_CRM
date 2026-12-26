import { useEffect, useMemo, useRef, useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { interviewSchema, type InterviewDto } from '@crm/shared'
import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { cn } from '@/lib/utils'
import { useDeviceClass } from '@/hooks/use-device-class'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { useLinkInterviewRecording } from '@/lib/meeting-recorder-api'
import { STAGE_LABEL_MESSAGES } from '../constants'
import { SheetInitialFocus } from './SheetInitialFocus'
import { useBoardSeniors } from '../use-board-seniors'
import { getUserFacingErrorMessage } from '@/lib/axios-utils'

type LinkRecordingDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  recordingId: string
  recordingTitle: string
  previousInterviewId?: string | null
  onLinked?: (interviewId: string) => void
}

export function LinkRecordingDialog({
  open,
  onOpenChange,
  recordingId,
  recordingTitle,
  previousInterviewId = null,
  onLinked,
}: LinkRecordingDialogProps) {
  const { t, i18n } = useLingui()
  const [mutationError, setMutationError] = useState<string | null>(null)
  const { data: seniors = [], isLoading: seniorsLoading } = useBoardSeniors(open)
  const linkMutation = useLinkInterviewRecording()
  // Interviews §6: a bottom sheet on a phone, a right panel from tablet up.
  const side = useDeviceClass() === 'mobile' ? 'bottom' : 'right'
  // A link takes the opener's row away, so a parent with `onLinked` moves the focus itself.
  const parentMovesFocus = useRef(false)
  const contentRef = useRef<HTMLDivElement>(null)

  const form = useForm({
    defaultValues: {
      seniorId: '',
      // Stryker disable next-line StringLiteral: the search field appears with a senior, and choosing one clears the search.
      search: '',
      interviewId: '',
    },
    onSubmit: ({ value: { interviewId } }) => {
      setMutationError(null)
      linkMutation.mutate(
        { recordingId, interviewId, previousInterviewId },
        {
          onSuccess: () => {
            toast.success(t`Запис прив’язано`)
            parentMovesFocus.current = Boolean(onLinked)
            onLinked?.(interviewId)
            onOpenChange(false)
          },
          onError: (error) => {
            // COPY-M-1: `getApiErrorMessage` falls back to its own argument only when the error
            // has NO `message` key, so a ZodError rendered its raw message and `new Error('')`
            // rendered nothing at all (a silent failure). `getUserFacingErrorMessage` always
            // returns user-facing text, and axios rejections have already been through it.
            setMutationError(getUserFacingErrorMessage(error))
          },
        },
      )
    },
  })
  const {
    seniorId,
    search,
    interviewId: selectedInterviewId,
  } = useStore(form.store, (state) => state.values)

  const interviewsQuery = useQuery({
    queryKey: ['interviews', seniorId],
    queryFn: async () => {
      const response = await api.get(`/interviews?seniorId=${encodeURIComponent(seniorId)}`)
      return interviewSchema.array().parse(response.data)
    },
    enabled: open && !!seniorId,
  })

  useEffect(() => {
    if (!open) {
      form.reset()
      setMutationError(null)
    }
  }, [open, form])

  const filteredInterviews = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    if (!query) return interviewsQuery.data ?? []

    return (interviewsQuery.data ?? []).filter((interview) => {
      const stage = i18n._(STAGE_LABEL_MESSAGES[interview.stage])
      return `${interview.companyName} ${stage}`.toLocaleLowerCase().includes(query)
    })
  }, [interviewsQuery.data, search, i18n])

  const selectedInterview: InterviewDto | undefined = interviewsQuery.data?.find(
    (interview) => interview.id === selectedInterviewId,
  )

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={side}
        data-side={side}
        onCloseAutoFocus={(event) => {
          if (parentMovesFocus.current) event.preventDefault()
          parentMovesFocus.current = false
        }}
        className={cn(
          // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
          'flex flex-col gap-0 overflow-hidden p-0',
          // Stryker disable next-line StringLiteral,ConditionalExpression,EqualityOperator: the side only picks one of two style class sets; no unit test can observe a look; manual-qa checks it
          side === 'bottom'
            ? // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
              'max-h-[min(90dvh,var(--modal-height))] rounded-t-xl'
            : // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
              'w-full sm:max-w-[400px] lg:max-w-[420px] min-[90rem]:max-w-[480px]',
        )}
      >
        {/* pr-14 keeps the title clear of the 44 px close control. */}
        <SheetHeader className="shrink-0 px-6 pt-6 pb-4 pr-14 text-left">
          <SheetTitle>
            <Trans>Прив’язати запис до співбесіди</Trans>
          </SheetTitle>
          <SheetDescription>
            <Trans>
              Оберіть сеньйора, знайдіть потрібну співбесіду та підтвердьте прив’язування запису «
              {recordingTitle}».
            </Trans>
          </SheetDescription>
        </SheetHeader>

        <SheetInitialFocus targetRef={contentRef} />
        <div
          ref={contentRef}
          tabIndex={-1}
          data-testid="link-recording-content"
          className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-4 outline-none"
        >
          {mutationError && (
            <Alert variant="destructive">
              {/* COPY-M-2: the reason is often a status-level line that never mentions linking,
                  so it is the DESCRIPTION and the link-specific copy is the title. */}
              <AlertTitle>
                <Trans>Не вдалося прив’язати запис</Trans>
              </AlertTitle>
              <AlertDescription>{mutationError}</AlertDescription>
            </Alert>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="recording-link-senior">
              <Trans>Сеньйор</Trans>
            </Label>
            {seniorsLoading ? (
              <Skeleton className="h-9 w-full" />
            ) : (
              <select
                id="recording-link-senior"
                className="h-9 min-h-11 w-full rounded-md border border-input-border bg-input lg:min-h-9 px-3 text-base md:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={seniorId}
                onChange={(event) => {
                  form.setFieldValue('seniorId', event.target.value)
                  form.setFieldValue('search', '')
                  form.setFieldValue('interviewId', '')
                  setMutationError(null)
                }}
              >
                <option value="">{t`Оберіть сеньйора`}</option>
                {seniors.map((senior) => (
                  <option key={senior.id} value={senior.id}>
                    {senior.displayName}
                  </option>
                ))}
              </select>
            )}
          </div>

          {seniorId && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="recording-link-search">
                  <Trans>Пошук співбесіди</Trans>
                </Label>
                <Input
                  id="recording-link-search"
                  type="search"
                  enterKeyHint="search"
                  value={search}
                  onChange={(event) => form.setFieldValue('search', event.target.value)}
                  placeholder={t`Компанія або стадія`}
                  className="min-h-11 lg:min-h-9"
                />
              </div>

              {interviewsQuery.isLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : interviewsQuery.isError ? (
                <Alert variant="destructive">
                  <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <span>
                      <Trans>Не вдалося завантажити співбесіди.</Trans>
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="min-h-11 lg:min-h-8"
                      onClick={() => void interviewsQuery.refetch()}
                    >
                      <Trans>Повторити</Trans>
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : filteredInterviews.length === 0 ? (
                <div className="rounded-md border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
                  <Trans>Співбесід не знайдено</Trans>
                </div>
              ) : (
                <div className="space-y-2" role="radiogroup" aria-label={t`Співбесіди`}>
                  {filteredInterviews.map((interview) => {
                    const selected = interview.id === selectedInterviewId
                    return (
                      <button
                        key={interview.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm transition-colors lg:min-h-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          selected
                            ? 'border-primary bg-primary/10'
                            : 'border-border bg-background hover:bg-muted/20'
                        }`}
                        onClick={() => {
                          form.setFieldValue('interviewId', interview.id)
                          setMutationError(null)
                        }}
                        disabled={linkMutation.isPending && selected}
                      >
                        <span className="min-w-0 font-medium break-words">
                          {interview.companyName}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {i18n._(STAGE_LABEL_MESSAGES[interview.stage])}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {selectedInterview && (
            <div className="rounded-md border border-border bg-muted/20 px-3 py-2 text-sm">
              <p className="text-xs text-muted-foreground">
                <Trans>Буде прив’язано до</Trans>
              </p>
              <p className="mt-1 font-medium break-words">
                {selectedInterview.companyName} ·{' '}
                {i18n._(STAGE_LABEL_MESSAGES[selectedInterview.stage])}
              </p>
            </div>
          )}
        </div>

        <SheetFooter className="shrink-0 border-t border-border px-6 py-4">
          <Button
            variant="outline"
            data-testid="cancel-button"
            className="min-h-11 lg:min-h-9"
            onClick={() => onOpenChange(false)}
          >
            <Trans>Скасувати</Trans>
          </Button>
          <Button
            className="min-h-11 lg:min-h-9"
            onClick={() => void form.handleSubmit()}
            disabled={!selectedInterviewId || linkMutation.isPending}
          >
            {linkMutation.isPending ? t`Прив’язування…` : t`Прив’язати`}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
