/**
 * NotificationsBell — header bell + dropdown for in-app notifications.
 *
 * Round 4 of the Invoice Signing Epic replaces the PHASE 1 in-memory
 * `NotificationsContext` stub with a real backend feed:
 *   - `useNotificationsList()` polls `GET /api/notifications?limit=10` every
 *     30s and returns `{ items, unreadCount }`.
 *   - Clicking a row calls `PATCH /api/notifications/:id/read` and (if the
 *     row has a `link`) navigates the user to it.
 *   - Header footer button: «Прочитать всё» → `PATCH /read-all`.
 *
 * The previous client-only context is kept in
 * `apps/web/app/context/notifications.tsx` for backward compatibility with
 * its existing spec, but it's no longer mounted in the header. Future code
 * can either drop it entirely or repurpose it for ephemeral toast-like
 * notifications.
 */
import { useState } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { ArrowRight, Bell, CheckCheck, Inbox, Trash2 } from 'lucide-react'
import type { Notification } from '@crm/shared'
import { renderNotification, formatRelativeTime } from '@crm/shared'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { useLocale } from '@/lib/i18n'
import { useLoadError } from '@/hooks/use-load-error'
import {
  useNotificationsList,
  useDeleteNotification,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
} from '@/hooks/use-notifications-api'
// task-notification-settings-ui (position 7b): extracted so the bell popup
// and the profile "Уведомления" settings tab share one icon mapping instead
// of a second 10-way switch drifting out of sync with this one.
import { TypeIcon } from '@/lib/notification-type-icon'

/**
 * Ссылки, сохранённые до перекорчёвки CRM из `/crm/*` в корень, и совсем
 * старые path-ссылки на инвойс. Логика не менялась — только переехала из
 * `handleItemClick` в отдельную функцию, потому что теперь адрес приходит из
 * реестра (`notificationActions`), а не читается из строки напрямую.
 */
