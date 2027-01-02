import { useAuth } from '@/context/auth'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useMediaQuery } from '@/hooks/use-media-query'

/** teams.md, «One layout for both routes»: from here the list stands beside the team. */
const TWO_PANES = '(min-width: 56.25rem)'
/** From here the panel stands beside the table; under it, over the table. */
const ROOM_TO_DOCK = '(min-width: 90rem)'

/** What holds the team: the whole page, the pane beside the list, the docked or the modal panel. */
export type TeamFrameKind = 'page' | 'pane' | 'panel' | 'modal'

export function useTeamFrame(): TeamFrameKind {
  const { user } = useAuth()
  const desktop = useDeviceClass() === 'desktop'
  const twoPanes = useMediaQuery(TWO_PANES)
  const docked = useMediaQuery(ROOM_TO_DOCK)
  if (!desktop) return twoPanes ? 'pane' : 'page'
  // They have one team, so there is no table for it to stand beside.
  if (user?.role === 'SENIOR' || user?.role === 'DROP') return 'page'
  return docked ? 'panel' : 'modal'
}
