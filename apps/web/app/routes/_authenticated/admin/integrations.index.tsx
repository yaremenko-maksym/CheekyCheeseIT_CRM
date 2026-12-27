import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { Plug, Plus } from 'lucide-react'
import { toast } from 'sonner'
import type { MeetingRecorderConnectionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { LoadingSkeleton } from '@/components/ui/loading-skeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useOfflineRefusal } from '@/hooks/use-offline-refusal'
import { useRoutePending } from '@/hooks/use-route-pending'
import { meetingRecorderApi, useMeetingRecorderConnections } from '@/lib/meeting-recorder-api'
import { cn } from '@/lib/utils'
import { GHOST_FACTS } from './components/facts'
import {
  type ConnectionAction,
  ConnectionCard,
  ConnectionFacts,
} from './components/integrations/ConnectionCard'
import {
  CreateDialog,
  RenameDialog,
  ReplaceTokenQuestion,
  ResetQuestion,
  SecretDialog,
  TokenDialog,
} from './components/integrations/ConnectionDialogs'
import {
  useConnectionFailure,
  useRefreshConnections,
  useUpdateConnection,
} from './components/integrations/use-connection-writes'
import { IconTile, LoadFailed, StaleNotice } from './components/publish/LoadFailed'

export const Route = createFileRoute('/_authenticated/admin/integrations/')({
  component: MeetingRecorderIntegrationsPage,
})

type Dialog =
  | { kind: 'create' }
  | { kind: 'rename' | 'secret' | 'replace' | 'reset'; connection: MeetingRecorderConnectionDto }

function MeetingRecorderIntegrationsPage() {
  const { t } = useLingui()
  const phone = useDeviceClass() === 'mobile'
  const query = useMeetingRecorderConnections()
  const { pending, showSkeleton } = useRoutePending(query.isLoading && query.errorUpdateCount === 0)
  const refusedOffline = useOfflineRefusal()
  const refresh = useRefreshConnections()
  const failed = useConnectionFailure()
  const toggle = useUpdateConnection()

  // The last one stays while it closes; the number gives every opening a form of its own.
  // Stryker disable next-line StringLiteral: equivalent, the first dialog is closed, so its kind is not seen
  const [dialog, setDialog] = useState<Dialog & { key: number }>({ kind: 'create', key: 0 })
  const [open, setOpen] = useState(false)
  const show = (next: Dialog) => {
    // Stryker disable next-line ArithmeticOperator: equivalent, any other number gives a form of its own
    setDialog({ ...next, key: dialog.key + 1 })
    setOpen(true)
  }
  const shown = { key: dialog.key, open, onClose: () => setOpen(false) }

  // The token lives here and nowhere else: not in a mutation, a query, a log or a store.
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null)
  const issuedFor = useRef<string | null>(null)
  const issuing = useRef(false)
  const [issuingId, setIssuingId] = useState<string | null>(null)
  const isIssuing = issuingId !== null
  const title = useRef<HTMLHeadingElement>(null)
  const addedFrom = useRef<HTMLElement>(null)
  // Stryker disable next-line BooleanLiteral: equivalent, the effect below sets it before anything reads it
  const left = useRef(false)
  useEffect(
    () => {
      left.current = false
      return () => void (left.current = true)
    },
    // Stryker disable next-line ArrayDeclaration: equivalent, another constant list runs the effect once too
    [],
  )

  // Held while a token is on its way: its dialog would open over what is being typed.
  const add = {
    'aria-disabled': isIssuing || undefined,
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (isIssuing) return
      addedFrom.current = event.currentTarget
      show({ kind: 'create' })
    },
  }

  /** `closeQuestion`: the dialog this was asked in, if any. No other one is closed. */
  async function issueToken(connection: MeetingRecorderConnectionDto, closeQuestion?: () => void) {
    if (issuing.current || refusedOffline()) return
    issuing.current = true
    setIssuingId(connection.id)
    try {
      const { token } = await meetingRecorderApi.issueMediaToken(connection.id)
      void refresh()
      if (left.current) {
        const { name } = connection
        toast.warning(
          t`Новий media token для «${name}» не показано: сторінку було закрито. Замініть його в меню підключення`,
        )
        return
      }
      closeQuestion?.()
      issuedFor.current = connection.id
      setIssued({ name: connection.name, token })
      toast.success(connection.mediaProvisioned ? t`Media token замінено` : t`Media token створено`)
    } catch (error) {
      const lost = failed(
        error,
        t`Не вдалося створити media token`,
        connection.mediaProvisioned
          ? t`Невідомо, чи замінено media token. Попередній міг перестати працювати: замініть його ще раз`
          : t`Невідомо, чи створено media token. Перевірте підключення у списку: якщо token уже налаштовано, замініть його`,
      )
      if (lost) {
        void refresh()
        closeQuestion?.()
      }
    }
    issuing.current = false
    setIssuingId(null)
  }

  function setEnabled({ id, enabled }: MeetingRecorderConnectionDto) {
    if (refusedOffline()) return
    toggle.mutate(
      { id, enabled: !enabled },
      {
        onSuccess: () =>
          toast.success(enabled ? t`Підключення вимкнено` : t`Підключення увімкнено`),
        onError: (error) => failed(error, t`Не вдалося змінити стан підключення`),
      },
    )
  }

  const actions = (connection: MeetingRecorderConnectionDto): ConnectionAction[] => [
    { label: t`Перейменувати`, run: () => show({ kind: 'rename', connection }) },
    {
      label: connection.enabled ? t`Вимкнути` : t`Увімкнути`,
      run: () => setEnabled(connection),
    },
    {
      label: connection.secretSet ? t`Замінити signing secret` : t`Налаштувати signing secret`,
      run: () => show({ kind: 'secret', connection }),
    },
    {
      label: connection.mediaProvisioned ? t`Замінити media token` : t`Створити media token`,
      run: () =>
        connection.mediaProvisioned
          ? // Stryker disable next-line StringLiteral: equivalent, the last branch of the dialogs takes any other kind
            show({ kind: 'replace', connection })
          : void issueToken(connection),
    },
    { label: t`Скинути прив’язку`, danger: true, run: () => show({ kind: 'reset', connection }) },
  ]

  let body: ReactNode
  if (pending) {
    body = showSkeleton ? <ListLoading /> : <div className="min-h-40" aria-busy="true" />
  } else if (!query.data) {
    body = (
      <LoadFailed
        title={<Trans>Не вдалося завантажити підключення Meeting Recorder.</Trans>}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    )
  } else if (query.data.length === 0) {
    body = (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-6 py-12 text-center">
        <IconTile>
          <Plug aria-hidden className="h-6 w-6 text-muted-foreground" />
        </IconTile>
        <p className="font-semibold">
          <Trans>Підключень Meeting Recorder поки немає</Trans>
        </p>
        <Button
          className="h-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-45 lg:pointer-fine:h-9"
          {...add}
        >
          <Trans>Додати підключення</Trans>
        </Button>
      </div>
    )
  } else {
    body = (
      <ul className="flex flex-col gap-3">
        {query.data.map((connection) => (
          <ConnectionCard
            key={connection.id}
            connection={connection}
            actions={actions(connection)}
            busy={toggle.isPending || isIssuing}
            writing={
              connection.id === issuingId ||
              (toggle.isPending && connection.id === toggle.variables.id)
            }
          />
        ))}
      </ul>
    )
  }

  // An empty page has its own button, and there is nothing to add to before the list is there.
  const addButton = query.data?.length ? (
    <Button
      variant={
        phone
          ? // Stryker disable next-line StringLiteral: a presentational variant; no browser check measures it
            'ghost'
          : undefined
      }
      size={
        phone
          ? // Stryker disable next-line StringLiteral: a presentational size, the 44 px are set by the class below
            'icon'
          : undefined
      }
      className={cn(
        // Only colours: a height on its way would move under a finger.
        'transition-colors aria-disabled:cursor-not-allowed aria-disabled:opacity-45',
        phone ? '-mr-2 h-11 w-11 text-primary' : 'h-11 lg:pointer-fine:h-9',
      )}
      aria-label={phone ? t`Додати підключення` : undefined}
      {...add}
    >
      {phone ? <Plus aria-hidden className="h-6 w-6" /> : <Trans>Додати підключення</Trans>}
    </Button>
  ) : null

  return (
    <div className="flex w-full max-w-[760px] flex-col gap-3">
      <div className="flex items-center justify-between gap-3 max-sm:contents sm:min-h-11 lg:pointer-fine:min-h-9">
        {/* On a phone the bar of the shell shows the name of the section. */}
        <h2
          ref={title}
          tabIndex={-1}
          className="min-w-0 text-xl leading-7 font-semibold max-sm:sr-only"
        >
          <Trans>Інтеграції</Trans>
        </h2>
        {phone ? null : addButton}
      </div>
      {/* The place of the button is kept, so the text does not break anew when it comes. */}
      <div className="max-sm:grid max-sm:min-h-11 max-sm:grid-cols-[minmax(0,1fr)_36px] max-sm:items-center max-sm:gap-2">
        <p className="text-[13px] leading-[18px] text-muted-foreground">
          <Trans>
            Підключення приймають події Meeting Recorder та створюють записи для співбесід.
          </Trans>
        </p>
        {phone ? addButton : null}
      </div>

      {query.isError && query.data ? <StaleNotice onRetry={() => void query.refetch()} /> : null}
      {body}

      {dialog.kind === 'create' ? (
        <CreateDialog
          {...shown}
          key={shown.key}
          onCloseAutoFocus={(event) => {
            // The button of an empty list is gone after the first connection.
            // The title is gone too when the whole page is left.
            if (addedFrom.current!.isConnected || !title.current) return
            event.preventDefault()
            title.current.focus()
          }}
        />
      ) : dialog.kind === 'rename' ? (
        <RenameDialog {...shown} key={shown.key} connection={dialog.connection} />
      ) : dialog.kind === 'secret' ? (
        <SecretDialog {...shown} key={shown.key} connection={dialog.connection} />
      ) : dialog.kind === 'reset' ? (
        <ResetQuestion {...shown} key={shown.key} connection={dialog.connection} />
      ) : (
        <ReplaceTokenQuestion
          {...shown}
          key={shown.key}
          busy={isIssuing}
          onRun={() => void issueToken(dialog.connection, shown.onClose)}
        />
      )}
      <TokenDialog
        issued={issued}
        onClose={() => setIssued(null)}
        // The question it was asked in is gone, so the focus goes to the menu of the card.
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const menu = document.querySelector<HTMLElement>(
            `[data-connection-menu="${issuedFor.current}"]`,
          )
          // Both are gone when the whole page is left.
          ;(menu ?? title.current)?.focus()
        }}
      />
    </div>
  )
}

const AT = '2026-12-04T16:20:00.000Z'
/** The words of a usual connection: they decide how high the rows of the placeholder are. */
const SAMPLE = {
  webhookPath: '/api/integrations/meeting-recorder/00000000-0000-4000-8000-000000000000/webhook',
  secretSet: true,
  signingSecretUpdatedAt: AT,
  lastVerifiedAt: AT,
  lastEventAt: null,
  mediaProvisioned: true,
  mediaTokenUpdatedAt: AT,
}

/** Cards of the size of the loaded ones: a name, a status and five rows. */
function ListLoading() {
  return (
    <LoadingSkeleton className="flex animate-none flex-col gap-3 bg-transparent">
      {[0, 1].map((card) => (
        <div key={card} className="rounded-xl border border-border bg-card px-4 pt-4 pb-1">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="mt-2 mb-2 h-[22px] w-24 rounded-full" />
          <div aria-hidden inert className={GHOST_FACTS}>
            <ConnectionFacts connection={SAMPLE} />
          </div>
        </div>
      ))}
    </LoadingSkeleton>
  )
}
