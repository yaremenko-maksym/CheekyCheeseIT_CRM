import { useRef } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import type { CreateProjectDto, ProjectDto, ItDomain } from '@crm/shared'
import { DROP_PROJECT_SENIOR_SHARE_PERCENT } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { NEW_PROJECT } from './project-writes'
import { useProjectWriter } from './use-project-writer'

/** The list of projects as the page reads it, `useQuery` in `projects/index.tsx`. */
const ACTIVE_LIST = ['projects', { archived: 'active' }]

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
  const sent = useRef('')

  const close = () => {
    setShowCreate(false)
    createForm.reset()
  }

  /** The API lists drafts to the ADMIN and to the MANAGER whose project it is, not to an HR. */
  const seesDrafts = user?.role === 'ADMIN' || user?.role === 'MANAGER'

  const create = async (data: CreateProjectDto) => {
    sent.current = JSON.stringify(createForm.state.values)
    const known = new Set(
      queryClient.getQueryData<ProjectDto[]>(ACTIVE_LIST)?.map((project) => project.id),
    )
    const result = await writer.send(
      () => api.post<ProjectDto>('/projects', data).then((r) => r.data),
      // A new project has no id to ask for: it is the one with these names that was not there before.
      () =>
        api.get<ProjectDto[]>('/projects').then((r) => {
          const found = r.data.some(
            (project) =>
              !known.has(project.id) &&
              project.name === data.name &&
              project.companyName === data.companyName &&
              // An administrator who leads the project is hidden from the others.
              (project.seniorId === null || project.seniorId === data.seniorId),
          )
          return found || seesDrafts ? found : null
        }),
      t`Не вдалося створити проєкт. Дані залишилися у формі, спробуйте ще раз.`,
    )
    if (result.kind === 'saved') close()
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
      startDate: new Date().toISOString().slice(0, 10),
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
    close,
    onSettled: (result: 'saved' | 'unchanged') => {
      if (result === 'saved' && sent.current === JSON.stringify(createForm.state.values)) close()
    },
  }
}
