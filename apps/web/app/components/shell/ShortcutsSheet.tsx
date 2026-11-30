import { Fragment, useEffect, useSyncExternalStore } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { SessionUser } from '@crm/shared'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { aDialogIsOpen } from '@/hooks/use-any-dialog-open'
import { cn } from '@/lib/utils'
import {
  createStore,
  keyCaps,
  useRegisteredShortcuts,
  useShortcuts,
  useSingleKeyShortcutsEnabled,
  type Shortcut,
  type ShortcutGroup,
} from '@/lib/shortcuts'

const sheetOpen = createStore(false)

/** Opens the sheet from anywhere (the palette footer). */
export function openShortcutsSheet(): void {
  sheetOpen.set(true)
}

const SHEET_LABEL = msg`Клавіатурні скорочення`
const ESC_LABEL = msg`Закрити панель або діалог`

const COLUMNS: readonly { group: ShortcutGroup; label: MessageDescriptor }[] = [
  { group: 'general', label: msg`Загальні` },
  { group: 'navigate', label: msg`Перехід` },
  { group: 'list', label: msg`Списки` },
]

/** One key cap. */
export function Kbd({ children, className }: { children: string; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-muted px-1 font-sans text-[11px] leading-none font-medium text-muted-foreground',
        className,
      )}
    >
      {children}
    </kbd>
  )
}

/** The caps of one binding; a chord reads «G потім F». */
export function KeyCaps({ shortcut }: { shortcut: Pick<Shortcut, 'key' | 'mod'> }) {
  const caps = keyCaps(shortcut)
  // «потім» goes between caps only (i > 0), so a one-cap key needs no length check.
  const chord = !shortcut.mod
  return (
    <span className="inline-flex items-center gap-1">
      {caps.map((cap, i) => (
        <Fragment key={i}>
          {chord && i > 0 ? (
            <span className="text-xs text-muted-foreground">
              <Trans>потім</Trans>
            </span>
          ) : null}
          <Kbd>{cap}</Kbd>
        </Fragment>
      ))}
    </span>
  )
}

interface Row {
  id: string
  label: MessageDescriptor
  bindings: Pick<Shortcut, 'key' | 'mod'>[]
}

/** Registered shortcuts of one group, bindings that share an `id` merged into one row. */
function rowsOf(list: readonly Shortcut[], group: ShortcutGroup, role: SessionUser['role']): Row[] {
  const rows: Row[] = []
  for (const s of list) {
    if (s.group !== group || (s.roles && !s.roles.includes(role))) continue
    const id = s.id ?? `${Boolean(s.mod)}:${s.key}`
    const row = rows.find((r) => r.id === id)
    if (row) row.bindings.push(s)
    else rows.push({ id, label: s.label, bindings: [s] })
  }
  return rows
}

/**
 * The `?` sheet (shell-v2 «Shortcut sheet»): the single-key switch on top, then the registered
 * bindings in three columns. It lists only what the registry holds, so every drawn key works.
 */
export function ShortcutsSheet({ user }: { user: SessionUser }) {
  const { t, i18n } = useLingui()
  const open = useSyncExternalStore(sheetOpen.subscribe, sheetOpen.get)
  const [singleKey, setSingleKey] = useSingleKeyShortcutsEnabled()
  const registered = useRegisteredShortcuts()
  // The open flag is module state; it must not outlive the sheet (sign-out, onboarding).
  // Stryker disable next-line ArrayDeclaration: any constant dependency list runs the cleanup on unmount only, the same as `[]`.
  useEffect(() => () => sheetOpen.set(false), [])

  // ⌘/ is never switched off, so the sheet that turns single keys back on stays one chord away.
  useShortcuts([
    {
      key: '/',
      mod: true,
      label: SHEET_LABEL,
      group: 'general',
      id: 'sheet',
      // Never stacked over another open dialog (L-c); `?` is already off under a dialog.
      run: () => {
        if (!aDialogIsOpen()) openShortcutsSheet()
      },
    },
    { key: '?', label: SHEET_LABEL, group: 'general', id: 'sheet', run: openShortcutsSheet },
  ])

  const columns = COLUMNS.map((c) => {
    const rows = rowsOf(registered, c.group, user.role)
    if (c.group === 'general')
      rows.push({ id: ESC_LABEL.id, label: ESC_LABEL, bindings: [{ key: 'Escape' }] })
    return { ...c, rows }
  })

  return (
    <Dialog open={open} onOpenChange={sheetOpen.set}>
      <DialogContent
        className="top-20 flex max-h-[calc(100dvh-96px)] w-[calc(100vw-32px)] max-w-[880px] translate-y-0 flex-col gap-0 overflow-hidden p-0"
        data-testid="shortcuts-sheet"
      >
        <div className="flex h-14 shrink-0 items-center border-b border-border px-6 pr-14">
          <DialogTitle className="text-base font-semibold">{i18n._(SHEET_LABEL)}</DialogTitle>
        </div>
        <div className="min-h-0 overflow-y-auto px-6 pt-4 pb-6">
          <label className="flex items-center gap-4 rounded-lg border border-border px-4 py-3">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">
                <Trans>Односимвольні скорочення</Trans>
              </span>
              <DialogDescription className="text-xs text-muted-foreground">
                <Trans>
                  Клавіші без ⌘ або Ctrl. Ніколи не спрацьовують у текстовому полі. Налаштування
                  зберігається на цьому пристрої.
                </Trans>
              </DialogDescription>
            </span>
            {/* 44 × 26 track inside a 52 × 44 hit box under a coarse pointer (R4-05). */}
            <span className="inline-flex shrink-0 items-center justify-center pointer-coarse:h-11 pointer-coarse:w-13">
              <Switch
                checked={singleKey}
                onCheckedChange={setSingleKey}
                aria-label={t`Односимвольні скорочення`}
                className="pointer-coarse:h-[26px] pointer-coarse:w-11"
              />
            </span>
          </label>
          <div className="mt-6 grid gap-x-8 gap-y-6 md:grid-cols-3">
            {columns.map((c) =>
              c.rows.length === 0 ? (
                <div key={c.group} aria-hidden className="hidden md:block" />
              ) : (
                <section key={c.group} className="min-w-0">
                  <h3
                    id={`shortcuts-${c.group}`}
                    className="mb-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase"
                  >
                    {i18n._(c.label)}
                  </h3>
                  <ul aria-labelledby={`shortcuts-${c.group}`}>
                    {c.rows.map((row) => (
                      <li
                        key={row.id}
                        data-label={i18n._(row.label)}
                        className="grid min-h-9 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-border/60 py-1.5 text-sm"
                      >
                        <span className="min-w-0">{i18n._(row.label)}</span>
                        <span className="inline-flex items-center justify-end gap-1">
                          {row.bindings.map((b, i) => (
                            <Fragment key={i}>
                              {i > 0 ? (
                                <span className="text-xs text-muted-foreground">
                                  <Trans>або</Trans>
                                </span>
                              ) : null}
                              <KeyCaps shortcut={b} />
                            </Fragment>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ),
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
