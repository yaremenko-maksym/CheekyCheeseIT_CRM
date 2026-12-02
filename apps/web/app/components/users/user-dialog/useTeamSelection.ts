import { useEffect, useRef, useState } from 'react'
import type { TeamDto, UserProfileDto } from '@crm/shared'

/** The slice of the TanStack form this hook writes to. */
type TeamChannelForm = {
  setFieldValue: (field: 'teamTelegramChannel', value: string) => void
}

/** The edited senior's team as the server has it — the base for edit change-detection. */
export type SeededTeamSnapshot = { hrIds: string[]; telegramChannel: string | null }

// Team ids are distinct lowercase UUIDs: localeCompare orders them as the API's "lowest id" does.
// Stryker disable next-line EqualityOperator: `<= 0` is equivalent, two distinct teams never share an id.
const isLowerId = (a: TeamDto, b: TeamDto) => a.id.localeCompare(b.id) < 0

/**
 * Mirrors `seniorEditTeamId` (apps/api/src/users/team-lookup.util.ts), the team a SENIOR edit
 * writes to: a regular team before a drop team, a live team before an archived one, then the
 * lowest id. Seeding from any other team would show (and re-send) another team's HRs and channel.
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

/**
 * The team channel a SENIOR edit seeds from `/teams` ('' until the teams load). UserDialog puts it
 * into BOTH `useForm`'s defaultValues and its `form.reset`: `useForm` re-applies its defaults on any
 * render of an untouched form whose defaults differ from the reset values (QA-M-1, #1571), so the two
 * must agree or a re-render blanks the seeded channel and an untouched save sends `null`.
 */
export function seededTeamChannel(
  isEdit: boolean,
  editingUser: UserProfileDto | null,
  allTeams: TeamDto[] | undefined,
): string {
  if (!isEdit || editingUser?.role !== 'SENIOR' || !allTeams) return ''
  return seniorEditTeam(allTeams, editingUser.id)?.telegramChannel ?? ''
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
 * SENIOR/DROP team controls for UserDialog: the HR multiselect
 * selection state, the inline HR error, the stale-closure refs read by the
 * parent's onSubmit, and the effect that seeds all of it (create defaults /
 * edit-from-active-team).
 */
export function useTeamSelection(
  form: TeamChannelForm,
  { editingUser, allTeams, hrUsers, isCreate, isEdit, open }: UseTeamSelectionArgs,
) {
  // SENIOR-only team controls (HR multiselect)
  const [selectedHrIds, setSelectedHrIds] = useState<string[]>([])
  // Drop role - phase 1 fix (AC6): inline validation error shown under the
  // HR multiselect. Set when submit fails the «HR ≥ 1» guard; cleared as
  // soon as the user adds an HR (handled via `handleHrChange` below) so the
  // red error message doesn't linger after the user fixed the issue.
  const [hrError, setHrError] = useState<string | undefined>(undefined)
  // Wrapping setter so we clear the error optimistically when the user
  // edits the selection — matches `touched` semantics in TanStack Form.
  const handleHrChange = (next: string[]) => {
    setSelectedHrIds(next)
    if (hrError && next.length > 0) setHrError(undefined)
  }

  // Refs to avoid stale-closure in onSubmit
  const selectedHrIdsRef = useRef(selectedHrIds)
  useEffect(() => {
    selectedHrIdsRef.current = selectedHrIds
  }, [selectedHrIds])

  // Server snapshot of the seeded team; null until an edit has seeded (teams loading, create).
  const seededTeamRef = useRef<SeededTeamSnapshot | null>(null)

  /**
   * Senior's team is the team a SENIOR edit writes to (`seniorEditTeam`, active SENIOR member).
   * Existing HR in that team (with leftAt=NULL) seed selections.
   * Also seeds `teamTelegramChannel` from the team row (ut-17).
   */
  useEffect(() => {
    if (isEdit && editingUser && editingUser.role === 'SENIOR' && allTeams) {
      const seniorsTeam = seniorEditTeam(allTeams, editingUser.id)
      const activeHrIds = seniorsTeam
        ? seniorsTeam.members.filter((m) => m.role === 'HR' && !m.leftAt).map((m) => m.userId)
        : []
      const telegramChannel = seniorsTeam?.telegramChannel || null
      seededTeamRef.current = { hrIds: activeHrIds, telegramChannel }
      setSelectedHrIds(activeHrIds)
      form.setFieldValue('teamTelegramChannel', telegramChannel ?? '')
    } else if (isCreate && open) {
      seededTeamRef.current = null
      // For CREATE: defaults — pre-select if only one option exists
      const initial = hrUsers.length === 1 && hrUsers[0] ? [hrUsers[0].id] : []
      setSelectedHrIds(initial)
    } else {
      // Not seeded for this user (teams still loading / not a SENIOR): a stale snapshot would
      // leak another user's channel into UserDialog's form.reset.
      seededTeamRef.current = null
    }
    // form is stable but we intentionally exclude it from deps — re-running on
    // every form-state change would clobber edits in progress.
  }, [allTeams, editingUser?.id, hrUsers.length, isEdit, isCreate, open])

  return {
    selectedHrIds,
    hrError,
    setHrError,
    handleHrChange,
    selectedHrIdsRef,
    seededTeamRef,
  }
}
