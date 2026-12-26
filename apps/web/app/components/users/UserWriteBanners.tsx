import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { CircleAlert, CircleHelp, Info, Loader2 } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { UserProfileDto } from '@crm/shared'
import { EmailText } from '@/components/user-profile/RecordSection'
import { PendingLabel } from '@/components/users/PendingLabel'
import { Button } from '@/components/ui/button'
import { snackbar } from '@/lib/undo-toast'
import { cn } from '@/lib/utils'
import { ConfirmCard } from './user-dialog/ConfirmCard'
import {
  checkWrite,
  dropWrite,
  patchWrite,
  readArchived,
  useWrites,
  type Write,
  type WriteState,
} from '@/lib/user-writes'

/** «Перевірити» of an archive or a restore: where the user is now is the whole answer. */
export async function checkArchiveWrite(
  queryClient: QueryClient,
  { id, kind, userId, name }: Pick<Write, 'id' | 'kind' | 'name'> & { userId: string },
): Promise<() => void> {
  const archived = await readArchived(queryClient, userId)
  return () => {
    if (archived === null) {
      patchWrite(id, { notListed: true })
      return
    }
    if (archived !== (kind === 'archive')) {
      patchWrite(id, { state: 'failed' })
      return
    }
    dropWrite(id)
    void queryClient.invalidateQueries({ queryKey: ['users-admin'] })
    const done = name ? msg`Архівовано: ${name}` : msg`Користувача архівовано`
    const back = name ? msg`Користувача відновлено: ${name}` : msg`Користувача відновлено`
    snackbar({ message: archived ? done : back })
  }
}

type NamedKind = Exclude<Write['kind'], 'create'>
/** After a reload, or for a person outside the list, no name is known (CP-M-1). */
const NAMELESS: Record<'unknown' | 'failed', Record<NamedKind, MessageDescriptor>> = {
  unknown: {
    edit: msg`Невідомо, чи зміни збережено`,
    archive: msg`Невідомо, чи користувача архівовано`,
    restore: msg`Невідомо, чи користувача відновлено`,
    contract: msg`Невідомо, чи контракт збережено`,
    ready: msg`Невідомо, чи контракт позначено готовим до підписання`,
  },
  failed: {
    edit: msg`Не вдалося зберегти зміни`,
    archive: msg`Не вдалося архівувати користувача`,
    restore: msg`Не вдалося відновити користувача`,
    contract: msg`Не вдалося зберегти контракт`,
    ready: msg`Не вдалося позначити контракт готовим до підписання`,
  },
}

/** `name` is empty when nobody knows it. */
export function WriteTitle({ write, name }: { write: Write; name: string }) {
  const { i18n } = useLingui()
  const { kind, state, reloaded } = write
  // Stryker disable next-line StringLiteral: only a create after a reload has none, and its title does not name one
  const email = write.email ?? ''
  if (kind === 'create') {
    if (state === 'pending') {
      return (
        <Trans>
          Створюємо користувача: <EmailText>{email}</EmailText>
        </Trans>
      )
    }
    if (state === 'exists') return <Trans>Схоже, цього користувача вже створено</Trans>
    if (state === 'unchanged') {
      return (
        <Trans>
          <EmailText>{email}</EmailText> у списку немає, схоже, користувача не створено.
        </Trans>
      )
    }
    if (reloaded) {
      return (
        <Trans>
          Сторінку перезавантажено: невідомо, чи створено користувача. Перевірте список.
        </Trans>
      )
    }
    if (state === 'unknown') {
      return (
        <Trans>
          Невідомо, чи створено <EmailText>{email}</EmailText>
        </Trans>
      )
    }
    return <Trans>Не вдалося створити користувача: {name}</Trans>
  }
  if (!name) return i18n._(NAMELESS[state === 'unknown' ? 'unknown' : 'failed'][kind])
  if (state === 'pending') {
    if (kind === 'edit') return <Trans>Зберігаємо зміни: {name}</Trans>
    if (kind === 'archive') return <Trans>Архівуємо: {name}</Trans>
    if (kind === 'restore') return <Trans>Відновлюємо: {name}</Trans>
    return <Trans>Зберігаємо контракт: {name}</Trans>
  }
  if (state === 'unknown') {
    if (kind === 'edit') return <Trans>Невідомо, чи зміни збережено: {name}</Trans>
    if (kind === 'archive') return <Trans>Невідомо, чи користувача {name} архівовано</Trans>
    if (kind === 'restore') return <Trans>Невідомо, чи користувача {name} відновлено</Trans>
    if (kind === 'contract') return <Trans>Невідомо, чи контракт збережено: {name}</Trans>
    return <Trans>Невідомо, чи контракт позначено готовим до підписання: {name}</Trans>
  }
  if (state === 'conflict') {
    return <Trans>Профіль змінили, поки зберігалися ваші зміни: {name}</Trans>
  }
  if (kind === 'edit') return <Trans>Не вдалося зберегти зміни: {name}</Trans>
  if (kind === 'archive') return <Trans>Не вдалося архівувати: {name}</Trans>
  if (kind === 'restore') return <Trans>Не вдалося відновити: {name}</Trans>
  if (kind === 'contract') return <Trans>Не вдалося зберегти контракт: {name}</Trans>
  return <Trans>Не вдалося позначити контракт готовим до підписання: {name}</Trans>
}

