import { useRef } from 'react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { ArchiveRestore, User, Users } from 'lucide-react'
import { cascadeEntitiesOf, type UnarchiveCascadeEntity } from '@/hooks/use-archive'
import { useFocusOnLeave } from '@/hooks/use-focus-on-leave'
import { api } from '@/lib/axios'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { PROJECT_HEADING_ID } from './constants'
import { PendingButton } from './components/PendingButton'
import { ProjectConfirm } from './components/ProjectConfirm'
import { readProject, useProjectWriter } from './use-project-writer'

const ENTITY_LABEL_MESSAGES: Record<UnarchiveCascadeEntity['type'], MessageDescriptor> = {
  user: msg`Користувач (сеньйор)`,
  team: msg`Команда`,
}

const ENTITY_ICON = { user: User, team: Users }

function useUnarchive(projectId: string) {
  const { t } = useLingui()
  const writer = useProjectWriter(projectId)
  return {
    writer,
    unarchive: (query: '' | '?cascade=true') =>
      writer.send(
        () => api.post(`/projects/${projectId}/unarchive${query}`),
        () => readProject(projectId).then((project) => !project.archivedAt),
        // This one refusal is a question, and the caller asks it.
        (error) =>
          cascadeEntitiesOf(error)
            ? null
            : getApiErrorMessage(error, t`Не вдалося відновити. Спробуйте ще раз`),
      ),
  }
}

/** «Відновити» of an archived project; a project whose senior is archived too asks for a cascade. */
export function ProjectUnarchiveHeaderButton({
  projectId,
  onCascadeRequired,
}: {
  projectId: string
  onCascadeRequired: (entities: UnarchiveCascadeEntity[]) => void
}) {
  const { t } = useLingui()
  const { writer, unarchive } = useUnarchive(projectId)
  const place = useRef<HTMLDivElement>(null)
  useFocusOnLeave(place, PROJECT_HEADING_ID)
  /** The button stays until the project is read again, and it has nothing more to restore. */
  const done = useRef(false)
  const press = async () => {
    if (done.current) return
    const result = await unarchive('')
    if (result.kind === 'saved') {
      done.current = true
      writer.saved(t`Проєкт відновлено`)
    }
    const entities = result.kind === 'refused' ? cascadeEntitiesOf(result.error) : undefined
    if (entities) onCascadeRequired(entities)
  }
  return (
    <div ref={place}>
      <PendingButton
        variant="outline"
        pending={writer.state === 'pending'}
        blocked={writer.blocked}
        onClick={() => void press()}
        data-testid="project-unarchive-button"
      >
        <ArchiveRestore aria-hidden className="size-4" />
        <Trans>Відновити</Trans>
      </PendingButton>
    </div>
  )
}

/** The senior and the team that have to come back together with the project. */
export function ProjectCascadeUnarchiveModal({
  projectId,
  projectName,
  entities,
  onClose,
}: {
  projectId: string
  projectName: string
  entities: UnarchiveCascadeEntity[]
  onClose: () => void
}) {
  const { t, i18n } = useLingui()
  const { writer, unarchive } = useUnarchive(projectId)
  const confirm = async () => {
    const result = await unarchive('?cascade=true')
    if (result.kind === 'saved') {
      writer.saved(t`Відновлено: проєкт, сеньйор, команда`)
    }
    if (result.kind === 'saved' || result.kind === 'unknown') onClose()
  }
  return (
    <ProjectConfirm
      open
      title={<Trans>Відновити пов’язане</Trans>}
      description={
        <Trans>
          Для відновлення проєкту <strong className="text-foreground">{projectName}</strong>{' '}
          потрібно також відновити пару:
        </Trans>
      }
      act={<Trans>Відновити все</Trans>}
      pending={writer.state === 'pending'}
      disabled={writer.blocked}
      testId="cascade-unarchive-dialog"
      actTestId="cascade-unarchive-confirm"
      onBack={onClose}
      onAct={() => void confirm()}
    >
      <ul className="divide-y divide-border rounded-xl border border-border px-3">
        {entities.map((entity) => {
          const Icon = ENTITY_ICON[entity.type]
          return (
            <li
              key={entity.id}
              className="flex items-center gap-3 py-2"
              data-testid={`cascade-entity-${entity.type}`}
            >
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <p className="text-[13px] leading-[18px] text-muted-foreground">
                  {i18n._(ENTITY_LABEL_MESSAGES[entity.type])}
                </p>
                <p className="text-[15px] leading-5 wrap-anywhere">{entity.name}</p>
              </div>
            </li>
          )
        })}
      </ul>
      <p className="pt-3 text-[13px] leading-[18px] text-muted-foreground">
        <Trans>HR команди лишаються в її складі, додавати їх заново не потрібно.</Trans>
      </p>
    </ProjectConfirm>
  )
}
