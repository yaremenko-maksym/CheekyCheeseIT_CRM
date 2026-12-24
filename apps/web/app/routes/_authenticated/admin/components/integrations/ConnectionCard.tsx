import { type ReactNode, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Ellipsis } from 'lucide-react'
import type { MeetingRecorderConnectionDto } from '@crm/shared'
import type { BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useDeviceClass } from '@/hooks/use-device-class'
import { cn } from '@/lib/utils'
import { Fact, Pill, useDateTime } from '../facts'
import { CopyField } from './CopyField'

export interface ConnectionAction {
  label: string
  run: () => void
  danger?: boolean
}

/** Every action writes or opens a question, so none of them starts while a write has no answer. */
function ConnectionMenu({
  name,
  actions,
  busy,
}: {
  name: string
  actions: ConnectionAction[]
  busy: boolean
}) {
  const { t } = useLingui()
  const phone = useDeviceClass() === 'mobile'
  const [open, setOpen] = useState(false)
  const trigger = (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className="-mr-2 h-11 w-11 shrink-0 lg:pointer-fine:h-9 lg:pointer-fine:w-9"
      aria-label={t`Дії з підключенням`}
      onClick={phone ? () => setOpen(true) : undefined}
    >
      <Ellipsis aria-hidden className="h-4 w-4" />
    </Button>
  )

  if (phone)
    return (
      <>
        {trigger}
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            showCloseButton={false}
            className="top-auto bottom-[var(--modal-bottom)] translate-y-0 gap-0 rounded-t-xl p-0 pb-4"
          >
            <DialogTitle className="px-4 py-3 text-center text-[13px] leading-[18px] font-normal text-muted-foreground [overflow-wrap:anywhere]">
              {name}
            </DialogTitle>
            <DialogDescription className="sr-only">
              <Trans>Дії з підключенням</Trans>
            </DialogDescription>
            {actions.map(({ label, run, danger }) => (
              <button
                key={label}
                type="button"
                disabled={busy}
                className={cn(
                  // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class
                  'min-h-[52px] border-t border-border px-5 text-left text-[17px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:opacity-45',
                  // Stryker disable next-line StringLiteral: a colour, which no unit test can see
                  danger && 'text-destructive',
                )}
                onClick={() => {
                  setOpen(false)
                  run()
                }}
              >
                {label}
              </button>
            ))}
          </DialogContent>
        </Dialog>
      </>
    )

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[248px]">
        {actions.map(({ label, run, danger }) => (
          <DropdownMenuItem
            key={label}
            disabled={busy}
            className={cn(
              // Stryker disable next-line StringLiteral: item height only; happy-dom computes no layout
              'min-h-9 px-3 pointer-coarse:min-h-11 pointer-coarse:text-base',
              // Stryker disable next-line StringLiteral: a colour, which no unit test can see
              danger && 'text-destructive focus:text-destructive',
            )}
            onSelect={run}
          >
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function useStatus(connection: MeetingRecorderConnectionDto): {
  variant: BadgeProps['variant']
  label: string
} {
  const { t } = useLingui()
  if (!connection.enabled) return { variant: 'secondary', label: t`Вимкнено` }
  if (!connection.secretSet) return { variant: 'warning', label: t`Потрібен секрет` }
  if (!connection.lastVerifiedAt) return { variant: 'pending', label: t`Очікує перевірки` }
  return { variant: 'status-active', label: t`Підключено` }
}

function Updated({ at }: { at: string | null }) {
  const fmt = useDateTime()
  if (!at) return null
  return (
    <span className="block text-[13px] leading-[18px] text-muted-foreground">
      <Trans>Оновлено: {fmt(at)}</Trans>
    </span>
  )
}

export function ConnectionCard({
  connection,
  actions,
  busy,
}: {
  connection: MeetingRecorderConnectionDto
  actions: ConnectionAction[]
  busy: boolean
}) {
  const { t } = useLingui()
  const fmt = useDateTime()
  const status = useStatus(connection)
  const time = (at: string | null): ReactNode => (at ? fmt(at) : <Trans>Ще не було</Trans>)
  return (
    <li
      data-testid="connection-card"
      className="rounded-xl border border-border bg-card px-4 pt-3 pb-1"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 pt-1 pb-2">
          <h3 className="mb-1 text-[17px] leading-6 font-semibold [overflow-wrap:anywhere]">
            {connection.name}
          </h3>
          <Pill data-testid="connection-status" variant={status.variant}>
            {status.label}
          </Pill>
        </div>
        <ConnectionMenu name={connection.name} actions={actions} busy={busy} />
      </div>
      <dl className="divide-y divide-border border-t border-border">
        <Fact name={<Trans>Webhook URL</Trans>}>
          <CopyField
            value={new URL(connection.webhookPath, window.location.origin).toString()}
            label={t`Скопіювати Webhook URL`}
            failure={t`Не вдалося скопіювати Webhook URL`}
          />
        </Fact>
        <Fact name={<Trans>Секрет</Trans>}>
          {connection.secretSet ? t`Секрет налаштовано` : t`Секрет не налаштовано`}
          <Updated at={connection.signingSecretUpdatedAt} />
        </Fact>
        <Fact name={<Trans>Остання перевірка</Trans>}>{time(connection.lastVerifiedAt)}</Fact>
        <Fact name={<Trans>Остання подія</Trans>}>{time(connection.lastEventAt)}</Fact>
        <Fact name={<Trans>Media token</Trans>}>
          {connection.mediaProvisioned ? t`Налаштовано` : t`Не налаштовано`}
          <Updated at={connection.mediaTokenUpdatedAt} />
        </Fact>
      </dl>
    </li>
  )
}
