import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import type { Legend } from '@crm/shared'
import {
  CoverCard,
  JournalCard,
  PersonaCard,
  type LegendFormKind,
} from '@/components/my-project/LegendCards'
import { LegendEditForm, LegendEntryForm } from '@/components/my-project/LegendForms'
import { Loaded } from '@/components/my-project/Loaded'
import { COLUMN, MyProjectPage, myProjectSearchSchema } from '@/components/my-project/MyProjectPage'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/context/auth'
import { useLegend } from '@/hooks/use-legend'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { UnansweredWrite } from '@/routes/_authenticated/projects/components/UnansweredWrite'
import { useProjectWriter } from '@/routes/_authenticated/projects/use-project-writer'

export const Route = createFileRoute('/_authenticated/legend')({
  validateSearch: (search) => myProjectSearchSchema.parse(search),
  component: LegendRoute,
})

/** Keyed by the account: nothing of the one who left meets the one who came. */
function LegendRoute() {
  const { user } = useAuth()
  const role = user?.role
  const { denied } = useRoleGuard(['JUNIOR', 'ADMIN', 'HR'])
  const navigate = useNavigate()

  // The legend speaks of a SENIOR or a DROP: they get their own page, not a refusal.
  useEffect(() => {
    if (role === 'SENIOR' || role === 'DROP') void navigate({ to: '/profile', replace: true })
  }, [role, navigate])

  return denied || !user ? null : <LegendPage key={user.id} />
}

interface OpenForm {
  kind: LegendFormKind
  /** Every opening is a new form. */
  opening: number
  of: { projectId: string; legend: Legend | null }
}

function LegendPage() {
  const { project: wanted } = Route.useSearch()
  const navigate = useNavigate()
  const [form, setForm] = useState<OpenForm | null>(null)
  // The form that closes stays mounted, so its panel can leave the way it came.
  const [open, setOpen] = useState(false)

  const openForm = (projectId: string, legend: Legend | null) => (kind: LegendFormKind) => {
    setForm({ kind, opening: Date.now(), of: { projectId, legend } })
    setOpen(true)
  }
  const shared = { open, onClose: () => setOpen(false) }

  return (
    <>
      <MyProjectPage
        testId="legend-page"
        notice="project"
        title={<Trans>Легенда</Trans>}
        wanted={wanted}
        onPick={(project) => void navigate({ to: '/legend', search: { project }, replace: true })}
        formOpen={open}
      >
        {(project) => (
          <LegendContent
            key={project.id}
            projectId={project.id}
            formOpen={open}
            onOpen={(legend) => openForm(project.id, legend)}
          />
        )}
      </MyProjectPage>
      {form ? (
        form.kind === 'entry' ? (
          <LegendEntryForm key={form.opening} {...form.of} {...shared} />
        ) : (
          <LegendEditForm key={form.opening} kind={form.kind} {...form.of} {...shared} />
        )
      ) : null}
    </>
  )
}

function LegendContent({
  projectId,
  formOpen,
  onOpen,
}: {
  projectId: string
  formOpen: boolean
  onOpen: (legend: Legend | null) => (kind: LegendFormKind) => void
}) {
  const query = useLegend(projectId)
  const writer = useProjectWriter(projectId)
  return (
    <>
      {/* An open form says it itself. */}
      {formOpen ? null : <UnansweredWrite writer={writer} />}
      <Loaded
        query={query}
        testId="legend"
        failure={<Trans>Не вдалося завантажити легенду.</Trans>}
        skeleton={
          <div className="grid grid-cols-1 items-start gap-3 min-[90rem]:grid-cols-2">
            <div className={COLUMN}>
              <Skeleton className="h-56 w-full rounded-xl" />
              <Skeleton className="h-56 w-full rounded-xl" />
            </div>
            <Skeleton className="h-52 w-full rounded-xl" />
          </div>
        }
      >
        {(legend) => {
          const card = { legend, onOpen: query.refused ? undefined : onOpen(legend) }
          return (
            <div className="grid grid-cols-1 items-start gap-3 min-[90rem]:grid-cols-2">
              <div className={COLUMN}>
                <PersonaCard {...card} />
                <CoverCard {...card} />
              </div>
              <JournalCard {...card} />
            </div>
          )
        }}
      </Loaded>
    </>
  )
}