/** What a check found that got a list without the person. */
export function NotListed() {
  return <Trans>Цієї людини вже немає у списку. Результат не підтверджено.</Trans>
}

export function WriteDetail({ write }: { write: Write }) {
  const { kind, state, reloaded, checkFailed, notListed, stillRunning, onOpen } = write
  if (notListed) return <NotListed />
  if (checkFailed) return <Trans>Перевірка не вдалася. Спробуйте ще раз.</Trans>
  if (stillRunning && state === 'unknown') {
    return <Trans>Сервер ще може обробляти запит. Перевірте ще раз за хвилину.</Trans>
  }
  const form = kind === 'edit' || kind === 'contract' || kind === 'ready'
  if (!form) return null
  if (reloaded) {
    return state === 'failed' ? (
      <Trans>Сторінку перезавантажено: зміни не збережено. «Відкрити» покаже дані з сервера.</Trans>
    ) : (
      <Trans>Сторінку перезавантажено. «Відкрити» покаже дані з сервера.</Trans>
    )
  }
  if (state !== 'unchanged') return null
  return onOpen ? (
    <Trans>Схоже, зміни не збережено. «Відкрити» поверне введене.</Trans>
  ) : (
    <Trans>Схоже, зміни не збережено. «Відкрити» покаже дані з сервера.</Trans>
  )
}

const TONES = {
  // Stryker disable next-line StringLiteral: colours only; the icon and the text tell the tones apart
  wait: { Icon: Loader2, look: ['border-border bg-card', 'animate-spin text-primary'] },
  unknown: {
    Icon: CircleHelp,
    // Stryker disable next-line StringLiteral: colours only; the icon and the text tell the tones apart
    look: ['border-amber-500/40 bg-amber-500/10', 'text-amber-300'],
  },
  failed: {
    Icon: CircleAlert,
    // Stryker disable next-line StringLiteral: colours only; the icon and the text tell the tones apart
    look: ['border-destructive/40 bg-destructive/10', 'text-red-400'],
  },
  // Stryker disable next-line StringLiteral: colours only; the icon and the text tell the tones apart
  notice: { Icon: Info, look: ['border-border bg-card', 'text-muted-foreground'] },
} as const
const TONE_OF: Record<WriteState, keyof typeof TONES> = {
  pending: 'wait',
  unknown: 'unknown',
  conflict: 'unknown',
  exists: 'notice',
  failed: 'failed',
  unchanged: 'failed',
}

export interface UserWriteBannersProps {
  /** The rows of the list: a banner restored after a reload finds its name there. */
  users?: readonly UserProfileDto[] | undefined
  /** Opens the container of a write whose own one is gone. */
  onOpenUser?: (write: Write & { userId: string }) => void
  onShowInList?: (email: string) => void
  /** Only the archive and the restore of this user, for a profile: a reload shows there how it ended. */
  of?: string
  /** The gaps around it, which the page knows. */
  className?: string
}

/**
 * The unsettled writes whose container is closed, above the list (spec `users.md` §2.9.1): newest
 * first, two shown, the rest behind «Ще {n}».
 */
