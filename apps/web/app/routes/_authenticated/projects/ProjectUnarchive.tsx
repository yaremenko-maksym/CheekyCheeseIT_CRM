import { ArchiveRestore } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import { CascadeUnarchiveModal } from '@/components/archive/CascadeUnarchiveModal'
import {
  cascadeEntitiesOf,
  useUnarchiveEntity,
  type UnarchiveCascadeEntity,
} from '@/hooks/use-archive'

/**
 * Header-level Unarchive button replacing AdminActionsMenu's unarchive flow.
 * Handles the 409-cascade response by lifting the entities to the parent.
 */
export function ProjectUnarchiveHeaderButton({
  projectId,
  projectName: _projectName,
  onCascadeRequired,
}: {
  projectId: string
  projectName: string
  onCascadeRequired: (entities: UnarchiveCascadeEntity[]) => void
}) {
  const unarchive = useUnarchiveEntity('project', projectId)
  const handleClick = () =>
    unarchive.mutate(
      {},
      {
        onError: (err) => {
          const entities = cascadeEntitiesOf(err)
          if (entities) onCascadeRequired(entities)
        },
      },
    )
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={handleClick}
      disabled={unarchive.isPending}
      className="gap-1.5"
      data-testid="project-unarchive-button"
    >
      <ArchiveRestore className="h-3.5 w-3.5" />
      <Trans>Відновити</Trans>
    </Button>
  )
}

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
  const unarchive = useUnarchiveEntity('project', projectId)
  return (
    <CascadeUnarchiveModal
      projectName={projectName}
      entities={entities}
      isPending={unarchive.isPending}
      onConfirm={() => unarchive.mutate({ cascade: true }, { onSuccess: onClose })}
      onCancel={onClose}
    />
  )
}
