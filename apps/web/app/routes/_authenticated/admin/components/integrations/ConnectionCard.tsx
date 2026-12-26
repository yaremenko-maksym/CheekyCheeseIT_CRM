import { Fragment, type ReactNode, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Ellipsis, Loader2 } from 'lucide-react'
import type { MeetingRecorderConnectionDto } from '@crm/shared'
import type { BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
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
  id,
  name,
  actions,
  busy,
  writing,
}: {
  id: string
  name: string
  actions: ConnectionAction[]
  busy: boolean
  writing: boolean
}) {
  const { t } = useLingui()
  const phone = useDeviceClass() === 'mobile'
  const [open, setOpen] = useState(false)
  const chosen = useRef<ConnectionAction | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const trigger = (
    <Button
      ref={opener}
      type="button"
      size="icon"
      variant="ghost"
      className="-mr-2 h-11 w-11 shrink-0 lg:pointer-fine:h-9 lg:pointer-fine:w-9"
      aria-label={t`Дії з підключенням`}
      data-connection-menu={id}
      aria-busy={writing || undefined}
      onClick={phone ? () => setOpen(true) : undefined}
    >
      {writing ? (
        <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />
      ) : (
        <Ellipsis aria-hidden className="h-4 w-4" />
      )}
    </Button>
  )

  if (phone)
    return (
      <>
        {trigger}
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            // «Вимкнути» asks nothing, and the sheet can appear under the finger that opened it.
            quietStart
            showCloseButton={false}
            className="top-auto bottom-[var(--modal-bottom)] translate-y-0 gap-0 rounded-t-xl p-0 pb-4"
            // The action starts from «…»: a dialog gives the focus back to where it was opened.
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              opener.current?.focus()
              chosen.current?.run()
              chosen.current = null
            }}
          >
            <DialogTitle className="px-4 py-3 text-center text-[13px] leading-[18px] font-normal text-muted-foreground [overflow-wrap:anywhere]">
              {name}
            </DialogTitle>
            <DialogDescription className="sr-only">
              <Trans>Дії з підключенням</Trans>
            </DialogDescription>
            {actions.map((action) => (
              <button
                key={action.label}
                type="button"
                disabled={busy}
                className={cn(
                  'min-h-[52px] border-t border-border px-5 text-left text-[17px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:opacity-45',
                  action.danger && 'text-destructive',
                )}
                onClick={() => {
                  chosen.current = action
                  setOpen(false)
                }}
              >
                {action.label}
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
          <Fragment key={label}>
            {danger ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              disabled={busy}
              className={cn(
                'min-h-9 px-3 pointer-coarse:min-h-11 pointer-coarse:text-base',
                danger && 'text-destructive focus:text-destructive',
              )}
              onSelect={run}
            >
              {label}
            </DropdownMenuItem>
          </Fragment>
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
  if (!connection.secretSet) return { variant: 'warning', label: t`Потрібен signing secret` }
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

/** The rows of a card; the placeholder of the list draws them too, unseen. */
export function ConnectionFacts({
  connection,
}: {
  connection: Pick<
    MeetingRecorderConnectionDto,
    | 'webhookPath'
    | 'secretSet'
    | 'signingSecretUpdatedAt'
    | 'lastVerifiedAt'
    | 'lastEventAt'
    | 'mediaProvisioned'
    | 'mediaTokenUpdatedAt'
  >
}) {
  const { t } = useLingui()
  const fmt = useDateTime()
  const time = (at: string | null): ReactNode => (at ? fmt(at) : <Trans>Ще не було</Trans>)
  return (
    <dl className="divide-y divide-border border-t border-border">
      <Fact wide name={<Trans>Webhook URL</Trans>}>
        <CopyField
          value={new URL(connection.webhookPath, window.location.origin).toString()}
          label={t`Скопіювати Webhook URL`}
          failure={t`Не вдалося скопіювати Webhook URL`}
        />
      </Fact>
      <Fact name={<Trans>Signing secret</Trans>}>
        {connection.secretSet ? t`Signing secret налаштовано` : t`Signing secret не налаштовано`}
        <Updated at={connection.signingSecretUpdatedAt} />
      </Fact>
      <Fact name={<Trans>Остання перевірка</Trans>}>{time(connection.lastVerifiedAt)}</Fact>
      <Fact name={<Trans>Остання подія</Trans>}>{time(connection.lastEventAt)}</Fact>
      <Fact name={<Trans>Media token</Trans>}>
        {connection.mediaProvisioned ? t`Налаштовано` : t`Не налаштовано`}
        <Updated at={connection.mediaTokenUpdatedAt} />
      </Fact>
    </dl>
  )
}

export function ConnectionCard({
  connection,
  actions,
  busy,
  writing,
}: {
  connection: MeetingRecorderConnectionDto
  actions: ConnectionAction[]
  /** Some card has a write without an answer. */
  busy: boolean
  /** It is this one. */
  writing: boolean
}) {
  const status = useStatus(connection)
  return (
    <li
      data-testid="connection-card"
      data-list-row
      className="rounded-xl border border-border bg-card px-4 pt-3 pb-1"
    >
      <div className="flex items-start justify-between gap-3">
        {/* A column: beside text, the pill would stand in a line higher than itself. */}
        <div className="flex min-w-0 flex-col items-start pt-1 pb-2">
          <h3 className="mb-1 text-[17px] leading-6 font-semibold [overflow-wrap:anywhere]">
            {connection.name}
          </h3>
          <Pill data-testid="connection-status" variant={status.variant}>
            {status.label}
          </Pill>
        </div>
        <ConnectionMenu
          id={connection.id}
          name={connection.name}
          actions={actions}
          busy={busy}
          writing={writing}
        />
      </div>
      <ConnectionFacts connection={connection} />
    </li>
  )
}
