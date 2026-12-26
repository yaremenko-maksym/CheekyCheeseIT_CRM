import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { Role } from '@crm/shared'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { useChangeGuard } from '@/hooks/use-press-guard'
import { getInitialsBySpaceSplit } from '@/lib/initials'
import { ROLE_VARIANT } from '../constants'

export interface PickerPerson {
  id: string
  displayName: string
  email: string
  avatarUrl: string | null
}

/** Who is chosen leaves the list, and somebody else comes under the finger. */
function People({ ids, children }: { ids: string; children: ReactNode }) {
  return (
    <ul {...useChangeGuard(ids, true)} className="divide-y divide-border">
      {children}
    </ul>
  )
}

/** A list of people with one action each: whom to add to the team, whom to make the drop. */
export function PersonPicker<P extends PickerPerson>({
  open,
  title,
  description,
  empty,
  testId,
  people,
  roleOf,
  action,
  onClose,
}: {
  open: boolean
  title: ReactNode
  description: ReactNode
  empty: ReactNode
  testId: string
  people: readonly P[]
  roleOf: (person: P) => string
  action: (person: P) => ReactNode
  onClose: () => void
}) {
  const { i18n } = useLingui()
  return (
    <ResponsiveSheet
      open={open}
      // A sheet without a trigger only ever asks to close.
      onOpenChange={onClose}
      side="center"
      title={title}
      description={<span className="sr-only">{description}</span>}
    >
      <div data-testid={testId}>
        {people.length === 0 ? (
          <p className="py-2 text-[15px] leading-5 text-muted-foreground">{empty}</p>
        ) : (
          <People ids={people.map((person) => person.id).join()}>
            {people.map((person) => {
              const role = roleOf(person)
              return (
                <li
                  key={person.id}
                  className="grid grid-cols-[2rem_minmax(0,1fr)_max-content] items-center gap-x-3 py-2"
                >
                  <Avatar className="size-8">
                    {person.avatarUrl ? <AvatarImage src={person.avatarUrl} alt="" /> : null}
                    <AvatarFallback className="text-[11px]">
                      {getInitialsBySpaceSplit(person.displayName)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0">
                    <p className="text-[15px] font-medium leading-5 wrap-anywhere">
                      {person.displayName}
                    </p>
                    <p className="text-[13px] leading-[18px] text-muted-foreground wrap-anywhere">
                      {person.email}
                    </p>
                    <Badge variant={ROLE_VARIANT[role] ?? 'junior'} className="mt-1">
                      {i18n._(ROLE_LABEL_MESSAGES[role as Role])}
                    </Badge>
                  </div>
                  {action(person)}
                </li>
              )
            })}
          </People>
        )}
      </div>
    </ResponsiveSheet>
  )
}
