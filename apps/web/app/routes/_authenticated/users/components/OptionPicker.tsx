import { useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

export interface PickerOption<V extends string> {
  value: V
  label: string
  /** A second, muted part of the option (the sort direction). */
  hint?: string
}

interface OptionPickerProps<V extends string> {
  device: 'mobile' | 'tablet'
  /** The sheet title on a phone. */
  title: string
  /** The accessible name of the option list. */
  listLabel: string
  value: V
  options: ReadonlyArray<PickerOption<V>>
  onPick: (value: V) => void
  triggerProps: ButtonHTMLAttributes<HTMLButtonElement> & { [key: `data-${string}`]: string }
  /**
   * The desktop menu (frame `sort-menu-1024`): its right edge on the trigger's right edge, 260 px
   * wide, the chosen option bold with a trailing check in place of the leading radio dot.
   */
  desk?: boolean
  children: ReactNode
}

const optionName = (o: PickerOption<string>) => (o.hint ? `${o.label} ${o.hint}` : o.label)

/**
 * One choice out of a short list (spec §2.1, §2.3): a bottom sheet with a listbox on a phone, an
 * anchored radio menu from 640 px. The existing `Select` is a popover on every width, so it cannot
 * draw the phone sheet; the listbox here follows the same keyboard contract.
 */
export function OptionPicker<V extends string>({
  device,
  title,
  listLabel,
  value,
  options,
  onPick,
  triggerProps,
  desk,
  children,
}: OptionPickerProps<V>) {
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const tabStop = useRef<HTMLButtonElement>(null)
  // The committed value, or the first option when the value is not in the list.
  const selectedAt = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  )
  // The one tab stop of the listbox: it starts on the selected option and follows the arrow keys.
  const [active, setActive] = useState(selectedAt)
  const optionAt = (at: number) => list.current?.children[at] as HTMLElement | undefined

  if (device === 'tablet') {
    const trigger = (
      <DropdownMenuTrigger asChild>
        <button type="button" {...triggerProps}>
          {children}
        </button>
      </DropdownMenuTrigger>
    )
    if (desk)
      return (
        <DropdownMenu>
          {trigger}
          <DropdownMenuContent align="end" aria-label={listLabel} className="w-[260px] py-1">
            {options.map((o) => {
              const selected = o.value === value
              return (
                <DropdownMenuItem
                  key={o.value}
                  role="menuitemradio"
                  aria-checked={selected}
                  aria-label={optionName(o)}
                  onSelect={() => onPick(o.value)}
                  className="min-h-10 px-3 pointer-coarse:min-h-11 pointer-coarse:text-base"
                >
                  <span className={selected ? 'font-semibold' : undefined}>{o.label}</span>
                  {o.hint ? <span className="text-muted-foreground">{o.hint}</span> : null}
                  {selected ? (
                    <Check
                      aria-hidden
                      data-testid="option-check"
                      className="ml-auto h-4 w-4 text-primary"
                    />
                  ) : null}
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )
    return (
      <DropdownMenu>
        {trigger}
        {/* As far from the edge of the window as the page itself. */}
        <DropdownMenuContent align="start" collisionPadding={16} aria-label={listLabel}>
          <DropdownMenuRadioGroup value={value} onValueChange={(next) => onPick(next as V)}>
            {options.map((o) => (
              <DropdownMenuRadioItem
                key={o.value}
                value={o.value}
                aria-label={optionName(o)}
                className="min-h-11"
              >
                <span>{o.label}</span>
                {o.hint ? <span className="ml-2 text-muted-foreground">{o.hint}</span> : null}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <>
      <button
        type="button"
        {...triggerProps}
        aria-haspopup="listbox"
        ref={opener}
        aria-expanded={open}
        onClick={() => {
          setActive(selectedAt)
          setOpen(true)
        }}
      >
        {children}
      </button>
      {/* Safari can press a button without focusing it, so the opener is named as the return target. */}
      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        title={title}
        initialFocus={tabStop}
        finalFocus={opener}
      >
        <div
          ref={list}
          role="listbox"
          aria-label={listLabel}
          className="flex flex-col pb-2"
          onKeyDown={(e) => {
            const last = options.length - 1
            const at = Array.from(e.currentTarget.children).indexOf(e.target as Element)
            const to =
              e.key === 'ArrowDown'
                ? Math.min(at + 1, last)
                : e.key === 'ArrowUp'
                  ? Math.max(at - 1, 0)
                  : e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? last
                      : -1
            if (to < 0) return
            e.preventDefault()
            setActive(to)
            // Stryker disable next-line OptionalChaining: equivalent, `to` is always an index of the list
            optionAt(to)?.focus()
          }}
        >
          {options.map((o, i) => {
            const selected = o.value === value
            return (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={selected}
                aria-label={optionName(o)}
                ref={i === active ? tabStop : undefined}
                tabIndex={i === active ? 0 : -1}
                onClick={() => {
                  setOpen(false)
                  onPick(o.value)
                }}
                className="group flex min-h-12 items-center gap-3 rounded-lg px-2 text-left text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent"
              >
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {o.hint ? <span className="text-sm text-muted-foreground">{o.hint}</span> : null}
                <Check
                  aria-hidden
                  className="h-5 w-5 text-primary opacity-0 group-aria-selected:opacity-100"
                />
              </button>
            )
          })}
        </div>
      </BottomSheet>
    </>
  )
}
