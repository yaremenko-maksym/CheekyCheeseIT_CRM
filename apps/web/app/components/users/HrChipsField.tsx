import { defaultFilter } from 'cmdk'
import { Plus, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { UserProfileDto } from '@crm/shared'
import { Trans, useLingui } from '@lingui/react/macro'
import { useDoublePress } from '@/hooks/use-double-press'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { getInitials } from './constants'
import { Field } from './section'

/** `email` and `avatarUrl` are absent for a SENIOR reader (`GET /teams/hr-options`). */
type HrOption = Pick<UserProfileDto, 'id' | 'displayName'> &
  Partial<Pick<UserProfileDto, 'email' | 'avatarUrl'>>

/**
 * ut-16: HR multiselect rendered as removable chips + a searchable "Add HR"
 * popover. Each chip shows avatar + name + remove (×). When only one HR
 * exists in the system the chip is auto-selected, non-removable, and shows
 * a tooltip explaining why.
 *
 * Extracted from `UserDialog.tsx` to keep the dialog file under ~1300 lines
 * (Reviewer round 4 nit). Public props + all `data-testid` attributes are
 * preserved for E2E selectors.
 */
export function HrChipsField({
  hrUsers,
  selectedIds,
  onChange,
  required,
  onlyHr,
  error,
  emptyStateText,
}: {
  hrUsers: HrOption[]
  selectedIds: string[]
  onChange: (next: string[]) => void
  required: boolean
  onlyHr: boolean
  /**
   * Inline validation error (e.g. «Выберите минимум одного HR»). Rendered
   * through the same `<Field />` slot used by all other form rows so the
   * message lands directly under the label, in destructive colour, with
   * the label itself turning red. Empty/undefined → field renders the
   * usual placeholder layout.
   */
  error?: string | undefined
  /**
   * COPY-M-10 (PR #718 round D): this component has two readers with
   * different privileges — an ADMIN (via `UserDialog`, can create HR
   * directly) and a SENIOR (via `RejoinTeamDialog`, cannot create anyone).
   * The default text below assumes the ADMIN reader; SENIOR-facing call
   * sites MUST override it with the "ask an admin" phrasing instead of
   * telling a SENIOR to do something they have no permission for.
   */
  emptyStateText?: React.ReactNode
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  // The next chip comes under the finger that removed one.
  const removals = useDoublePress()

  const selected = useMemo(
    () =>
      selectedIds.map((id) => hrUsers.find((u) => u.id === id)).filter((u): u is HrOption => !!u),
    [selectedIds, hrUsers],
  )
  const available = useMemo(
    () => hrUsers.filter((u) => !selectedIds.includes(u.id)),
    [hrUsers, selectedIds],
  )

  if (hrUsers.length === 0) {
    return (
      <Field label="HR" required={required} error={error}>
        <p className="text-xs text-muted-foreground italic">
          {emptyStateText ?? <Trans>HR ще немає. Спершу додайте HR</Trans>}
        </p>
      </Field>
    )
  }

  return (
    <Field
      label={selected.length > 0 ? t`HR (обрано: ${selected.length})` : 'HR'}
      required={required}
      error={error}
    >
      <div className="space-y-2" data-testid="user-dialog-hr-multiselect">
        <div className="flex min-h-7 flex-wrap items-center gap-1.5">
          {selected.length === 0 ? (
            <p className="text-xs text-muted-foreground italic">
              <Trans>Нікого не обрано</Trans>
            </p>
          ) : (
            selected.map((u) => {
              const locked = onlyHr
              return (
                <TooltipProvider key={u.id} delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        className={cn(
                          'group inline-flex items-center gap-1.5 rounded-full bg-secondary py-0.5 pl-0.5 pr-2 text-sm',
                          locked &&
                            'cursor-default focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50',
                        )}
                        // Not a tab stop: `RetryButton` puts the focus here, the field has no button then.
                        tabIndex={locked ? -1 : undefined}
                        data-testid={`user-dialog-hr-chip-${u.id}`}
                      >
                        <Avatar aria-hidden className="h-6 w-6">
                          {u.avatarUrl ? (
                            <AvatarImage src={u.avatarUrl} alt={u.displayName} />
                          ) : null}
                          <AvatarFallback className="text-[10px]">
                            {getInitials(u.displayName)}
                          </AvatarFallback>
                        </Avatar>
                        <span className="leading-none">{u.displayName}</span>
                        {!locked ? (
                          <button
                            type="button"
                            onClick={() => {
                              if (removals.tooSoon()) return
                              removals.changed()
                              onChange(selectedIds.filter((id) => id !== u.id))
                            }}
                            aria-label={t`Прибрати ${u.displayName}`}
                            className="relative ml-0.5 rounded-full p-0.5 text-muted-foreground after:absolute after:-inset-3 lg:pointer-fine:after:inset-0 transition-colors hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
                            data-testid={`user-dialog-hr-remove-${u.id}`}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </span>
                    </TooltipTrigger>
                    {locked ? (
                      <TooltipContent>
                        <Trans>Єдиний HR у системі</Trans>
                      </TooltipContent>
                    ) : null}
                  </Tooltip>
                </TooltipProvider>
              )
            })
          )}
        </div>

        {available.length > 0 ? (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-11 gap-1 text-xs lg:pointer-fine:h-7"
                // The first control of the field: a refused step puts the focus here.
                aria-invalid={error ? true : undefined}
                data-testid="user-dialog-hr-add-trigger"
              >
                <Plus className="h-3.5 w-3.5" /> <Trans>Додати HR</Trans>
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-72 p-0" align="start">
              {/* The item value is the uuid: match the keywords only, or hex letters find the wrong person. */}
              <Command
                // Stryker disable next-line ArrayDeclaration: every item below passes its keywords, so the default never runs.
                filter={(_id, search, keywords = []) => defaultFilter(keywords.join(' '), search)}
              >
                <CommandInput
                  placeholder={
                    available.some((u) => u.email) ? t`Пошук за ім’ям або email` : t`Пошук за ім’ям`
                  }
                />
                <CommandList>
                  <CommandEmpty>
                    <Trans>Нічого не знайдено</Trans>
                  </CommandEmpty>
                  <CommandGroup>
                    {available.map((u) => (
                      <CommandItem
                        key={u.id}
                        value={u.id}
                        keywords={u.email ? [u.displayName, u.email] : [u.displayName]}
                        onSelect={() => {
                          // The closing list draws the next person under the same finger.
                          if (!open) return
                          onChange([...selectedIds, u.id])
                          setOpen(false)
                        }}
                        data-testid={`user-dialog-hr-option-${u.id}`}
                      >
                        <Avatar aria-hidden className="h-6 w-6">
                          {u.avatarUrl ? (
                            <AvatarImage src={u.avatarUrl} alt={u.displayName} />
                          ) : null}
                          <AvatarFallback className="text-[10px]">
                            {getInitials(u.displayName)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="flex flex-col">
                          <span className="text-sm leading-tight">{u.displayName}</span>
                          <span className="text-xs text-muted-foreground leading-tight">
                            {u.email}
                          </span>
                        </div>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
    </Field>
  )
}
