import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ProjectMemberDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { PendingButton } from './components/PendingButton'
import { TEAM_HEADING_ID } from './constants'
import { PersonPicker } from './components/PersonPicker'
import { ProjectConfirm } from './components/ProjectConfirm'
import { readProject, useProjectWriter } from './use-project-writer'

export interface UserForAdd {
  id: string
  displayName: string
  email: string
  role: string
  avatarUrl: string | null
  avatarDocumentId: string | null
  hasActiveProject: boolean
}

interface ProjectMemberDialogsProps {
  projectId: string
  /** Member awaiting remove confirmation; the confirm dialog is open while non-null. */
  removeMemberTarget: ProjectMemberDto | null
  onCloseRemoveMember: () => void
  addMemberOpen: boolean
  onCloseAddMember: () => void
  /** Candidates already filtered by the page (`availableToAdd`). */
  availableToAdd: UserForAdd[]
  /** Ids added during the current picker session; the page resets it when opening the picker. */
  addedMemberIds: Set<string>
  onMemberAdded: (userId: string) => void
}

/**
 * The question before a member leaves the team, and the list of people to add. A write without an
 * answer closes its dialog: the page says so above and holds the next write until a check.
 */
export function ProjectMemberDialogs({
  projectId,
  removeMemberTarget,
  onCloseRemoveMember,
  addMemberOpen,
  onCloseAddMember,
  availableToAdd,
  addedMemberIds,
  onMemberAdded,
}: ProjectMemberDialogsProps) {
  const { t } = useLingui()
  const writer = useProjectWriter(projectId)
  const [adding, setAdding] = useState<string | null>(null)

  const saved = (person: string, added: boolean) =>
    writer.saved(added ? t`Додано до складу: ${person}` : t`Прибрано зі складу: ${person}`)

  const inTeam = (userId: string) =>
    readProject(projectId).then((project) =>
      project.members.some((member) => member.userId === userId && member.leftAt === null),
    )

  const remove = async (userId: string, name: string) => {
    const result = await writer.send(
      () => api.delete(`/projects/${projectId}/members/${userId}`),
      () => inTeam(userId).then((still) => !still),
      t`Не вдалося прибрати зі складу. Спробуйте ще раз трохи пізніше.`,
    )
    if (result.kind === 'saved') saved(name, false)
    if (result.kind === 'saved' || result.kind === 'unknown') onCloseRemoveMember()
  }

  const add = async (userId: string, name: string) => {
    const result = await writer.send(
      () => {
        setAdding(userId)
        return api.post(`/projects/${projectId}/members`, { userId })
      },
      () => inTeam(userId),
      t`Не вдалося додати до складу. Спробуйте ще раз трохи пізніше.`,
    )
    // The mark belongs to the write that is on its way, not to a press it kept out.
    if (result.kind === 'blocked') return
    setAdding(null)
    if (result.kind === 'saved') {
      saved(name, true)
      onMemberAdded(userId)
    } else if (result.kind === 'unknown') onCloseAddMember()
  }

  return (
    <>
      <ProjectConfirm
        open={removeMemberTarget !== null}
        title={<Trans>Прибрати зі складу?</Trans>}
        description={
          <Trans>
            <span className="font-medium text-foreground">{removeMemberTarget?.displayName}</span>{' '}
            більше не буде у складі проєкту.
          </Trans>
        }
        act={<Trans>Прибрати</Trans>}
        destructive
        pending={writer.state === 'pending'}
        disabled={writer.blocked}
        testId="remove-member-dialog"
        leaveTo={TEAM_HEADING_ID}
        onBack={onCloseRemoveMember}
        onAct={() =>
          removeMemberTarget &&
          void remove(removeMemberTarget.userId, removeMemberTarget.displayName)
        }
      />
      <PersonPicker
        open={addMemberOpen}
        title={<Trans>Додати до складу</Trans>}
        description={<Trans>Вибір співробітників для додавання до складу проєкту.</Trans>}
        empty={<Trans>Немає кого додати</Trans>}
        testId="add-member-dialog"
        people={availableToAdd}
        roleOf={(person) => person.role}
        onClose={onCloseAddMember}
        action={(person) => {
          const added = addedMemberIds.has(person.id)
          return (
            <PendingButton
              variant={
                added
                  ? 'outline'
                  : // Stryker disable next-line StringLiteral: it is also what the button falls back to
                    'default'
              }
              pending={adding === person.id}
              blocked={added || writer.blocked}
              // The list is still on the screen for a moment after it is closed.
              onClick={() => addMemberOpen && void add(person.id, person.displayName)}
              aria-label={
                added
                  ? t`Додано до складу: ${person.displayName}`
                  : t`Додати до складу: ${person.displayName}`
              }
            >
              {added ? t`Додано` : t`Додати`}
            </PendingButton>
          )
        }}
      />
    </>
  )
}
