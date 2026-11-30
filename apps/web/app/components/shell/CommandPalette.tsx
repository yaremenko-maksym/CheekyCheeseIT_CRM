import { useRef, useState, type ReactNode } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { Command as CommandPrimitive } from 'cmdk'
import { CircleX, Search, Zap } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { SessionUser } from '@crm/shared'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { aDialogIsOpen } from '@/hooks/use-any-dialog-open'
import { useDeviceClass } from '@/hooks/use-device-class'
import { navItemForPath } from '@/lib/nav-model'
import {
  IS_APPLE,
  useRegisteredPageActions,
  useRegisteredShortcuts,
  useShortcuts,
  type PaletteAction,
  type Shortcut,
} from '@/lib/shortcuts'
import { cn } from '@/lib/utils'
import { Kbd, KeyCaps, openShortcutsSheet } from './ShortcutsSheet'
import { useShellNav } from './use-shell-nav'

const PALETTE_LABEL = msg`Палітра команд`

/** `G` then a key: the «Перехід» chords, in the sheet's order (shell-v2 shortcut table). */
const NAV_CHORDS: readonly (readonly [navId: string, key: string])[] = [
  ['finance', 'f'],
  ['stats', 's'],
  ['users', 'u'],
  ['vacancies', 'v'],
  ['dashboard', 'h'],
]

interface Row {
  id: string
  label: string
  icon: ReactNode
  run: () => void
  keys?: Pick<Shortcut, 'key' | 'mod'> | undefined
}

/** Substring match; cmdk's default fuzzy score keeps rows that merely share letters (F0-26). */
function filterRows(_value: string, search: string, keywords?: string[]): number {
  const q = search.trim().toLowerCase()
  // Stryker disable next-line ArrayDeclaration,StringLiteral: each row supplies exactly one label, so neither the fallback nor the separator affects matching.
  return (keywords ?? []).join(' ').toLowerCase().includes(q) ? 1 : 0
}

/** The label with the matched part bold. */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase()
  const at = q ? text.toLowerCase().indexOf(q) : -1
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <span className="font-semibold text-foreground">{text.slice(at, at + q.length)}</span>
      {text.slice(at + q.length)}
    </>
  )
}

/**
 * Cmd+K palette (shell-v2 «Command palette»): «Дії» (the screen's page actions) and «Перейти»
 * (the role's destinations from the same nav model every shell reads, so a route the role
 * cannot open is never listed). No server search. Mounted once: the desktop sidebar, or the
 * tablet top bar; the phone has no palette.
 */
