import { useLayoutEffect, useRef } from 'react'
import { useForm } from '@tanstack/react-form'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { ProjectDto, ProjectDetailDto, UpdateProjectDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/crm-dialog'
import { ProjectEditFields } from './ProjectEditFields'
import { changedFields, toFormValues, untouchedKeys } from './project-edit-values'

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
 * Project edit dialog, moved verbatim from `$projectId.tsx`. Owns `editForm` +
 * `editMutation`. The page keeps the `open` state and the permission flags
 * (`useProjectPermissions`); this component only consumes them.
 *
 * SECURITY: the field-scoped RBAC in `onSubmit` (financial fields are sent only
 * when `canEditOverride`) is unchanged from the page — the backend remains the
 * real enforcement.
 *
 * Opening fills every field. The reset runs in a layout effect (before paint, and
 * before the dialog content mounts since Radix Portal defers it), so
 * locally-initialised children (e.g. ImageUploadField) see the fresh values and
 * there is no flash of stale values. NOTE: this ordering is not currently guarded
 * by a test — swapping `useLayoutEffect` for `useEffect` leaves the suite green.
 *
 * Newer project data that arrives while the dialog is open fills only the fields
 * the user has not touched, and a save sends only the fields the user changed:
 * the form must not write old data over somebody else's change (QA-M-1, PR #1724).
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
  const { t } = useLingui()
  const qc = useQueryClient()

  // The project data the untouched fields show; a save is compared with it.
  const baseline = useRef(toFormValues(project))

  const editForm = useForm({
    defaultValues: toFormValues(project),
    // Every save validates again: a message of the last save must not block this one.
    canSubmitWhenInvalid: true,
    onSubmitInvalid: () => {
      requestAnimationFrame(() => focusFirstInvalid(document.querySelector('[role="dialog"]')))
    },
    onSubmit: ({ value }) => {
      const data = changedFields(value, baseline.current, canEditOverride)
      if (Object.keys(data).length === 0) onClose()
      else editMutation.mutate(data)
    },
  })

  const editMutation = useMutation({
    mutationFn: (data: UpdateProjectDto) =>
      // Stryker disable next-line ArrowFunction: the mutation result is never read (onSuccess ignores it), so what `.then` maps the response to is unobservable
      api.patch<ProjectDto>(`/projects/${projectId}`, data).then((r) => r.data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['projects'] })
      onClose()
    },
    onError: (err) => {
      toast.error(
        getApiErrorMessage(
          err,
          t`Не вдалося зберегти зміни — дані залишилися у формі, спробуйте ще раз`,
        ),
      )
    },
  })

  // Stryker disable next-line BooleanLiteral: a dialog that mounts open already holds the project's values as form defaults, so skipping the first fill changes nothing
  const wasOpen = useRef(false)
  useLayoutEffect(() => {
    const opening = open && !wasOpen.current
    wasOpen.current = open
    if (!open) return
    const fresh = toFormValues(project)
    if (opening) editForm.reset(fresh)
    else
      for (const key of untouchedKeys(editForm.state.values, baseline.current))
        editForm.setFieldValue(key, fresh[key])
    baseline.current = fresh
  }, [open, project, editForm])

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <CrmDialogContent maxWidth="max-w-lg">
        <CrmDialogHeader>
          <DialogTitle>
            <Trans>Редагувати — {project.companyName}</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>
              Редагування параметрів проєкту: ставка, валюта, домен і налаштування частки.
            </Trans>
          </DialogDescription>
        </CrmDialogHeader>

        <CrmDialogBody>
          <div className="space-y-5">
            {canOpenEdit && open && (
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
            )}
          </div>
        </CrmDialogBody>
        {canOpenEdit && (
          <CrmDialogFooter>
            <Button variant="outline" onClick={() => onClose()}>
              <Trans>Скасувати</Trans>
            </Button>
            <Button onClick={() => void editForm.handleSubmit()} disabled={editMutation.isPending}>
              {editMutation.isPending ? t`Збереження…` : t`Зберегти`}
            </Button>
          </CrmDialogFooter>
        )}
      </CrmDialogContent>
    </Dialog>
  )
}
