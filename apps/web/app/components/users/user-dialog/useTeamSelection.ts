import { useEffect, useRef, useState } from 'react'
import type { TeamDto, UserProfileDto } from '@crm/shared'

/** The edited senior's team as the server has it — the base for edit change-detection. */
export type SeededTeamSnapshot = { hrIds: string[] }

// Team ids are distinct lowercase UUIDs: localeCompare orders them as the API's "lowest id" does.
// Stryker disable next-line EqualityOperator: `<= 0` is equivalent, two distinct teams never share an id.
const isLowerId = (a: TeamDto, b: TeamDto) => a.id.localeCompare(b.id) < 0

/**
 * Mirrors `seniorEditTeamId` (apps/api/src/users/team-lookup.util.ts), the team a SENIOR edit
 * writes to: a regular team before a drop team, a live team before an archived one, then the
 * lowest id. Seeding from any other team would show (and re-send) another team's HRs.
 * `teams` holds live and archived teams (`/teams?archived=all` in useUserDialogData).
 */
function seniorEditTeam(teams: TeamDto[], seniorId: string): TeamDto | undefined {
  const rank = (t: TeamDto) => (t.type === 'DROP' ? 2 : 0) + (t.archivedAt ? 1 : 0)
  return teams
    .filter((t) => t.members.some((m) => m.userId === seniorId && m.role === 'SENIOR' && !m.leftAt))
    .reduce<TeamDto | undefined>(
      (best, t) =>
        !best || rank(t) < rank(best) || (rank(t) === rank(best) && isLowerId(t, best)) ? t : best,
      undefined,
    )
}

type UseTeamSelectionArgs = {
  editingUser: UserProfileDto | null
  allTeams: TeamDto[] | undefined
  hrUsers: UserProfileDto[]
  isCreate: boolean
  isEdit: boolean
  open: boolean
}

/**
 * The HRs picked in the form and what seeds them: the only HR there is (create), or the team a
 * SENIOR edit writes to (edit).
 */
export function useTeamSelection({
  editingUser,
  allTeams,
  hrUsers,
  isCreate,
  isEdit,
  open,
}: UseTeamSelectionArgs) {
  // SENIOR-only team controls (HR multiselect)
  const [selectedHrIds, setSelectedHrIds] = useState<string[]>([])

  // Server snapshot of the seeded team; null until an edit has seeded (teams loading, create).
  const seededTeamRef = useRef<SeededTeamSnapshot | null>(null)
  /** The person changed the list since it was seeded: a later answer must not run over it. */
  const picked = useRef(false)

  /**
   * Senior's team is the team a SENIOR edit writes to (`seniorEditTeam`, active SENIOR member).
   * Existing HR in that team (with leftAt=NULL) seed selections.
   */
  useEffect(() => {
    if (picked.current) return
    if (isEdit && editingUser && editingUser.role === 'SENIOR' && allTeams) {
      const seniorsTeam = seniorEditTeam(allTeams, editingUser.id)
      const activeHrIds = seniorsTeam
        ? seniorsTeam.members.filter((m) => m.role === 'HR' && !m.leftAt).map((m) => m.userId)
        : []
      seededTeamRef.current = { hrIds: activeHrIds }
      setSelectedHrIds(activeHrIds)
    } else if (isCreate && open) {
      seededTeamRef.current = null
      // For CREATE: defaults — pre-select if only one option exists
      const initial = hrUsers.length === 1 && hrUsers[0] ? [hrUsers[0].id] : []
      setSelectedHrIds(initial)
    } else {
      // Not seeded for this user (teams still loading / not a SENIOR): a stale snapshot would
      // judge this user's HR change against another senior's team.
      seededTeamRef.current = null
    }
  }, [allTeams, editingUser?.id, hrUsers.length, isEdit, isCreate, open])

  return {
    selectedHrIds,
    pickHrIds: (hrIds: string[]) => {
      picked.current = true
      setSelectedHrIds(hrIds)
    },
    /** The server has this list now: the next change is judged against it, the next answer seeds. */
    hrIdsSaved: (hrIds: string[]) => {
      picked.current = false
      if (seededTeamRef.current) seededTeamRef.current = { hrIds }
    },
    seededTeamRef,
  }
}
