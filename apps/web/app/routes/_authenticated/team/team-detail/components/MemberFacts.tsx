import { EmailText } from '@/components/user-profile/RecordSection'
import { Badge } from '@/components/ui/badge'
import { RoleChips } from '@/components/users/RoleChips'
import { hasRealPhone } from '@/lib/format-phone'
import { safeTelegramHref, tgDisplay } from '@/lib/tg-url'
import { cn } from '@/lib/utils'
import type { TeamMember } from '../roster'

/** Under the name, on its track. The grey rows use both, so they are as high as the real ones. */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
export const FACTS = 'pr-4 pb-3 pl-[60px] text-[13px] leading-[18px] text-muted-foreground'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
export const FACT_LINE = 'flex min-h-[18px] items-center pointer-coarse:min-h-11'
const LINK = cn(
  FACT_LINE,
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'w-fit max-w-full rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
)

/**
 * For a viewer who cannot open this profile: the row is the only place where they find what the
 * member works with and how to write or call them. What is not known has no line.
 */
export function MemberFacts({ member }: { member: TeamMember }) {
  const { email, phone, role, technicalRoles, techStack } = member
  const telegram = member.telegram ? tgDisplay(member.telegram) : null
  const telegramHref = telegram ? safeTelegramHref(telegram) : undefined
  return (
    // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
    <div className={cn(FACTS, '[overflow-wrap:anywhere]')}>
      {role === 'SENIOR' ? (
        <RoleChips roles={technicalRoles} limit={3} className="py-1" />
      ) : techStack?.length ? (
        <ul data-testid="member-stack" className="flex flex-wrap gap-1 py-1">
          {techStack.map((one) => (
            <li key={one} className="max-w-full">
              <Badge
                variant="outline"
                className="max-w-full rounded-md px-1.5 py-0 text-xs font-normal leading-snug [overflow-wrap:anywhere]"
              >
                {one}
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {email ? (
        <a href={`mailto:${email}`} aria-label={email} className={LINK}>
          <span className="min-w-0">
            <EmailText>{email}</EmailText>
          </span>
        </a>
      ) : null}
      {telegramHref ? (
        <a href={telegramHref} target="_blank" rel="noopener noreferrer" className={LINK}>
          <span className="min-w-0">{telegram}</span>
        </a>
      ) : telegram ? (
        <p>{telegram}</p>
      ) : null}
      {hasRealPhone(phone) ? (
        <a
          href={`tel:${phone}`}
          // Stryker disable next-line StringLiteral: look only, the width of the digits
          className={cn(LINK, 'tabular-nums')}
        >
          <span className="min-w-0">{phone}</span>
        </a>
      ) : null}
    </div>
  )
}
