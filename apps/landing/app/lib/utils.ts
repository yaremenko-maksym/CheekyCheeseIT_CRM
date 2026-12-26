import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Shared focus-visible ring for the marketing surface (landing-redesign.md §9
 * `.cc-focus-ring`) — links/buttons/inputs/burger all use the identical
 * pattern. Kept as a Tailwind utility string (not a global CSS class) so
 * `cn()` composition + `tailwind-merge` conflict-resolution keep working.
 */
export const focusRing =
  'focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-[3px] focus-visible:rounded-md'

/**
 * Text link of the marketing nav and footer (§M.2) — an `::after` hairline
 * that scales in from 0 on hover/focus-visible. One hover language for both.
 * Decorative no-op on touch (no `:hover` there).
 */
export const marketingLinkClass = cn(
  'relative text-[0.94rem] font-normal text-foreground/72 transition-colors duration-200 ease-out hover:text-foreground',
  'after:absolute after:-bottom-1 after:left-0 after:h-px after:w-full after:origin-left after:scale-x-0 after:bg-primary after:transition-transform after:duration-200 after:ease-out hover:after:scale-x-100 focus-visible:after:scale-x-100',
  focusRing,
)
