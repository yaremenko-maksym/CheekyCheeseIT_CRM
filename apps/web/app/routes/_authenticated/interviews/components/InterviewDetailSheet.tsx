import { useEffect, useId, useImperativeHandle, useRef, useState } from 'react'
import type * as React from 'react'
import { useForm } from '@tanstack/react-form'
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { useLingui, Trans } from '@lingui/react/macro'
import type { InterviewDto } from '@crm/shared'
import { updateInterviewSchema, IT_DOMAINS } from '@crm/shared'
import { api } from '@/lib/axios'
import { getApiErrorCode, getUserFacingErrorMessage, translateZodIssue } from '@/lib/axios-utils'
import { useInterviewRecordings } from '@/lib/meeting-recorder-api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { Textarea } from '@/components/ui/textarea'
import { InterviewDetailView } from './InterviewDetailView'
import { RecordingDetailDialog } from './RecordingDetailDialog'
import { RecordingSummarySection } from './RecordingSummarySection'
import { SheetInitialFocus } from './SheetInitialFocus'
import { invalidateBoards, refreshBoardSeniorsOnNotExclusive } from '../use-board-seniors'

export type LeaveInterviewDetail = (next: () => void) => void

export interface InterviewDetailSheetProps {
  /** The live card; the page reads it by id from the board query on every render. */
  interview: InterviewDto
  /** The one board query key of the page (e.g. ['interviews', 'all'] or ['interviews', seniorId]).
   *  A save writes its answer here; refetches go through invalidateBoards. */
  boardQueryKey: QueryKey
  /** 'sheet': ResponsiveSheet (bottom sheet on mobile, right side panel 400/420 on tablet/desktop).
   *  'inline': a non-modal <aside> the page puts beside the board at >= 1440 px (480 px wide, full height, border-l). */
  presentation: 'sheet' | 'inline'
  onClose: () => void
  /** The card left the board; `interview` is the last copy. The sheet closes itself, unless it holds typed text. */
  gone?: boolean
  /** The page runs a card or board switch through it: a dirty form asks first, then `next` runs. */
  leaveRef?: React.Ref<LeaveInterviewDetail>
  /** The Стадія button of the read view; the page opens its stage list / hire flow. */
  onStageClick: () => void
  showSenior: boolean
  canEdit: boolean
  canMove: boolean
  canDelete: boolean
  canViewRecordings: boolean
}

function toFormValues(interview: InterviewDto) {
  return {
    companyName: interview.companyName,
    vacancyUrl: interview.vacancyUrl ?? '',
    notesDomain: interview.notesDomain ?? '',
    notesTechStack: interview.notesTechStack ?? '',
    notesTeamSize: interview.notesTeamSize ?? '',
    notesBenefits: interview.notesBenefits ?? '',
    notesPaymentType: interview.notesPaymentType ?? '',
    notesSalaryReview: interview.notesSalaryReview ?? '',
    notesCorpTech: interview.notesCorpTech ?? '',
    notesGeneral: interview.notesGeneral ?? '',
  }
}

type FormValues = ReturnType<typeof toFormValues>

function toPatchBody(value: FormValues) {
  return {
    companyName: value.companyName.trim() || undefined,
    vacancyUrl: value.vacancyUrl || null,
    notesDomain: value.notesDomain || null,
    notesTechStack: value.notesTechStack || null,
    notesTeamSize: value.notesTeamSize || null,
    notesBenefits: value.notesBenefits || null,
    notesPaymentType: value.notesPaymentType || null,
    notesSalaryReview: value.notesSalaryReview || null,
    notesCorpTech: value.notesCorpTech || null,
    notesGeneral: value.notesGeneral || null,
  }
}

function useInterviewForm(defaultValues: FormValues, onSubmit: (value: FormValues) => void) {
  return useForm({ defaultValues, onSubmit: ({ value }) => onSubmit(value) })
}

type InterviewForm = ReturnType<typeof useInterviewForm>

