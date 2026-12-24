import { useRef, useState } from 'react'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { useArchiveImpact } from '@/hooks/use-archive'
import { api } from '@/lib/axios'
import { extractBackendMessage } from '@/lib/axios-utils'
import { ProjectConfirm } from './components/ProjectConfirm'
import { readProject, useProjectWriter } from './use-project-writer'

/**
 * The question before a project goes to the archive: what it takes along, and the typed name of the
 * project. Mounted only while it is open, so every opening counts and asks again.
 */
export function ProjectArchiveDialog({
  projectId,
  projectName,
  onClose,
}: {
  projectId: string
  projectName: string
  onClose: () => void
}) {
  const { t } = useLingui()
  const writer = useProjectWriter(projectId)
  const impact = useArchiveImpact('project', projectId)
  const nameField = useRef<HTMLInputElement>(null)
  const [typed, setTyped] = useState('')
  const matches = typed.trim() === projectName.trim()

  const archive = async () => {
    const result = await writer.send(
      () => api.delete(`/projects/${projectId}`),
      () => readProject(projectId).then((project) => Boolean(project.archivedAt)),
      t`Не вдалося заархівувати. Спробуйте ще раз`,
    )
    if (result.kind === 'saved') writer.saved(t`Проєкт заархівовано`)
    if (result.kind === 'saved' || result.kind === 'unknown') onClose()
  }

  // A refused reload leaves the old count in the cache: it is not what would happen now.
  const known = impact.isError ? undefined : impact.data
  const juniors = known?.type === 'project' ? known.activeMembersCount : null

  return (
    <ProjectConfirm
      open
      title={<Trans>Архівувати проєкт</Trans>}
      description={
        <Trans>
          Сеньйор і команда в архів не підуть. Фінансова історія (транзакції, рахунки) залишається
          доступною.
        </Trans>
      }
      act={<Trans>Архівувати</Trans>}
      destructive
      pending={writer.state === 'pending'}
      disabled={!matches || juniors === null || writer.blocked}
      focus={nameField}
      testId="project-archive-dialog"
      actTestId="archive-confirm-submit"
      onBack={onClose}
      onAct={impact.isError ? undefined : () => void archive()}
    >
      <div className="space-y-4 px-0.5 pb-0.5 text-[15px] leading-5">
        <div data-testid="archive-impact" className="min-h-11">
          {juniors !== null ? (
            <p>
              <Trans>
                Проєкт піде в архів, від нього буде відв’язано{' '}
                <Plural
                  value={juniors}
                  one="# активного джуніора"
                  few="# активних джуніорів"
                  many="# активних джуніорів"
                  other="# активного джуніора"
                />
                .
              </Trans>
            </p>
          ) : impact.isFetching ? (
            <Skeleton className="h-10 w-full" />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p>
                {extractBackendMessage(impact.error) ??
                  t`Не вдалося порахувати, скількох джуніорів буде відв’язано.`}
              </p>
              <Button
                type="button"
                variant="outline"
                className="h-11 lg:pointer-fine:h-9"
                onClick={() => void impact.refetch()}
              >
                <Trans>Спробувати ще раз</Trans>
              </Button>
            </div>
          )}
        </div>
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6">
          <dt className="text-muted-foreground">
            <Trans>Проєкт</Trans>
          </dt>
          <dd className="wrap-anywhere">{projectName}</dd>
        </dl>
        <div className="space-y-1.5">
          <Label htmlFor="archive-confirm-name">
            <Trans>Для підтвердження введіть назву проєкту</Trans>
          </Label>
          <Input
            ref={nameField}
            id="archive-confirm-name"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            className="h-11"
            data-testid="archive-confirm-input"
          />
        </div>
      </div>
    </ProjectConfirm>
  )
}