function normalizeLegacyLink(link: string): string {
  const legacyInvoice = link.match(/^\/crm\/finance\/invoices\/([0-9a-f-]{36})$/i)
  if (legacyInvoice) return `/documents?category=INVOICE&openTx=${legacyInvoice[1]}`
  if (link === '/crm' || link.startsWith('/crm/')) return link.slice('/crm'.length) || '/'
  return link
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface NotificationsBellProps {
  /**
   * Gate flag: when false the underlying query is disabled and no network
   * request is issued. Use `useOnboardingGate().isComplete` to populate this
   * so the bell stays silent while the user is still in the onboarding wizard
   * (avoids 403 spam from pre-onboarding API calls).
   *
   * Defaults to `true` for backward compatibility.
   */
  enabled?: boolean
}

export function NotificationsBell({ enabled = true }: NotificationsBellProps) {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const list = useNotificationsList({ limit: 10, enabled })
  const { data, isFetching, refetch } = list
  const loadError = useLoadError(list)
  // Nothing loaded and nothing on the way: also a load that waits for the network, and a bell that is off.
  const notLoaded = data === undefined && (loadError !== null || !isFetching)
  // The shell shows a bell that is off only after the onboarding status failed, so the retry asks for that.
  const queryClient = useQueryClient()
  const gate = { queryKey: ['onboarding-status'] }
  const gateFetching = useIsFetching(gate) > 0
  const markRead = useMarkNotificationRead()
  const markAllRead = useMarkAllNotificationsRead()
  const deleteNotification = useDeleteNotification()

  const items = data?.items ?? []
  const unreadCount = data?.unreadCount ?? 0
  const hasUnread = unreadCount > 0

  /**
   * Клик по строке: сначала отметить прочитанной (fire-and-forget — попап
   * закрывается сразу), затем перейти.
   *
   * task-notification-types-producers (позиция 6, §7.1): адрес БОЛЬШЕ НЕ
   * читается из строки — его выводит реестр по типу и идентификаторам объекта
   * (`notificationActions`). A stored `link` still wins there: a producer that sets
   * one names the exact place (the invoice, not the page of its transaction).
   *
   * `href === null` — объекта больше нет (§7.4): строку отмечаем прочитанной,
   * попап закрываем, но никуда не ведём. Белого экрана вместо честного ответа
   * не будет, потому что перехода не будет вовсе.
   */
  function handleItemClick(item: Notification, href: string | null) {
    if (!item.readAt) {
      markRead.mutate(item.id)
    }
    setOpen(false)
    if (href === null) return
    const target = normalizeLegacyLink(href)
    try {
      // `navigate` accepts `to: string` for non-typed paths.
      void navigate({ to: target as never })
    } catch {
      window.location.assign(target)
    }
  }

  return (
    // A popover, not a menu: a menu keeps Tab for itself, so its buttons were out of keyboard reach.
    // `modal` keeps the page behind it still and returns the focus when a deleted row takes it away.
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative h-11 w-11 cursor-pointer sm:h-9 sm:w-9"
          aria-label={t`Сповіщення`}
          data-testid="notifications-bell-trigger"
        >
          <Bell className="h-4 w-4" />
          {hasUnread ? (
            <span
              className="absolute right-1 top-1 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold leading-none text-primary-foreground"
              data-testid="notifications-bell-badge"
            >
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={t`Сповіщення`}
        className="w-80 p-0"
        data-dismiss-move-snackbar
        data-testid="notifications-bell-dropdown"
      >
        <header className="flex items-center justify-between border-b border-border/50 px-4 py-2.5">
          <h3 className="text-sm font-semibold tracking-tight">
            <Trans>Сповіщення</Trans>
          </h3>
          <Button
            variant="ghost"
            size="sm"
            disabled={!hasUnread || markAllRead.isPending}
            onClick={() => markAllRead.mutate()}
            className="h-7 cursor-pointer gap-1 px-2 text-xs"
            data-testid="notifications-mark-all-read"
          >
            <CheckCheck className="h-3 w-3" />
            <Trans>Прочитати все</Trans>
          </Button>
        </header>

        {notLoaded ? (
          <div className="p-3">
            <CashPartiesLoadError
              testId="notifications-load-error"
              message={<Trans>Не вдалося завантажити сповіщення</Trans>}
              onRetry={() => void (enabled ? refetch() : queryClient.refetchQueries(gate))}
              retrying={enabled ? isFetching : gateFetching}
            />
          </div>
        ) : data === undefined ? (
          <div className="space-y-2 p-3">
            <Skeleton className="h-12 rounded-md" />
            <Skeleton className="h-12 rounded-md" />
            <Skeleton className="h-12 rounded-md" />
          </div>
        ) : items.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center px-4 py-10 text-center"
            data-testid="notifications-empty"
          >
            <Inbox className="h-8 w-8 text-muted-foreground/40" />
            <p className="mt-2 text-sm font-medium">
              <Trans>Сповіщень немає</Trans>
            </p>
            {/* COPY-M-6 = UX-M-1 (copy + design review круг 1, #664): строка
              досталась от #620 и диффом не тронута, но именно этот дифф
              сделал её ложной — попап теперь несёт не только инвойсы, а
              «инвойс» вдобавок слово из `_Избегать_` (CONTEXT.md: «Счёт»). */}
            <p className="mt-1 text-xs text-muted-foreground">
              <Trans>Тут з’являться події за вашими проєктами, грошима та документами</Trans>
            </p>
          </div>
        ) : (
          <ul
            className="max-h-[28rem] divide-y divide-border/40 overflow-y-auto overflow-x-hidden"
            data-testid="notifications-list"
          >
            {items.map((n) => {
              // §7.1: заголовок, подробности и подписи кнопок выводятся ЗДЕСЬ,
              // по типу — не читаются из базы. Неизвестный тип и битые данные
              // дают общий вид по сохранённым `title`/`body`/`link`, а не
              // роняют попап (AC2).
              // SR-H-1 (fix-раунд 1, PR #714): `renderNotification` now takes
              // the caller's own `I18n` INSTANCE (`useLingui()`'s activated
              // singleton), not a `locale` string — the registry itself never
              // calls `createI18n()` (that requires `require()`, unavailable
              // in the browser; see the doc comment on
              // `notification-registry.ts`).
              const view = renderNotification(n, i18n)
              const action = view.actions[0] ?? null
              return (
                <li key={n.id}>
                  {/* Row wraps a click-to-open <button> + a sibling Trash
                    <button>. Two buttons in a `flex` container avoids the
                    invalid-HTML "button inside button" problem while keeping
                    each interactive zone trivially testable. */}
                  <div
                    className={cn(
                      'group/notif relative flex items-start transition-colors hover:bg-accent/40',
                      !n.readAt && 'bg-primary/5',
                    )}
                    data-testid={`notification-item-${n.id}`}
                  >
                    <button
                      type="button"
                      // Not `disabled`: the row stays focusable, and a press still marks it as read.
                      aria-disabled={action?.disabled || undefined}
                      onClick={() => handleItemClick(n, action?.href ?? null)}
                      // `min-w-0` на САМОЙ кнопке, а не только на внутреннем
                      // блоке: кнопка — flex-элемент строки, и её
                      // автоматический минимум (`min-width: auto`) считается по
                      // min-content содержимого. Заголовок несёт `truncate`
                      // (`white-space: nowrap`), чей min-content равен ПОЛНОЙ
                      // ширине строки, — поэтому кнопка растягивалась под
                      // самый длинный заголовок и вылезала за 320 px, а
                      // `overflow-x-hidden` списка просто срезал хвост. То же
                      // семейство, что чинил #620, только на уровень выше:
                      // там лечили перенос слов, здесь — способность
                      // контейнера сжаться.
                      className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      data-testid={`notification-item-${n.id}-open`}
                    >
                      <TypeIcon type={n.type} />
                      <div className="min-w-0 flex-1">
                        <p
                          className={cn(
                            'truncate text-sm',
                            n.readAt ? 'font-normal text-muted-foreground' : 'font-medium',
                          )}
                          data-testid={`notification-item-${n.id}-title`}
                        >
                          {view.title}
                        </p>
                        {/* `wrap-anywhere` (overflow-wrap: anywhere), not `break-words`
                          (overflow-wrap: break-word) — break-word is explicitly
                          excluded from min-content intrinsic-size calculations per the
                          CSS Text spec, so an unbreakable run (a wallet address, a long
                          link) still forces this flex-nested box to grow to fit it on
                          one line before break-word ever gets a chance to wrap.
                          wrap-anywhere factors mid-word breaks into that intrinsic-size
                          calculation, so the box actually stays inside the 320px
                          popover instead of growing past it. */}
                        {view.detail ? (
                          <p
                            // UX-L-1 (design review круг 1, #664): `tabular-nums`
                            // по `foundation.md` §4 — суммы/проценты в этой
                            // строке не должны «прыгать» на непропорциональных
                            // цифрах; влияет только на цифровые глифы, не на
                            // буквы вокруг них. `whitespace-pre-wrap`
                            // (COPY-H-6/COPY-M-3): `describeNotification`
                            // выносит причину отказа отдельной строкой (`\n`)
                            // — без этого класса браузер схлопнул бы перевод
                            // строки в пробел, и разделение исчезло бы молча.
                            className="mt-0.5 line-clamp-2 wrap-anywhere whitespace-pre-wrap text-xs tabular-nums text-muted-foreground"
                            data-testid={`notification-item-${n.id}-detail`}
                          >
                            {view.detail}
                          </p>
                        ) : null}
                        {/* Подпись кнопки — тоже из реестра. Отдельная строка, а
                          не настоящая вложенная кнопка: вся строка и так
                          кликабельна, а <button> внутри <button> — невалидный
                          HTML (та же причина, по которой корзина вынесена в
                          соседний элемент).

                          COPY-L-3 (copy-review круг 2, #664): здесь стояло
                          «Объекта больше нет» — строка, снятая кругом раньше
                          (COPY-M-4), то есть комментарий велел вернуть
                          снятое. Исчезнувший объект показывает, ЧТО именно
                          исчезло («Проект удалён», «Команда удалена», …), и
                          никуда не ведёт (§7.4); архивный — что он в архиве
                          (QA-M-3/QA-L-2). */}
                        {action ? (
                          <p
                            className={cn(
                              'mt-1 wrap-anywhere text-xs font-medium',
                              action.disabled ? 'text-muted-foreground/60' : 'text-primary',
                            )}
                            data-testid={`notification-item-${n.id}-action`}
                          >
                            {action.label}
                          </p>
                        ) : null}
                        <p className="mt-1 text-[11px] text-muted-foreground/70">
                          {formatRelativeTime(n.createdAt, locale)}
                        </p>
                      </div>
                      {!n.readAt ? (
                        <span
                          aria-hidden
                          className="mt-1 h-2 w-2 shrink-0 rounded-full bg-primary"
                        />
                      ) : null}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        deleteNotification.mutate(n.id)
                      }}
                      disabled={deleteNotification.isPending}
                      aria-label={t`Видалити сповіщення`}
                      title={t`Видалити сповіщення`}
                      // A small or touch screen: always visible and 44 px. A finger has no hover to reveal it.
                      className="mr-2 mt-3 inline-flex h-7 w-7 cursor-pointer max-lg:mr-0 max-lg:mt-1 max-lg:h-11 max-lg:w-11 max-lg:opacity-100 any-pointer-coarse:mr-0 any-pointer-coarse:mt-1 any-pointer-coarse:h-11 any-pointer-coarse:w-11 any-pointer-coarse:opacity-100 items-center justify-center rounded-md text-muted-foreground/60 opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover/notif:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
                      data-testid={`notification-item-${n.id}-delete`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {/* task-pending-screen §8 — единственная правка этого файла (позиция
            6 правит рендер по типу выше, TypeIcon — не толкаться). Виден и
            при пустом, и при непустом списке уведомлений: это не ещё одно
            уведомление, а постоянная точка выхода на «Ждут решения», не
            завязанная на unreadCount/isLoading. */}
        {/* UX-M-1 (PR #667 fix-round 3): the padding moved from the <footer>
            onto the <a>. It looked the same either way, but only the anchor is
            clickable — measured live at 16px tall, under WCAG 2.2 SC 2.5.8's
            24px and under the ≥44px this popup's own spec (§9.2) promised. */}
        <footer className="border-t border-border/50 text-center">
          <Link
            to="/pending"
            onClick={() => setOpen(false)}
            className="flex min-h-11 items-center justify-center gap-1 px-4 py-2.5 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            data-testid="notifications-bell-footer-pending-link"
          >
            <Trans>Усе, що чекає рішення</Trans>
            <ArrowRight className="h-3 w-3" aria-hidden />
          </Link>
        </footer>
      </PopoverContent>
    </Popover>
  )
}