export function UserWriteBanners({
  users,
  onOpenUser,
  onShowInList,
  of,
  className,
}: UserWriteBannersProps) {
  const queryClient = useQueryClient()
  const { t } = useLingui()
  const closed = useWrites().filter(
    ({ open, userId, kind, reloaded }) =>
      !open && (!of || (userId === of && !reloaded && (kind === 'archive' || kind === 'restore'))),
  )
  const [expanded, setExpanded] = useState(false)
  const [hiding, setHiding] = useState<string | null>(null)
  const region = useRef<HTMLElement>(null)

  if (closed.length === 0) return null
  const nameOf = (write: Write) =>
    write.name || users?.find((user) => user.id === write.userId)?.displayName || ''

  const hide = (id: string) => {
    setHiding(null)
    dropWrite(id)
    keepFocus()
  }
  /** The pressed button is gone: the focus stays with the banners, then goes to the status filter or the profile. */
  const keepFocus = () =>
    requestAnimationFrame(() => {
      const next =
        region.current ??
        document.querySelector<HTMLElement>(
          of
            ? '[data-testid="profile-page"]'
            : '[data-testid="users-status-tabs"] [aria-checked=true]',
        )
      next?.focus()
    })

  const actionOf = (write: Write): { label: ReactNode; run: () => void } | null => {
    const { id, kind, state, userId, onOpen, onRetry, onCheck } = write
    const reopen = () => {
      // Stryker disable next-line ConditionalExpression: a type guard, the action is offered only with an id
      if (userId) onOpenUser?.({ ...write, userId })
    }
    if (state === 'exists') {
      return { label: <Trans>Показати в списку</Trans>, run: () => show(write) }
    }
    if (state === 'conflict' && onOpen) return { label: <Trans>Порівняти</Trans>, run: onOpen }
    if (state === 'unknown') {
      const check =
        onCheck ??
        (userId && (kind === 'archive' || kind === 'restore')
          ? () => checkArchiveWrite(queryClient, { id, kind, userId, name: nameOf(write) })
          : undefined)
      if (check) {
        return {
          label: <Trans>Перевірити</Trans>,
          run: () => {
            patchWrite(id, { onCheck: check })
            void checkWrite(id)
          },
        }
      }
    }
    if (onRetry) return { label: <Trans>Повторити</Trans>, run: onRetry }
    if (onOpen) {
      return {
        label:
          kind === 'create' && state === 'unchanged' ? (
            <Trans>Створити знову</Trans>
          ) : (
            <Trans>Відкрити</Trans>
          ),
        run: onOpen,
      }
    }
    return userId && onOpenUser ? { label: <Trans>Відкрити</Trans>, run: reopen } : null
  }
  const show = ({ id, email }: Write) => {
    dropWrite(id)
    onShowInList?.(email ?? '')
    keepFocus()
  }

  const shown = expanded ? closed : closed.slice(0, 2)
  const folded = closed.slice(shown.length)
  return (
    <section
      ref={region}
      tabIndex={-1}
      aria-label={t`Незавершені зміни`}
      data-testid="user-write-banners"
      className={cn('@container flex shrink-0 flex-col gap-1.5 outline-none', className)}
    >
      {shown.map((write) => {
        const tone = TONES[TONE_OF[write.state]]
        const [box, icon] = tone.look
        const { Icon } = tone
        const action = actionOf(write)
        return (
          <div
            key={write.id}
            role={TONE_OF[write.state] === 'failed' ? 'alert' : 'status'}
            data-testid={`user-write-${write.kind}-${write.state}`}
            className={cn(
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'flex flex-col gap-2 rounded-xl border p-3 text-sm @[40rem]:flex-row @[40rem]:items-center',
              box,
            )}
          >
            <div className="flex min-w-0 flex-1 gap-2.5">
              <Icon
                aria-hidden
                // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                className={cn('mt-0.5 h-4 w-4 shrink-0', icon)}
              />
              <div className="min-w-0 [overflow-wrap:break-word]">
                <p className="font-medium">
                  <WriteTitle write={write} name={nameOf(write)} />
                </p>
                <p className="text-muted-foreground empty:hidden">
                  <WriteDetail write={write} />
                </p>
              </div>
            </div>
            {write.state === 'pending' ? null : (
              <div className="flex gap-2 pl-6.5 @[40rem]:pl-0">
                {action ? (
                  <Button
                    variant="secondary"
                    className="min-h-11 flex-1 @[40rem]:flex-none lg:pointer-fine:min-h-9"
                    aria-disabled={write.checking || undefined}
                    aria-busy={write.checking || undefined}
                    onClick={action.run}
                    data-testid="user-write-act"
                  >
                    <PendingLabel pending={write.checking}>{action.label}</PendingLabel>
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  className="min-h-11 flex-1 @[40rem]:flex-none lg:pointer-fine:min-h-9"
                  onClick={() => (write.holdsValues ? setHiding(write.id) : hide(write.id))}
                  data-testid="user-write-hide"
                >
                  <Trans>Приховати</Trans>
                </Button>
              </div>
            )}
          </div>
        )
      })}
      {folded[0] ? (
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setExpanded(true)}
          data-testid="user-write-more"
          className="flex min-h-11 items-center gap-3 rounded-xl border border-border bg-card px-3 py-1 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 flex-1 [overflow-wrap:break-word]">
            <Trans>
              Ще {folded.length}: <WriteTitle write={folded[0]} name={nameOf(folded[0])} />
            </Trans>
          </span>
          <span className="font-medium text-primary">
            <Trans>Показати</Trans>
          </span>
        </button>
      ) : null}
      <ConfirmCard
        open={hiding !== null}
        title={<Trans>Приховати й забути введене?</Trans>}
        description={
          <Trans>Значення з форми не збережено, після «Приховати» їх не повернути.</Trans>
        }
        safe={<Trans>Залишити</Trans>}
        act={<Trans>Приховати</Trans>}
        destructive
        onSafe={() => setHiding(null)}
        onAct={() => hiding && hide(hiding)}
        testId="user-write-hide-confirm"
      />
    </section>
  )
}
