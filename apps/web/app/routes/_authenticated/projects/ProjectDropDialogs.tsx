import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { api } from '@/lib/axios'
import { PendingButton } from './components/PendingButton'
import { TEAM_HEADING_ID } from './constants'
import { PersonPicker, type PickerPerson } from './components/PersonPicker'
import { ProjectConfirm } from './components/ProjectConfirm'
import { readProject, useProjectWriter } from './use-project-writer'

interface ProjectDropDialogsProps {
  projectId: string
  /** Display name of the currently attached drop (null/undefined when masked or absent). */
  currentDropDisplayName: string | null | undefined
  dropCandidates: PickerPerson[]
  dropPickerOpen: boolean
  onCloseDropPicker: () => void
  detachDropConfirmOpen: boolean
  onCloseDetachDropConfirm: () => void
}

/**
 * The list of drops to attach and the question before the drop is detached. The `canManageDrop` gate
 * stays on the page's buttons.
 */
export function ProjectDropDialogs({
  projectId,
  currentDropDisplayName,
  dropCandidates,
  dropPickerOpen,
  onCloseDropPicker,
  detachDropConfirmOpen,
  onCloseDetachDropConfirm,
}: ProjectDropDialogsProps) {
  const { t, i18n } = useLingui()
  const writer = useProjectWriter(projectId)
  const [attaching, setAttaching] = useState<string | null>(null)

  const setDrop = async (dropId: string | null) => {
    const result = await writer.send(
      () => {
        setAttaching(dropId)
        return api.patch(`/projects/${projectId}`, { dropId })
      },
      () => readProject(projectId).then((project) => project.dropId === dropId),
      t`Не вдалося змінити дропа`,
    )
    // The mark belongs to the write that is on its way, not to a press it kept out.
    if (result.kind === 'blocked') return
    setAttaching(null)
    if (result.kind === 'saved') writer.saved(dropId ? t`Дропа прив’язано` : t`Дропа відв’язано`)
    if (result.kind === 'saved' || result.kind === 'unknown') {
      onCloseDropPicker()
      onCloseDetachDropConfirm()
    }
  }

  return (
    <>
      <PersonPicker
        open={dropPickerOpen}
        title={<Trans>Прив’язати дропа</Trans>}
        description={<Trans>Вибір дропа для проєкту</Trans>}
        empty={<Trans>Немає доступних дропів</Trans>}
        testId="attach-drop-dialog"
        people={dropCandidates}
        roleOf={() => 'DROP'}
        onClose={onCloseDropPicker}
        action={(person) => (
          <PendingButton
            pending={attaching === person.id}
            blocked={writer.blocked}
            // The list is still on the screen for a moment after the choice.
            onClick={() => dropPickerOpen && void setDrop(person.id)}
            aria-label={t`Призначити ${person.displayName} дропом`}
            data-testid={`assign-drop-btn-${person.id}`}
          >
            {t`Призначити`}
          </PendingButton>
        )}
      />
      <ProjectConfirm
        open={detachDropConfirmOpen}
        title={<Trans>Відв’язати дропа?</Trans>}
        description={
          <Trans>
            <span className="font-medium text-foreground">
              {currentDropDisplayName ?? i18n._(ROLE_LABEL_MESSAGES.DROP)}
            </span>
            : доступ до проєкту буде припинено. Гроші за проєктом більше не йтимуть через ці
            реквізити.
          </Trans>
        }
        act={<Trans>Відв’язати</Trans>}
        destructive
        pending={writer.state === 'pending'}
        disabled={writer.blocked}
        testId="detach-drop-dialog"
        leaveTo={TEAM_HEADING_ID}
        actTestId="detach-drop-confirm-btn"
        onBack={onCloseDetachDropConfirm}
        onAct={() => void setDrop(null)}
      />
    </>
  )
}
