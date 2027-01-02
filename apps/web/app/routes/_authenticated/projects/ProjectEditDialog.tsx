import { useLayoutEffect, useRef, useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { ProjectDetailDto, ProjectDto, UpdateProjectDto } from '@crm/shared'
import { seniorShareInForce } from '@/components/projects/senior-share-in-force'
import { useLocale } from '@/lib/i18n'
import { api } from '@/lib/axios'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { ProjectConfirm, WasBecomes } from './components/ProjectConfirm'
import { ProjectFormPanel } from './components/ProjectFormPanel'
import { fieldRefusal } from './field-refusal'
import { ProjectEditFields } from './ProjectEditFields'
import {
  changedFields,
  toFormValues,
  untouchedKeys,
  type ProjectFormValues,
} from './project-edit-values'
import { PROJECT_HEADING_ID } from './constants'
import { moneyChanges } from './project-money-changes'
import { editLanded } from './project-writes'
import { readProject, useProjectWriter } from './use-project-writer'

/** How long the look at the present terms may take before the form is free again. */
const READ_LIMIT_MS = 15_000

/** The new money that waits for a yes. */
interface Asked {
  data: UpdateProjectDto
  /** The form the request was made from. */
  from: ProjectFormValues
  /** The terms that stood behind the form when «Зберегти» was pressed. */
  seen: string
}

interface ProjectEditDialogProps {
  project: ProjectDetailDto
  projectId: string
  viewerRole: string | undefined
  canOpenEdit: boolean
  canEditOverride: boolean
  open: boolean
  onClose: () => void
}

/**
 * The edit form of a project. A save sends only the fields the user changed, compared with the values
 * the form was filled from: newer project data that arrives meanwhile fills only the untouched ones
 * (QA-M-1, PR #1724). A new rate or share is shown as «Було / Стане» before it is sent, and the
 * project is read again for that: «Було» is what the server has now.
 *
 * Field-scoped RBAC (`canEditOverride`) lives in `changedFields`; the API enforces it.
 */
export function ProjectEditDialog({
  project,
  projectId,
  viewerRole,
  canOpenEdit,
  canEditOverride,
  open,
  onClose,
}: ProjectEditDialogProps) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const queryClient = useQueryClient()
  const writer = useProjectWriter(projectId)
  const [asked, setAsked] = useState<Asked | null>(null)
  const [reading, setReading] = useState(false)
  const [logoError, setLogoError] = useState<string>()
  /** The same as `reading`, for a second press that comes before the next render. */
  const looking = useRef(false)

  const moneyOf = (data: UpdateProjectDto, of: ProjectDetailDto) =>
    moneyChanges(data, of, i18n, locale)
  const termsOf = (data: UpdateProjectDto, of: ProjectDetailDto) =>
    moneyOf(data, of)
      .map((row) => row.was)
      .join()

  // The project data the untouched fields show; a save is compared with it.
  const baseline = toFormValues(project)
  const filledFrom = useRef(baseline)

  /** What the last save was made from: text typed after it is not part of that write. */
  const sent = useRef<typeof baseline | null>(null)
  /** The project as the last check of an unanswered save read it. */
  const read = useRef(project)

  /**
   * The save is in: the form closes, unless text was typed after the press. Then that text stays, and
   * everything else shows what the server has now. A new senior share goes back to the present one
   * there: it waits for the senior.
   */
  const settle = (now: ProjectDetailDto) => {
    const from = sent.current
    // Null: the form was opened again after the press, and the refreshed project fills it.
    if (!from) return
    sent.current = null
    const { values } = editForm.state
    if (JSON.stringify(from) === JSON.stringify(values)) return onClose()
    const fresh = toFormValues(now)
    for (const key of untouchedKeys(values, from)) editForm.setFieldValue(key, fresh[key])
    filledFrom.current = fresh
  }

  const save = async (data: UpdateProjectDto, from: ProjectFormValues) => {
    sent.current = from
    setLogoError(undefined)
    const result = await writer.send(
      () => api.patch<ProjectDto>(`/projects/${projectId}`, data).then((r) => r.data),
      () =>
        readProject(projectId).then((now) => {
          read.current = now
          return editLanded(data, now)
        }),
      t`Не вдалося зберегти зміни. Дані залишилися у формі. Спробуйте ще раз трохи пізніше.`,
    )
    // A press that was kept out leaves `sent` to the write on its way.
    if (result.kind === 'unknown' || result.kind === 'blocked') return
    if (result.kind !== 'saved') {
      sent.current = null
      // Stryker disable next-line ConditionalExpression: any other result has no error, and that names no field
      const refused = result.kind === 'refused' ? fieldRefusal(result.error) : null
      // Another logo chosen after the press was not refused. No other field here has such a refusal.
      if (
        refused?.field === 'logoDocumentId' &&
        editForm.state.values.logoDocumentId === from.logoDocumentId
      )
        setLogoError(refused.text)
      return
    }
    writer.saved(
      data.seniorSharePercentOverride === undefined
        ? t`Зміни збережено`
        : t`Зміни збережено. Частка сеньйора чекає на його підтвердження.`,
    )
    // The saved answer is what the next opening starts from, before the refetch brings the rest.
    queryClient.setQueryData<ProjectDetailDto>(
      ['projects', projectId],
      (old) => old && { ...old, ...result.data },
    )
    settle({ ...project, ...result.data })
  }

  /** New money is compared with the project as the server has it at this moment, never with the page. */
  const ask = async (value: ProjectFormValues, seen: ProjectDetailDto) => {
    if (looking.current) return
    looking.current = true
    setReading(true)
    try {
      const now = await readProject(projectId, READ_LIMIT_MS)
      queryClient.setQueryData(['projects', projectId], now)
      if (!wasOpen.current) return
      const fresh = toFormValues(now)
      const untouched = untouchedKeys(value, toFormValues(seen))
      const from: ProjectFormValues = {
        ...value,
        ...Object.fromEntries(untouched.map((key) => [key, fresh[key]])),
      }
      const data = changedFields(from, fresh, canEditOverride)
      if (Object.keys(data).length === 0) onClose()
      else if (moneyOf(data, now).length === 0) void save(data, from)
      else setAsked({ data, from, seen: termsOf(data, seen) })
    } catch {
      toast.error(
        navigator.onLine
          ? t`Не вдалося перевірити нинішні умови. Нічого не надіслано.`
          : t`Немає з’єднання. Нічого не надіслано.`,
      )
    } finally {
      looking.current = false
      setReading(false)
    }
  }

  const editForm = useForm({
    defaultValues: toFormValues(project),
    // Every save validates again: a message of the last save must not block this one.
    canSubmitWhenInvalid: true,
    onSubmitInvalid: () => {
      requestAnimationFrame(() => focusFirstInvalid(document.querySelector('[role="dialog"]')))
    },
    onSubmit: ({ value }) => {
      const data = changedFields(value, baseline, canEditOverride)
      if (Object.keys(data).length === 0) onClose()
      else if (moneyOf(data, project).length > 0) void ask(value, project)
      else void save(data, value)
    },
  })
  const values = useStore(editForm.store, (state) => state.values)
  const dirty = untouchedKeys(values, baseline).length < Object.keys(baseline).length

  const wasOpen = useRef(false)
  // Before paint, so a field that keeps its own state (the logo) mounts with the fresh values.
  useLayoutEffect(() => {
    const opening = open && !wasOpen.current
    wasOpen.current = open
    if (!open) return
    const fresh = toFormValues(project)
    if (opening) {
      editForm.reset(fresh)
      setLogoError(undefined)
      sent.current = null
    } else
      for (const key of untouchedKeys(editForm.state.values, filledFrom.current))
        editForm.setFieldValue(key, fresh[key])
    filledFrom.current = fresh
  }, [open, project, editForm])

  return (
    <>
      <ProjectFormPanel
        open={open && canOpenEdit}
        title={<Trans>Редагувати проєкт</Trans>}
        description={
          <Trans>
            Редагування параметрів проєкту: ставка, валюта, домен і налаштування частки.
          </Trans>
        }
        dirty={dirty}
        writer={writer}
        busy={reading}
        submitLabel={t`Зберегти`}
        onSubmit={() => void editForm.handleSubmit()}
        onClose={onClose}
        onSettled={(result) => {
          if (result === 'saved') settle(read.current)
        }}
      >
        <ProjectEditFields
          form={editForm}
          mode="info"
          canEditOverride={canEditOverride}
          defaultSharePercent={project.seniorSharePercentDefault}
          shareInForce={seniorShareInForce(project)}
          defaultDropSharePercent={project.dropSharePercentDefault ?? 5}
          dropId={project.dropId}
          viewerRole={viewerRole}
          projectId={projectId}
          logoError={logoError}
          onLogoChange={() => setLogoError(undefined)}
          pendingShare={project.pendingSeniorShare}
        />
      </ProjectFormPanel>
      <ProjectConfirm
        open={asked !== null}
        title={t`Зберегти нові умови?`}
        description={project.companyName}
        act={t`Зберегти`}
        testId="project-money-confirm"
        leaveTo={PROJECT_HEADING_ID}
        onBack={() => setAsked(null)}
        onAct={
          asked &&
          (() => {
            setAsked(null)
            void save(asked.data, asked.from)
          })
        }
      >
        {asked && termsOf(asked.data, project) !== asked.seen ? (
          <p className="pb-3 text-[15px] leading-5" data-testid="project-money-moved">
            <Trans>Умови щойно змінилися. Перевірте стовпець «Було».</Trans>
          </p>
        ) : null}
        {asked ? <WasBecomes rows={moneyOf(asked.data, project)} /> : null}
        {asked && asked.data.seniorSharePercentOverride !== undefined ? (
          <p className="pt-3 text-[13px] leading-[18px] text-muted-foreground">
            <Trans>
              Частка сеньйора зміниться лише після його підтвердження. До того діє нинішня.
            </Trans>
          </p>
        ) : null}
      </ProjectConfirm>
    </>
  )
}
