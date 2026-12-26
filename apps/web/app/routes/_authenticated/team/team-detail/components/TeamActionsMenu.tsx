import { useRef } from 'react'
import { Archive, ArchiveRestore, MoreHorizontal, RefreshCw } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Role, TeamDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useUnarchiveEntity } from '@/hooks/use-archive'
import { activeMember } from '../roster'

// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const ITEM = 'min-h-11 lg:pointer-fine:min-h-9'

/**
 * «Інші дії» of a team. SECURITY-SENSITIVE: `canRotateSenior` is computed by the page from the role
 * and the team; the menu only offers, the API decides again. Nothing to offer: no menu.
 */
export function TeamActionsMenu({
  team,
  viewerRole,
  canRotateSenior,
  onRotateSenior,
  onArchive,
}: {
  team: TeamDto
  viewerRole: Role | undefined
  canRotateSenior: boolean
  onRotateSenior: () => void
  onArchive: () => void
}) {
  const { t } = useLingui()
  const isDropTeam = team.type === 'DROP'
  const senior = activeMember(team, 'SENIOR')
  const restore = useUnarchiveEntity('team', team.id, isDropTeam)

  // #1615 g3 (owner 2026-12-10): a MANAGER only ever opens his own team; the API scopes the write.
  const mayArchive = viewerRole === 'ADMIN' || viewerRole === 'MANAGER'
  const canArchive = mayArchive && !team.archivedAt
  // The API restores a team together with its active drop or senior; without one it only refuses.
  const canRestore =
    mayArchive && !!team.archivedAt && !!(isDropTeam ? activeMember(team, 'DROP') : senior)
  const trigger = useRef<HTMLButtonElement>(null)
  /** What was chosen opens a dialog: only when the menu is gone, or it takes the focus back. */
  const opens = useRef<(() => void) | null>(null)
  if (!canRotateSenior && !canArchive && !canRestore) return null

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          variant="ghost"
          size="icon"
          className="size-11 shrink-0"
          aria-label={t`Інші дії`}
          aria-busy={restore.isPending || undefined}
          data-testid="team-actions"
        >
          <MoreHorizontal aria-hidden className="size-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          trigger.current?.focus()
          opens.current?.()
          opens.current = null
        }}
      >
        {canRotateSenior ? (
          <DropdownMenuItem
            className={ITEM}
            data-testid="team-rotate-senior-button"
            onClick={() => (opens.current = onRotateSenior)}
          >
            <RefreshCw aria-hidden className="mr-2 size-4" />
            {senior ? <Trans>Змінити сеньйора</Trans> : <Trans>Призначити сеньйора</Trans>}
          </DropdownMenuItem>
        ) : null}
        {canArchive ? (
          <DropdownMenuItem
            // Stryker disable next-line StringLiteral: layout and colour only
            className={`${ITEM} text-destructive focus:text-destructive`}
            data-testid="team-archive-button"
            onClick={() => (opens.current = onArchive)}
          >
            <Archive aria-hidden className="mr-2 size-4" />
            <Trans>Архівувати</Trans>
          </DropdownMenuItem>
        ) : null}
        {canRestore ? (
          <DropdownMenuItem
            className={ITEM}
            data-testid="team-unarchive-button"
            disabled={restore.isPending}
            // `onSelect`, not `onClick`: Radix keeps it from a disabled item.
            onSelect={() => restore.mutate({})}
          >
            <ArchiveRestore aria-hidden className="mr-2 size-4" />
            <Trans>Відновити з архіву</Trans>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