// Module scope on purpose: a component defined in the sheet's body gets a new identity on every
// render of the sheet, which remounts the focused input mid-typing.
function FieldRow({
  form,
  name,
  label,
  placeholder,
  schema,
  textarea = false,
  inputType,
}: {
  form: InterviewForm
  name: Exclude<keyof FormValues, 'notesDomain'>
  label: string
  placeholder: string
  schema: z.ZodTypeAny
  textarea?: boolean
  /** task-mobile-keyboards.md — set 'url' for a link field (vacancyUrl) to get the right mobile keyboard + anti-autocorrect attrs. */
  inputType?: 'url'
}): React.JSX.Element {
  const id = useId()
  return (
    <form.Field
      name={name}
      validators={{
        onBlur: ({ value }) => {
          const r = schema.safeParse(value)
          return r.success ? undefined : translateZodIssue(r.error.issues[0])
        },
      }}
    >
      {(field) => {
        const error = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
        const errorId = `${id}-error`
        const errorAria = error ? { 'aria-invalid': true, 'aria-describedby': errorId } : undefined
        return (
          <div className="space-y-1">
            <Label
              htmlFor={id}
              className={cn(
                // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
                'text-xs',
                error && 'text-destructive',
              )}
            >
              {label}
            </Label>
            {textarea ? (
              <Textarea
                id={id}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                onBlur={field.handleBlur}
                {...errorAria}
                placeholder={placeholder}
                rows={3}
                className={cn(error && 'border-destructive focus-visible:ring-destructive/30')}
              />
            ) : (
              <Input
                id={id}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                onBlur={field.handleBlur}
                {...errorAria}
                placeholder={placeholder}
                type={inputType === 'url' ? 'url' : undefined}
                autoCapitalize={inputType === 'url' ? 'off' : undefined}
                autoCorrect={inputType === 'url' ? 'off' : undefined}
                spellCheck={inputType === 'url' ? false : undefined}
                className={cn(
                  // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
                  'h-11 lg:h-9',
                  error && 'border-destructive focus-visible:ring-destructive/30',
                )}
              />
            )}
            {error && (
              <p id={errorId} role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        )
      }}
    </form.Field>
  )
}

function InterviewEditForm({ form }: { form: InterviewForm }): React.JSX.Element {
  const { t } = useLingui()
  const domainId = useId()
  return (
    <div data-dismiss-move-snackbar className="flex flex-col gap-4">
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          <Trans>Основне</Trans>
        </h3>
        <FieldRow
          form={form}
          name="companyName"
          label={t`Компанія`}
          placeholder={t`Назва компанії`}
          schema={updateInterviewSchema.shape.companyName.unwrap()}
        />
        <FieldRow
          form={form}
          name="vacancyUrl"
          label={t`Посилання на вакансію`}
          placeholder="https://..."
          schema={z.string().url('zod.LINK_FORMAT').or(z.literal(''))}
          inputType="url"
        />
      </div>

      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          <Trans>Нотатки сеньйора</Trans>
        </h3>
        <form.Field name="notesDomain">
          {(field) => (
            <div className="space-y-1">
              <Label htmlFor={domainId} className="text-xs">
                <Trans>Домен</Trans>
              </Label>
              <select
                id={domainId}
                className="h-11 w-full rounded-md border border-border bg-input px-3 py-2 text-base ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring md:text-sm lg:h-9"
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
              >
                <option value="">{t`— не обрано —`}</option>
                {IT_DOMAINS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}
        </form.Field>
        <FieldRow
          form={form}
          name="notesTechStack"
          label={t`Стек технологій`}
          placeholder="React, Node.js, AWS"
          schema={updateInterviewSchema.shape.notesTechStack.unwrap().unwrap()}
        />
        <FieldRow
          form={form}
          name="notesTeamSize"
          label={t`Розмір команди`}
          placeholder={t`5 розробників, 2 QA, 1 PM`}
          schema={updateInterviewSchema.shape.notesTeamSize.unwrap().unwrap()}
        />
        <FieldRow
          form={form}
          name="notesBenefits"
          label={t`Бенефіти`}
          placeholder={t`20 днів відпустки, медстрахування`}
          schema={updateInterviewSchema.shape.notesBenefits.unwrap().unwrap()}
        />
        <FieldRow
          form={form}
          name="notesPaymentType"
          label={t`Тип оплати`}
          placeholder={t`ФОП / гіг-контракт / USDT`}
          schema={updateInterviewSchema.shape.notesPaymentType.unwrap().unwrap()}
        />
        <FieldRow
          form={form}
          name="notesSalaryReview"
          label={t`Перегляд зарплати`}
          placeholder={t`через 3 місяці`}
          schema={updateInterviewSchema.shape.notesSalaryReview.unwrap().unwrap()}
        />
        <FieldRow
          form={form}
          name="notesCorpTech"
          label={t`Корпоративна техніка`}
          placeholder="MacBook Pro M3, iPhone 15..."
          schema={z.string().max(255)}
        />
        <FieldRow
          form={form}
          name="notesGeneral"
          label={t`Загальні нотатки`}
          placeholder={t`Довільні нотатки…`}
          schema={updateInterviewSchema.shape.notesGeneral.unwrap().unwrap()}
          textarea
        />
      </div>
    </div>
  )
}

/**
 * The interview detail: the read view first, «Редагувати» switches to the edit form, a successful
 * Save returns to the read view. The page mounts it only while a card is selected and keeps it at
 * one place in its tree for both presentations, so the form and the mode live here, above
 * ResponsiveSheet (which remounts its children when the device class changes).
 */
export function InterviewDetailSheet(props: InterviewDetailSheetProps): React.JSX.Element {
  // Keyed by id: a card switch (the board stays clickable beside the inline panel) must not keep
  // the previous card's form or mode, or Save would PATCH the new id with the old card's values.
  return <InterviewDetail key={props.interview.id} {...props} />
}

function InterviewDetail({
  interview,
  boardQueryKey,
  presentation,
  onClose,
  gone = false,
  leaveRef,
  onStageClick,
  showSenior,
  canEdit,
  canMove,
  canDelete,
  canViewRecordings,
}: InterviewDetailSheetProps): React.JSX.Element {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const titleId = useId()
  const [mode, setMode] = useState<'view' | 'edit'>('view')
  const [confirmUnsaved, setConfirmUnsaved] = useState(false)
  const [recordingId, setRecordingId] = useState<string | null>(null)
  const [recorderNestedDialogOpen, setRecorderNestedDialogOpen] = useState(false)
  const closeAfterSave = useRef(false)
  // What the unsaved-changes dialog runs once it is answered: the close, or the page's switch.
  const afterLeave = useRef(onClose)
  const recordingsHeadingRef = useRef<HTMLHeadingElement>(null)
  // Above the presentation, so a breakpoint swap does not refetch the list.
  const recordingsQuery = useInterviewRecordings(interview.id, canViewRecordings)

  // useForm re-applies its defaultValues to an untouched form on every render, so they are held
  // here and always set together with form.reset (otherwise a reset is reverted on the next render).
  // Stryker disable next-line ArrowFunction: the form renders only in edit mode, and startEdit sets these defaults from the live card before it switches to it
  const [formDefaults, setFormDefaults] = useState(() => toFormValues(interview))
  const invalidateBoard = () => invalidateBoards(queryClient)

  /**
   * The card may be gone or moved by now, so the boards are refetched. A deleted card closes the sheet, unless that loses typed text.
   */
  function onRefused(error: unknown) {
    invalidateBoard()
    refreshBoardSeniorsOnNotExclusive(queryClient, error)
    toast.error(getUserFacingErrorMessage(error))
    // CR-M-2: another hire made the project first; the list shows it.
    if (getApiErrorCode(error) === 'INTERVIEW_PROJECT_ALREADY_EXISTS') {
      void queryClient.invalidateQueries({ queryKey: ['projects'] })
    }
    if (getApiErrorCode(error) === 'INTERVIEW_NOT_FOUND' && !form.state.isDirty) onClose()
  }

  const updateMutation = useMutation({
    mutationFn: (data: ReturnType<typeof toPatchBody>) =>
      api.patch<InterviewDto>(`/interviews/${interview.id}`, data).then((r) => r.data),
    onSuccess: (updated) => {
      queryClient.setQueryData<InterviewDto[]>(boardQueryKey, (old) =>
        old?.map((card) => (card.id === updated.id ? updated : card)),
      )
      invalidateBoard()
      toast.success(t`Співбесіду збережено`)
      resetForm(toFormValues(updated))
      setMode('view')
      if (closeAfterSave.current) {
        closeAfterSave.current = false
        afterLeave.current()
      }
    },
    onError: (error) => {
      // Stryker disable next-line BooleanLiteral: every submit sets the flag before it mutates (true for save-and-leave, false for a plain save), so no later save reads this value
      closeAfterSave.current = false
      onRefused(error)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: () => api.delete(`/interviews/${interview.id}`),
    onSuccess: () => {
      invalidateBoard()
      onClose()
    },
    onError: onRefused,
  })

  // After the mutations: its submit handler reads updateMutation.
  const form = useInterviewForm(formDefaults, (value) => updateMutation.mutate(toPatchBody(value)))
  function resetForm(values: FormValues) {
    setFormDefaults(values)
    form.reset(values)
  }

  const saving = updateMutation.isPending || deleteMutation.isPending

  // Another user deleted the card: close, but keep a dirty form until its text is saved or discarded.
  // Only edit mode can be dirty: the inputs render there, and both ways back to view reset the form.
  const keepsText = form.state.isDirty
  useEffect(() => {
    if (gone && !keepsText && !saving) onClose()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onClose is a new function on every render
  }, [gone, keepsText, saving])

  // The pressed button is gone after a mode switch; without this the focus falls to the body.
  const contentRef = useRef<HTMLDivElement>(null)
  const shownMode = useRef(mode)
  useEffect(() => {
    if (shownMode.current === mode) return
    shownMode.current = mode
    // Stryker disable next-line OptionalChaining: the content div renders in both modes and the sheet is always open, and this runs only on a mode switch, never at mount, so the ref is set
    if (document.activeElement === document.body) contentRef.current?.focus()
  }, [mode])

  function startEdit() {
    // From the live card, so an edit started after a move shows the current values.
    resetForm(toFormValues(interview))
    setMode('edit')
  }

  function cancelEdit() {
    resetForm(toFormValues(interview))
    setMode('view')
  }

  function requestLeave(next: () => void) {
    // A nested dialog may bubble a close to the sheet; it is ignored while one is open.
    if (saving || confirmUnsaved || recordingId !== null || recorderNestedDialogOpen) return
    if (form.state.isDirty) {
      afterLeave.current = next
      setConfirmUnsaved(true)
    } else next()
  }
  const requestClose = () => requestLeave(onClose)
  useImperativeHandle(leaveRef, () => requestLeave)

  const content = (
    // grid: the view's own min-h-full resolves against a grid area, so its delete row sits at the bottom.
    <div
      ref={contentRef}
      tabIndex={-1}
      data-testid="interview-detail-sheet"
      className="grid min-h-full outline-none"
    >
      {mode === 'view' ? (
        <InterviewDetailView
          interview={interview}
          showSenior={showSenior}
          canEdit={canEdit}
          canMove={canMove}
          canDelete={canDelete}
          onEdit={startEdit}
          onStageClick={onStageClick}
          onDelete={() => deleteMutation.mutateAsync().then(() => undefined)}
        >
          {canViewRecordings && (
            <RecordingSummarySection
              recordingsQuery={recordingsQuery}
              headingRef={recordingsHeadingRef}
              onOpenRecording={setRecordingId}
            />
          )}
        </InterviewDetailView>
      ) : (
        <InterviewEditForm form={form} />
      )}
    </div>
  )

  // Phone: stacked full width, «Зберегти» on top (flex-col-reverse); tablet and desktop: two equal
  // halves, «Скасувати» left (spec §9 "Dialog footers").
  const editFooter =
    mode === 'edit' ? (
      <div className="flex w-full flex-col-reverse gap-2 sm:grid sm:grid-cols-2">
        <Button
          type="button"
          variant="secondary"
          onClick={cancelEdit}
          disabled={saving}
          className="h-auto min-h-11 font-semibold lg:min-h-9"
        >
          <Trans>Скасувати</Trans>
        </Button>
        <form.Subscribe selector={(s) => s.isDirty}>
          {(isDirty) => (
            <Button
              type="button"
              onClick={() => {
                closeAfterSave.current = false
                void form.handleSubmit()
              }}
              disabled={updateMutation.isPending || !isDirty}
              className="h-auto min-h-11 font-semibold lg:min-h-9"
            >
              {updateMutation.isPending ? t`Збереження…` : t`Зберегти`}
            </Button>
          )}
        </form.Subscribe>
      </div>
    ) : undefined

  return (
    <>
      {presentation === 'inline' ? (
        <aside
          aria-labelledby={titleId}
          className="flex h-full w-[480px] shrink-0 flex-col border-l border-border bg-background"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-5 py-3">
            <h2 id={titleId} className="text-lg font-semibold text-foreground">
              <Trans>Співбесіда</Trans>
            </h2>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t`Закрити`}
              onClick={requestClose}
              disabled={saving}
              className="-mr-2 text-muted-foreground hover:text-foreground"
            >
              <X aria-hidden />
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{content}</div>
          {editFooter && (
            <div className="shrink-0 border-t border-border px-5 py-3">{editFooter}</div>
          )}
        </aside>
      ) : (
        <ResponsiveSheet
          open
          onOpenChange={(open) => {
            if (!open) requestClose()
          }}
          title={t`Співбесіда`}
          detents={['full']}
          dismissible={!saving}
          footer={editFooter}
        >
          <SheetInitialFocus targetRef={contentRef} />
          {content}
        </ResponsiveSheet>
      )}

      {/* All modal dialogs sit OUTSIDE the sheet to avoid focus-trap conflicts; requestClose
          ignores the sheet's close while one is open. */}

      <RecordingDetailDialog
        recordingId={recordingId}
        open={recordingId !== null}
        currentInterviewId={interview.id}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRecordingId(null)
        }}
        onNestedDialogStateChange={setRecorderNestedDialogOpen}
        onRemovedFromInterview={() => {
          requestAnimationFrame(() => recordingsHeadingRef.current?.focus())
        }}
      />

      <Dialog
        open={confirmUnsaved}
        // Esc and ✕ go back to the form; an outside press is ignored, so a stray tap answers nothing.
        onOpenChange={setConfirmUnsaved}
      >
        <DialogContent
          onInteractOutside={(e) => e.preventDefault()}
          data-testid="confirm-unsaved-dialog"
        >
          <DialogHeader>
            <DialogTitle>
              <Trans>Незбережені зміни</Trans>
            </DialogTitle>
            <DialogDescription className="sr-only">
              <Trans>Оберіть, зберегти зміни чи закрити без збереження.</Trans>
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            <Trans>Є незбережені зміни. Зберегти перед закриттям?</Trans>
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              className="min-h-11 lg:min-h-9"
              data-testid="discard-button"
              onClick={() => {
                setConfirmUnsaved(false)
                afterLeave.current()
              }}
            >
              <Trans>Не зберігати</Trans>
            </Button>
            <Button
              className="min-h-11 lg:min-h-9"
              onClick={() => {
                setConfirmUnsaved(false)
                closeAfterSave.current = true
                void form.handleSubmit()
              }}
              disabled={updateMutation.isPending}
            >
              <Trans>Зберегти</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
