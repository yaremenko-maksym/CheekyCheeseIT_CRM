import { Link } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { ChevronRight, SquareKanban } from 'lucide-react'
import type { Role } from '@crm/shared'
import { cn } from '@/lib/utils'
import { PROFILE_SECTIONS, sectionLabel, type ProfileSection } from './profile-sections'

const FOCUS =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
const SIDE_ROW =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'flex min-h-10 pointer-coarse:min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg px-3 text-left text-[15px] transition-colors hover:bg-accent/50'
const LIST_ROW =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'flex min-h-[52px] w-full cursor-pointer items-center gap-3 px-4 text-left text-base transition-colors hover:bg-accent/50 active:bg-accent'

/**
 * The sections of the record. At desktop a list beside the content with the current one marked; on
 * a phone and a tablet it closes the overview as «Розділи», a group of rows that open a section
 * (without the overview, which is the page they stand on).
 */
export function ProfileSectionNav({
  sections,
  active,
  target,
  boardOf,
  aside,
  onOpen,
}: {
  sections: readonly ProfileSection[]
  active: ProfileSection
  target: Role
  /** A SENIOR's id: his interview board stands last in the list. */
  boardOf?: string | undefined
  aside: boolean
  onOpen: (section: ProfileSection) => void
}) {
  const { t, i18n } = useLingui()
  const rows = aside ? sections : sections.filter((one) => one !== 'overview')
  if (rows.length === 0 && !boardOf) return null
  const row = cn(aside ? SIDE_ROW : LIST_ROW, FOCUS)
  const chevron = aside ? null : (
    <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
  )
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  const icon = 'size-[18px] shrink-0'

  return (
    <nav
      aria-label={t`Розділи профілю`}
      // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
      className={aside ? 'w-[200px] shrink-0' : undefined}
    >
      {!aside && (
        <h2 className="flex min-h-11 items-center text-xs leading-4 font-medium tracking-wide text-muted-foreground uppercase">
          <Trans>Розділи</Trans>
        </h2>
      )}
      <ul
        className={
          aside
            ? // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'space-y-0.5'
            : // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'divide-y divide-border overflow-hidden border-y border-border bg-card sm:rounded-xl sm:border-x'
        }
      >
        {rows.map((section) => {
          const Icon = PROFILE_SECTIONS[section].icon
          const current = aside && section === active
          return (
            <li key={section}>
              <button
                type="button"
                aria-current={current ? 'page' : undefined}
                data-section={section}
                onClick={() => onOpen(section)}
                className={cn(
                  row,
                  // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: layout only; happy-dom computes no layout
                  aside && (current ? 'bg-accent font-semibold' : 'text-muted-foreground'),
                )}
              >
                <Icon
                  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                  className={cn(icon, current ? 'text-primary' : 'text-muted-foreground')}
                  aria-hidden
                />
                <span className="min-w-0 flex-1">{i18n._(sectionLabel(section, target))}</span>
                {chevron}
              </button>
            </li>
          )
        })}
        {boardOf && (
          <li>
            <Link
              to="/interviews"
              search={{ seniorId: boardOf }}
              // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: layout only; happy-dom computes no layout
              className={cn(row, aside && 'text-muted-foreground')}
            >
              <SquareKanban
                // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                className={cn(icon, 'text-muted-foreground')}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <Trans>Дошка співбесід</Trans>
              </span>
              {chevron}
            </Link>
          </li>
        )}
      </ul>
    </nav>
  )
}