export function CommandPalette({ user }: { user: SessionUser }) {
  const { t, i18n } = useLingui()
  const navigate = useNavigate()
  const device = useDeviceClass()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const { nav } = useShellNav(user)
  const pageActions = useRegisteredPageActions()
  const registered = useRegisteredShortcuts()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const chords: Shortcut[] = NAV_CHORDS.flatMap(([navId, key]) => {
    const item = nav.find((i) => i.id === navId)
    if (!item) return []
    return [
      {
        key: `g ${key}`,
        label: item.label,
        group: 'navigate' as const,
        id: `nav:${item.id}`,
        run: () => {
          void navigate({ to: item.to })
        },
      },
    ]
  })
  useShortcuts([
    {
      key: 'k',
      mod: true,
      label: PALETTE_LABEL,
      group: 'general',
      // Stryker disable next-line StringLiteral: this unique sheet row ID remains unique when empty and is never looked up by a palette row.
      id: 'palette',
      // Toggles the palette, but never stacks it over another open dialog (L-c).
      run: () => {
        if (open) setOpenAndReset(false)
        else if (!aDialogIsOpen()) setOpen(true)
      },
    },
    ...chords,
  ])

  const setOpenAndReset = (next: boolean) => {
    setOpen(next)
    // Opening through Dialog is only possible with an already empty query.
    setQuery('')
  }
  const select = (run: () => void) => {
    setOpenAndReset(false)
    run()
  }
  const keysFor = (id: string) => registered.find((s) => s.id === id)

  const toRow = (a: PaletteAction): Row => ({
    id: `${a.group}:${a.id}`,
    label: i18n._(a.label),
    icon: <Zap className="h-4 w-4" aria-hidden />,
    run: a.run,
    keys: keysFor(a.id),
  })
  const actions = pageActions.filter((a) => a.group === 'page').map(toRow)
  const destinations: Row[] = [
    ...nav.map((item) => {
      const Icon = item.icon
      return {
        id: `nav:${item.id}`,
        label: i18n._(item.label),
        icon: <Icon className="h-4 w-4" aria-hidden />,
        run: () => {
          void navigate({ to: item.to })
        },
        keys: keysFor(`nav:${item.id}`),
      }
    }),
    ...pageActions.filter((a) => a.group === 'navigate').map(toRow),
  ]
  const here = navItemForPath(pathname)
  const modCap = IS_APPLE ? '⌘' : 'Ctrl'

  const group = (heading: string, rows: Row[]) =>
    rows.length === 0 ? null : (
      <CommandPrimitive.Group
        heading={heading}
        className="px-2 pb-2 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:uppercase"
      >
        {rows.map((row) => (
          <CommandPrimitive.Item
            key={row.id}
            value={row.id}
            keywords={[row.label]}
            data-label={row.label}
            onSelect={() => select(row.run)}
            className="grid h-10 cursor-pointer grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 rounded-md px-3 text-sm text-foreground/90 outline-none select-none data-[selected=true]:bg-accent data-[selected=true]:text-foreground pointer-coarse:h-11 pointer-coarse:text-base"
          >
            <span className="text-muted-foreground">{row.icon}</span>
            <span className="truncate">
              <Highlight text={row.label} query={query} />
            </span>
            <span className="inline-flex justify-end pointer-coarse:hidden">
              {row.keys ? <KeyCaps shortcut={row.keys} /> : null}
            </span>
          </CommandPrimitive.Item>
        ))}
      </CommandPrimitive.Group>
    )

  const trigger =
    device === 'desktop' ? (
      // The sidebar's search field; the collapsed 64 px sidebar leaves only the icon.
      <div className="@container">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={t`Пошук або команда`}
          aria-keyshortcuts={IS_APPLE ? 'Meta+K' : 'Control+K'}
          data-testid="palette-trigger"
          className="flex h-10 w-full cursor-pointer items-center gap-2 rounded-md border border-border bg-muted/40 px-3 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @max-[120px]:justify-center @max-[120px]:px-0 pointer-coarse:h-11"
        >
          <Search className="h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-left @max-[120px]:hidden">
            <Trans>Пошук або команда</Trans>
          </span>
          <Kbd className="shrink-0 @max-[120px]:hidden pointer-coarse:hidden">{`${modCap}K`}</Kbd>
        </button>
      </div>
    ) : (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t`Пошук або команда`}
        aria-keyshortcuts={IS_APPLE ? 'Meta+K' : 'Control+K'}
        data-testid="palette-trigger"
        className="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-md text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Search className="h-5 w-5" aria-hidden />
      </button>
    )

  return (
    <>
      {trigger}
      <Dialog open={open} onOpenChange={setOpenAndReset}>
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          data-testid="command-palette"
          className="top-28 flex max-h-[calc(100dvh-112px-16px)] w-[calc(100vw-32px)] max-w-[560px] translate-y-0 flex-col gap-0 overflow-hidden rounded-xl p-0 xl:max-w-[640px]"
        >
          <DialogTitle className="sr-only">{i18n._(PALETTE_LABEL)}</DialogTitle>
          <CommandPrimitive
            filter={filterRows}
            loop
            label={i18n._(PALETTE_LABEL)}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border pr-2 pl-4">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <CommandPrimitive.Input
                ref={inputRef}
                value={query}
                onValueChange={setQuery}
                placeholder={t`Пошук дії або розділу`}
                className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('')
                    // Stryker disable next-line OptionalChaining: the clear control and its input mount and unmount in the same dialog.
                    inputRef.current?.focus()
                  }}
                  aria-label={t`Очистити запит`}
                  className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:w-11"
                >
                  <CircleX className="h-4 w-4" aria-hidden />
                </button>
              ) : null}
              {here ? (
                <span className="shrink-0 rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground">
                  {i18n._(here.label)}
                </span>
              ) : null}
              <DialogClose className="hidden h-11 shrink-0 cursor-pointer items-center rounded-md px-3 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:inline-flex">
                <Trans>Закрити</Trans>
              </DialogClose>
            </div>
            <CommandPrimitive.List className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <CommandPrimitive.Empty className="px-6 py-8 text-center">
                <p className="text-sm font-semibold">
                  <Trans>За запитом «{query}» нічого не знайдено</Trans>
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  <Trans>Палітра шукає дії та розділи.</Trans>
                </p>
              </CommandPrimitive.Empty>
              {group(t`Дії`, actions)}
              {group(t`Перейти`, destinations)}
            </CommandPrimitive.List>
            <div className="flex h-11 shrink-0 items-center gap-4 border-t border-border px-4 text-xs text-muted-foreground pointer-coarse:px-2">
              <span className="inline-flex items-center gap-1.5 pointer-coarse:hidden">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd>
                <Trans>вибір</Trans>
              </span>
              <span className="inline-flex items-center gap-1.5 pointer-coarse:hidden">
                <Kbd>↵</Kbd>
                <Trans>виконати</Trans>
              </span>
              <span className="inline-flex items-center gap-1.5 pointer-coarse:hidden">
                <Kbd>Esc</Kbd>
                <Trans>закрити</Trans>
              </span>
              <button
                type="button"
                onClick={() => {
                  setOpenAndReset(false)
                  openShortcutsSheet()
                }}
                className={cn(
                  'ml-auto inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  'pointer-coarse:ml-0 pointer-coarse:h-11 pointer-coarse:w-full pointer-coarse:justify-center pointer-coarse:text-sm',
                )}
              >
                <span className="inline-flex items-center gap-1.5 pointer-coarse:hidden">
                  <Kbd>{modCap}</Kbd>
                  <Kbd>/</Kbd>
                  <Trans>усі скорочення</Trans>
                </span>
                <span className="hidden pointer-coarse:inline">
                  <Trans>Клавіатурні скорочення</Trans>
                </span>
              </button>
            </div>
          </CommandPrimitive>
        </DialogContent>
      </Dialog>
    </>
  )
}
