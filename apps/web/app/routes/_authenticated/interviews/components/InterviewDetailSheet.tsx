import { useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { useLingui, Trans } from '@lingui/react/macro'
import type { InterviewDto, InterviewStage } from '@crm/shared'
import { updateInterviewSchema, IT_DOMAINS } from '@crm/shared'
import { api } from '@/lib/axios'
import { getApiErrorCode, getUserFacingErrorMessage, translateZodIssue } from '@/lib/axios-utils'
import { reportClientError, sanitizeErrorForReport } from '@/lib/telemetry/errors'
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import {
  STAGE_BADGE_COLORS,
  STAGE_LABEL_MESSAGES,
  TERMINAL_STAGES,
  getNextStage,
  getPrevStage,
  isResubmitted,
} from '../constants'
import { RecordingDetailDialog } from './RecordingDetailDialog'
import { RecordingSummarySection } from './RecordingSummarySection'
import { refreshBoardSeniorsOnNotExclusive } from '../use-board-seniors'

export function InterviewDetailSheet({
  interview,
  open,
  onClose,
  onSaved,
  onDeleted,
  canEdit = true,
  canViewRecordings = true,
  canDelete,
  canMove,
  canMoveTerminal,
  canCreateProject = false,
}: {
  interview: InterviewDto
  open: boolean
  onClose: () => void
  onSaved: (updated: InterviewDto) => void
  onDeleted: () => void
  /** false = read-only: fields locked, no Save (a MANAGER on a board that is not exclusively his). */
  canEdit?: boolean
  /** The recordings list API admits ADMIN / SENIOR / HR only; a MANAGER gets no section. */
  canViewRecordings?: boolean
  canDelete: boolean
  canMove: boolean
  canMoveTerminal: boolean
  canCreateProject?: boolean
}) {
  const { t, i18n } = useLingui()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmCreateProject, setConfirmCreateProject] = useState(false)
  const [hiredInterview, setHiredInterview] = useState<InterviewDto | null>(null)

  const [createdProjectId, setCreatedProjectId] = useState<string | null>(null)
  const [confirmUnsaved, setConfirmUnsaved] = useState(false)
  const [recordingId, setRecordingId] = useState<string | null>(null)
  const [recorderNestedDialogOpen, setRecorderNestedDialogOpen] = useState(false)
  const closeAfterSave = useRef(false)
  const recordingsHeadingRef = useRef<HTMLHeadingElement>(null)

  /**
   * The card may be gone or moved by now, so its board is refetched (that key only: the prefix would
   * also hit the board selector). A deleted card closes the sheet, unless that loses typed text.
   */
  function onRefused(error: unknown) {
    void queryClient.invalidateQueries({ queryKey: ['interviews', interview.seniorId] })
    refreshBoardSeniorsOnNotExclusive(queryClient, error)
    toast.error(getUserFacingErrorMessage(error))
    if (getApiErrorCode(error) === 'INTERVIEW_NOT_FOUND') {
      setConfirmDelete(false)
      if (!form.state.isDirty) onClose()
    }
  }

  const updateMutation = useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.patch<InterviewDto>(`/interviews/${interview.id}`, data).then((r) => r.data),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['interviews'] })
      toast.success(t`Співбесіду збережено`)
      onSaved(updated)
      if (closeAfterSave.current) {
        closeAfterSave.current = false
        onClose()
      }
    },
    onError: onRefused,
  })

  const moveMutation = useMutation({
    mutationFn: (data: { stage: InterviewStage; position: number }) =>
      api.patch<InterviewDto>(`/interviews/${interview.id}/move`, data).then((r) => r.data),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['interviews'] })
      onSaved(updated)
      if (updated.stage === 'HIRED' && canCreateProject) {
        setHiredInterview(updated)
        setCreatedProjectId(updated.createdProjectId ?? null)
        setConfirmCreateProject(true)
        void queryClient.invalidateQueries({ queryKey: ['projects'] })
      }
    },
    onError: onRefused,
  })

  async function handleMoveWithSave(stage: InterviewStage, position: number) {
    if (form.state.isDirty) {
      // Any failed pre-save stops the move. A refusal also refreshes the selector; other failures reach telemetry.
      const saved = await api
        .patch(`/interviews/${interview.id}`, {
          companyName: form.state.values.companyName.trim() || undefined,
          vacancyUrl: form.state.values.vacancyUrl || null,
          notesDomain: form.state.values.notesDomain || null,
          notesTechStack: form.state.values.notesTechStack || null,
          notesTeamSize: form.state.values.notesTeamSize || null,
          notesBenefits: form.state.values.notesBenefits || null,
          notesPaymentType: form.state.values.notesPaymentType || null,
          notesSalaryReview: form.state.values.notesSalaryReview || null,
          notesCorpTech: form.state.values.notesCorpTech || null,
          notesGeneral: form.state.values.notesGeneral || null,
        })
        .then(
          () => true,
          (error: unknown) => {
            onRefused(error)
            if (getApiErrorCode(error) !== 'MANAGER_USER_NOT_EXCLUSIVE') {
              const { message, stack } = sanitizeErrorForReport(error)
              reportClientError(`Pre-move save failed: ${message}`, { stack })
            }
            return false
          },
        )
      if (!saved) return
    }
    moveMutation.mutate({ stage, position })
  }

  const deleteMutation = useMutation({
    mutationFn: () => api.delete(`/interviews/${interview.id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['interviews'] })
      onDeleted()
    },
    onError: onRefused,
  })

  const isTerminal = TERMINAL_STAGES.includes(interview.stage)
  const nextStage = getNextStage(interview.stage)
  const prevStage = getPrevStage(interview.stage)

  const form = useForm({
    defaultValues: {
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
    },
    onSubmit: async ({ value }) => {
      updateMutation.mutate({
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
      })
    },
  })

  function FieldRow({
    name,
    label,
    placeholder,
    schema,
    textarea = false,
    inputType,
  }: {
    name: keyof typeof form.state.values
    label: string
    placeholder: string
    schema: z.ZodTypeAny
    textarea?: boolean
    /** task-mobile-keyboards.md — set 'url' for a link field (vacancyUrl) to get the right mobile keyboard + anti-autocorrect attrs. */
    inputType?: 'url'
  }) {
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
          const hasError = field.state.meta.isTouched && field.state.meta.errors.length > 0
          return (
            <div className="space-y-1">
              <Label className={cn('text-xs', hasError && 'text-destructive')}>{label}</Label>
              {textarea ? (
                <Textarea
                  value={field.state.value as string}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                  placeholder={placeholder}
                  rows={3}
                  className={cn(hasError && 'border-destructive focus-visible:ring-destructive/30')}
                />
              ) : (
                <Input
                  value={field.state.value as string}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                  placeholder={placeholder}
                  type={inputType === 'url' ? 'url' : undefined}
                  autoCapitalize={inputType === 'url' ? 'off' : undefined}
                  autoCorrect={inputType === 'url' ? 'off' : undefined}
                  spellCheck={inputType === 'url' ? false : undefined}
                  className={cn(hasError && 'border-destructive focus-visible:ring-destructive/30')}
                />
              )}
              {hasError && field.state.meta.errors[0] && (
                <p className="text-xs text-destructive">{field.state.meta.errors[0]}</p>
              )}
            </div>
          )
        }}
      </form.Field>
    )
  }

  // Bug fix 1: handle Sheet close — when confirmUnsaved is open, ignore the
  // Sheet onOpenChange(false) event so the Sheet stays visible while the user
  // resolves the unsaved-changes dialog.
  function handleSheetOpenChange(v: boolean) {
    if (!v) {
      // A nested Dialog may trigger a bubbled close event on the Sheet; ignore
      // it when any modal dialog is already open.
      if (
        confirmDelete ||
        confirmUnsaved ||
        confirmCreateProject ||
        recordingId !== null ||
        recorderNestedDialogOpen
      )
        return
      if (form.state.isDirty) {
        setConfirmUnsaved(true)
      } else {
        onClose()
      }
    }
  }

  return (
    <>
      <Sheet open={open} onOpenChange={handleSheetOpenChange}>
        <SheetContent
          side="right"
          className="w-full sm:max-w-lg flex flex-col overflow-hidden"
          data-testid="interview-detail-sheet"
        >
          <SheetHeader className="mb-4 shrink-0">
            <SheetTitle className="pr-6">{interview.companyName}</SheetTitle>
            <SheetDescription className="sr-only">
              <Trans>Деталі співбесіди</Trans>
            </SheetDescription>
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={cn(
                  'text-xs font-medium px-2 py-0.5 rounded-full border',
                  STAGE_BADGE_COLORS[interview.stage],
                )}
              >
                {i18n._(STAGE_LABEL_MESSAGES[interview.stage])}
              </span>
              {isResubmitted(interview) && (
                <span
                  className={cn(
                    // Stryker disable next-line StringLiteral: badge layout only (the specs assert the text); no behaviour reads it.
                    'text-xs font-medium px-2 py-0.5 rounded-full border',
                    STAGE_BADGE_COLORS.SUBMITTED,
                  )}
                >
                  <Trans>Подано повторно</Trans>
                </span>
              )}
              {interview.seniorName && (
                <span className="text-xs text-muted-foreground">
                  <Trans>Сеньйор: {interview.seniorName}</Trans>
                </span>
              )}
            </div>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto px-px pb-px">
            <div className="flex flex-col gap-4">
              <fieldset disabled={!canEdit} className="space-y-3 min-w-0">
                <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  <Trans>Основне</Trans>
                </h3>
                <FieldRow
                  name="companyName"
                  label={t`Компанія`}
                  placeholder={t`Назва компанії`}
                  schema={updateInterviewSchema.shape.companyName.unwrap()}
                />
                <FieldRow
                  name="vacancyUrl"
                  label={t`Посилання на вакансію`}
                  placeholder="https://..."
                  schema={z.string().url('zod.LINK_FORMAT').or(z.literal(''))}
                  inputType="url"
                />
              </fieldset>

              {canMove && (!isTerminal || canMoveTerminal) && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    <Trans>Стадія</Trans>
                  </h3>
                  <div className="flex gap-2">
                    {prevStage && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1 text-xs"
                        onClick={() => void handleMoveWithSave(prevStage, 0)}
                        disabled={moveMutation.isPending}
                      >
                        ← {i18n._(STAGE_LABEL_MESSAGES[prevStage])}
                      </Button>
                    )}
                    {nextStage && (
                      <Button
                        size="sm"
                        className="flex-1 text-xs"
                        onClick={() => void handleMoveWithSave(nextStage, 0)}
                        disabled={moveMutation.isPending}
                      >
                        {i18n._(STAGE_LABEL_MESSAGES[nextStage])} →
                      </Button>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="flex-1 text-xs text-emerald-400 border-emerald-500/40 hover:bg-emerald-500/10"
                      onClick={() => void handleMoveWithSave('HIRED', 0)}
                      disabled={moveMutation.isPending}
                    >
                      {i18n._(STAGE_LABEL_MESSAGES.HIRED)}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="flex-1 text-xs text-red-400 border-red-500/40 hover:bg-red-500/10"
                      onClick={() => void handleMoveWithSave('REJECTED', 0)}
                      disabled={moveMutation.isPending}
                    >
                      {i18n._(STAGE_LABEL_MESSAGES.REJECTED)}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="flex-1 text-xs text-gray-400 border-gray-500/40 hover:bg-gray-500/10"
                      onClick={() => void handleMoveWithSave('ARCHIVED', 0)}
                      disabled={moveMutation.isPending}
                    >
                      {i18n._(STAGE_LABEL_MESSAGES.ARCHIVED)}
                    </Button>
                  </div>
                </div>
              )}

              {canViewRecordings && (
                <RecordingSummarySection
                  interviewId={interview.id}
                  enabled={open}
                  headingRef={recordingsHeadingRef}
                  onOpenRecording={setRecordingId}
                />
              )}

              <fieldset disabled={!canEdit} className="space-y-3 min-w-0">
                <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  <Trans>Нотатки сеньйора</Trans>
                </h3>
                <form.Field name="notesDomain">
                  {(field) => (
                    <div className="space-y-1">
                      <Label className="text-xs">
                        <Trans>Домен</Trans>
                      </Label>
                      <select
                        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring"
                        value={field.state.value ?? ''}
                        onChange={(e) => field.handleChange((e.target.value || null) as string)}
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
                  name="notesTechStack"
                  label={t`Стек технологій`}
                  placeholder="React, Node.js, AWS"
                  schema={updateInterviewSchema.shape.notesTechStack.unwrap().unwrap()}
                />
                <FieldRow
                  name="notesTeamSize"
                  label={t`Розмір команди`}
                  placeholder="5 devs, 2 QA, 1 PM"
                  schema={updateInterviewSchema.shape.notesTeamSize.unwrap().unwrap()}
                />
                <FieldRow
                  name="notesBenefits"
                  label={t`Бенефіти`}
                  placeholder="20 days vacation, health insurance"
                  schema={updateInterviewSchema.shape.notesBenefits.unwrap().unwrap()}
                />
                <FieldRow
                  name="notesPaymentType"
                  label={t`Тип оплати`}
                  placeholder={t`ФОП / гіг-контракт / USDT`}
                  schema={updateInterviewSchema.shape.notesPaymentType.unwrap().unwrap()}
                />
                <FieldRow
                  name="notesSalaryReview"
                  label={t`Перегляд зарплати`}
                  placeholder={t`через 3 місяці`}
                  schema={updateInterviewSchema.shape.notesSalaryReview.unwrap().unwrap()}
                />
                <FieldRow
                  name="notesCorpTech"
                  label={t`Корпоративна техніка`}
                  placeholder="MacBook Pro M3, iPhone 15..."
                  schema={z.string().max(255)}
                />
                <FieldRow
                  name="notesGeneral"
                  label={t`Загальні нотатки`}
                  placeholder={t`Довільні нотатки…`}
                  schema={updateInterviewSchema.shape.notesGeneral.unwrap().unwrap()}
                  textarea
                />
              </fieldset>
            </div>
          </div>

          <div className="shrink-0 pt-3 border-t border-border">
            <div className="flex gap-2">
              {canEdit && (
                <form.Subscribe selector={(s) => s.isDirty}>
                  {(isDirty) => (
                    <Button
                      className="flex-1"
                      onClick={() => {
                        closeAfterSave.current = false
                        void form.handleSubmit()
                      }}
                      disabled={updateMutation.isPending || !isDirty}
                    >
                      {updateMutation.isPending ? t`Збереження…` : t`Зберегти`}
                    </Button>
                  )}
                </form.Subscribe>
              )}
              {canDelete && (
                <Button
                  variant="outline"
                  size="icon"
                  title={t`Видалити співбесіду`}
                  className="text-red-400 border-red-500/40 hover:bg-red-500/10"
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* Bug fix 1: all modal dialogs are OUTSIDE <Sheet> to avoid Radix
          focus-trap conflicts. Sheet.onOpenChange is guarded to ignore close
          events while any dialog is open. */}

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

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent data-testid="confirm-delete-dialog">
          <DialogHeader>
            <DialogTitle>
              <Trans>Видалити співбесіду?</Trans>
            </DialogTitle>
            <DialogDescription className="sr-only">
              <Trans>Підтвердження незворотної дії.</Trans>
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            <Trans>Співбесіду «{interview.companyName}» буде видалено безповоротно.</Trans>
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              data-testid="cancel-button"
              onClick={() => setConfirmDelete(false)}
            >
              <Trans>Скасувати</Trans>
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteMutation.mutate()}
              disabled={deleteMutation.isPending}
            >
              <Trans>Видалити</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={confirmUnsaved}
        onOpenChange={(v) => {
          // Only allow programmatic close (buttons) — block Esc / overlay click
          // so the user must explicitly choose Save or Discard.
          if (!v) return
        }}
      >
        <DialogContent
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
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
              data-testid="discard-button"
              onClick={() => {
                setConfirmUnsaved(false)
                onClose()
              }}
            >
              <Trans>Не зберігати</Trans>
            </Button>
            <Button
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

      <Dialog
        open={confirmCreateProject}
        onOpenChange={(v) => {
          if (!v) setConfirmCreateProject(false)
        }}
      >
        <DialogContent data-testid="confirm-create-project-dialog">
          <DialogHeader>
            <DialogTitle>
              <Trans>Створити проєкт?</Trans>
            </DialogTitle>
            <DialogDescription className="sr-only">
              <Trans>Проєкт буде створено на основі цієї співбесіди.</Trans>
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            <Trans>
              Створити новий проєкт на основі співбесіди «{hiredInterview?.companyName}»?
            </Trans>
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              data-testid="cancel-button"
              onClick={() => setConfirmCreateProject(false)}
            >
              <Trans>Ні</Trans>
            </Button>
            <Button
              onClick={() => {
                setConfirmCreateProject(false)
                if (createdProjectId) {
                  void navigate({
                    to: '/projects/$projectId',
                    params: { projectId: createdProjectId },
                  })
                }
              }}
            >
              <Trans>Так, перейти</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
