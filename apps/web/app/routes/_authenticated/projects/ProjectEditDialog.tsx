import { useLayoutEffect, useRef, useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ProjectDetailDto, ProjectDto, UpdateProjectDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { api } from '@/lib/axios'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { ProjectConfirm, WasBecomes } from './components/ProjectConfirm'
import { ProjectFormPanel } from './components/ProjectFormPanel'
import { ProjectEditFields } from './ProjectEditFields'
import { changedFields, toFormValues, untouchedKeys } from './project-edit-values'
import { moneyChanges } from './project-money-changes'
import { editLanded } from './project-writes'
import { readProject, useProjectWriter } from './use-project-writer'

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
 * (QA-M-1, PR #1724). A new rate or share is shown as «Було / Стане» before it is sent.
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
  /** The money that waits for a yes. */
  const [asked, setAsked] = useState<UpdateProjectDto | null>(null)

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

  const save = async (data: UpdateProjectDto) => {
    sent.current = editForm.state.values
    const result = await writer.send(
      () => api.patch<ProjectDto>(`/projects/${projectId}`, data).then((r) => r.data),
      () =>
        readProject(projectId).then((now) => {
          read.current = now
          return editLanded(data, now)
        }),
      t`Не вдалося зберегти зміни. Дані залишилися у формі. Спробуйте ще раз трохи пізніше.`,
    )
    if (result.kind === 'unknown') return
    if (result.kind !== 'saved') {
      sent.current = null
      return
    }
    // The saved answer is what the next opening starts from, before the refetch brings the rest.
    queryClient.setQueryData<ProjectDetailDto>(
      ['projects', projectId],
      (old) => old && { ...old, ...result.data },
    )
    settle({ ...project, ...result.data })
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
      else if (moneyChanges(data, project, i18n, locale).length > 0) setAsked(data)
      else void save(data)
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
          defaultDropSharePercent={project.dropSharePercentDefault ?? 5}
          dropId={project.dropId}
          viewerRole={viewerRole}
          projectId={projectId}
          pendingShare={project.pendingSeniorShare}
        />
      </ProjectFormPanel>
      <ProjectConfirm
        open={asked !== null}
        title={t`Зберегти нові умови?`}
        description={project.companyName}
        act={t`Зберегти`}
        testId="project-money-confirm"
        onBack={() => setAsked(null)}
        onAct={() => {
          setAsked(null)
          // Stryker disable next-line ConditionalExpression: a second press on the question while it fades out has no data; happy-dom draws no fading
          if (asked) void save(asked)
        }}
      >
        {asked ? <WasBecomes rows={moneyChanges(asked, project, i18n, locale)} /> : null}
        {asked && asked.seniorSharePercentOverride !== undefined ? (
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
