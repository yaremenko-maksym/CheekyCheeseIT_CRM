import { useRef, useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { CreateProjectDto, ProjectDto, ItDomain } from '@crm/shared'
import { DROP_PROJECT_SENIOR_SHARE_PERCENT, kyivToday } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { NEW_PROJECT } from './project-writes'
import { fieldRefusal, type FieldRefusal, type RefusedField } from './field-refusal'
import { useProjectWriter } from './use-project-writer'

/** The list of projects as the page reads it, `useQuery` in `projects/index.tsx`. */
const ACTIVE_LIST = ['projects', { archived: 'active' }]

/** How far the clock of this device may run ahead of the server's. */
const CLOCK_MARGIN_MS = 5 * 60_000

/**
 * The create form of the projects list page and its one write. The form lives above its panel, so
 * the panel may change its shape with the window and lose nothing.
 */
export function useCreateProjectForm({
  canEditPaymentType,
  canEditSeniorShare,
  setShowCreate,
}: {
  canEditPaymentType: boolean
  /** ADMIN / MANAGER — the backend refuses `seniorSharePercentOverride` from anyone else. */
  canEditSeniorShare: boolean
  setShowCreate: (open: boolean) => void
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const { user } = useAuth()

  const writer = useProjectWriter(NEW_PROJECT)
  /** What the last press sent: text typed after it is not part of that write. */
  const sent = useRef<string | undefined>(undefined)
  const [refusal, setRefusal] = useState<FieldRefusal | null>(null)

  const close = () => {
    setShowCreate(false)
    setRefusal(null)
    createForm.reset()
  }

  /** The project is there: the form closes, unless something was typed after the press. */
  const created = (project?: ProjectDto) => {
    if (
      // A form opened again is empty: nothing was typed in it.
      createForm.state.isDefaultValue ||
      sent.current === JSON.stringify(createForm.state.values)
    ) {
      toast.success(
        // It is not in the list of active ones yet, so its maker would look for it in vain.
        project?.status === 'DRAFT'
          ? t`Проєкт створено. Він чекає на підтвердження.`
          : t`Проєкт створено`,
        // A check that finds the project knows only that it is there.
        ...(project ? [{ description: `${project.companyName}, ${project.name}` }] : []),
      )
      return close()
    }
    toast.success(
      t`Проєкт створено без того, що ви ввели після натискання. Внесіть це на сторінці проєкту.`,
    )
  }

  /** The API lists drafts to the ADMIN and to the MANAGER whose project it is, not to an HR. */
  const seesDrafts = user?.role === 'ADMIN' || user?.role === 'MANAGER'

  const create = async (data: CreateProjectDto) => {
    setRefusal(null)
    sent.current = JSON.stringify(createForm.state.values)
    const known = new Set(
      queryClient.getQueryData<ProjectDto[]>(ACTIVE_LIST)?.map((project) => project.id),
    )
    const result = await writer.send(
      () => api.post<ProjectDto>('/projects', data),
      // A new project has no id to ask for: it is the one with these names that was not there before.
      (sentAt) =>
        api.get<ProjectDto[]>('/projects').then((r) => {
          const matches = r.data.filter(
            (project) =>
              !known.has(project.id) &&
              project.name === data.name &&
              project.companyName === data.companyName &&
              // An administrator who leads the project is hidden from the others.
              (project.seniorId === null || project.seniorId === data.seniorId),
          )
          // Without the list of before, an older project of the same name looks just like this one.
          if (matches.some((project) => Date.parse(project.createdAt) > sentAt - CLOCK_MARGIN_MS))
            return true
          return seesDrafts && matches.length === 0 ? false : null
        }),
      t`Не вдалося створити проєкт. Дані залишилися у формі. Спробуйте ще раз трохи пізніше.`,
    )
    if (result.kind === 'saved') created(result.data.data)
    // Stryker disable next-line ConditionalExpression: any other result has no error, and that names no field
    if (result.kind !== 'refused') return
    const refused = fieldRefusal(result.error)
    // Another value chosen after the press was not refused.
    if (!refused || createForm.state.values[refused.field] !== data[refused.field]) return
    // The refreshed list may have no such person: a select would show "not chosen" and keep the id.
    if (refused.field !== 'logoDocumentId') createForm.setFieldValue(refused.field, '')
    setRefusal(refused)
  }

  const createForm = useForm({
    defaultValues: {
      name: '',
      companyName: '',
      domain: 'Other' as ItDomain,
      logoDocumentId: null as string | null,
      logoExternalUrl: null as string | null,
      seniorId: '',
      // Drop role - phase 2. Empty string = «не выбран» (regular senior-project).
      // Non-empty uuid string = drop-project routed through the selected DROP user.
      dropId: '',
      // Sent only with a drop; the backend applies the same 20 when the key is absent.
      seniorSharePercentOverride: DROP_PROJECT_SENIOR_SHARE_PERCENT as number,
      rate: '',
      currency: 'USDT' as 'USDT' | 'USD' | 'EUR' | 'UAH',
      startDate: kyivToday(),
      techStack: '',
      teamSize: '',
      benefits: '',
      // task-drop-share-override-and-receiver (Surface C). Default to the
      // backend's own default ('FOP') — matches the enum Select's initial
      // selection (mirrors $projectId.tsx edit-form convention).
      paymentType: 'FOP',
      salaryReview: '',
      corpTech: '',
      notesGeneral: '',
    },
    // Every save validates again: a message of the last save must not block this one.
    canSubmitWhenInvalid: true,
    onSubmitInvalid: () => {
      requestAnimationFrame(() => focusFirstInvalid(document.querySelector('[role="dialog"]')))
    },
    onSubmit: ({ value }) => {
      // Drop role - phase 2. Only include `dropId` when the user picked one.
      // Empty string → regression: regular senior-project, body matches pre-
      // phase-2 shape exactly (no `dropId` key).
      const trimmedDropId = value.dropId.trim()
      void create({
        name: value.name.trim(),
        companyName: value.companyName.trim(),
        domain: value.domain,
        logoDocumentId: value.logoDocumentId,
        logoExternalUrl: value.logoExternalUrl,
        seniorId: value.seniorId,
        ...(trimmedDropId ? { dropId: trimmedDropId } : {}),
        ...(trimmedDropId && canEditSeniorShare
          ? { seniorSharePercentOverride: value.seniorSharePercentOverride }
          : {}),
        rate: Number(value.rate),
        currency: value.currency,
        startDate: new Date(value.startDate).toISOString(),
        techStack: value.techStack.trim() || null,
        teamSize: value.teamSize.trim() || null,
        benefits: value.benefits.trim() || null,
        // task-drop-share-override-and-receiver (Surface C). Field-scoped RBAC —
        // backend throws ForbiddenException for non-ADMIN if this key
        // is present at all. HR (who CAN reach this create form via `canCreate`)
        // never sends it — the Select stays disabled at the backend default.
        ...(canEditPaymentType ? { paymentType: value.paymentType } : {}),
        salaryReview: value.salaryReview.trim() || null,
        corpTech: value.corpTech.trim() || null,
        notesGeneral: value.notesGeneral.trim() || null,
      })
    },
  })

  const dirty = useStore(createForm.store, (state) => !state.isDefaultValue)

  return {
    createForm,
    writer,
    dirty,
    refusal,
    /** A new value takes away the reason at its own field only. */
    clearRefusal: (field: RefusedField) => setRefusal((now) => (now?.field === field ? null : now)),
    close,
    onSettled: (result: 'saved' | 'unchanged') => {
      if (result === 'saved') created()
    },
  }
}
