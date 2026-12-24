import type { ReactNode } from 'react'
import { Briefcase, Clock, CloudAlert, RefreshCw, SearchX, WifiOff, XCircle } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import type { ProjectStatusFilter } from '../constants'

export const STATE_BUTTON =
  'mt-3.5 h-11 px-5 text-base font-semibold motion-safe:aria-busy:[&>svg]:animate-spin lg:pointer-fine:text-sm'
const NOTICE_ACTION =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'min-h-11 shrink-0 rounded-sm px-2 font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-6'

/** One centred block in place of the rows: icon tile, title, a line of text, the way out. */
export function StateBlock({
  icon: Icon,
  failed = false,
  title,
  titleAs: Title = 'p',
  text,
  testId,
  children,
}: {
  icon: LucideIcon
  failed?: boolean
  title: ReactNode
  /** `h1` where the page has no other heading. */
  titleAs?: 'h1' | 'p' | undefined
  text?: ReactNode
  testId: string
  children?: ReactNode
}) {
  return (
    <div
      role={failed ? 'alert' : undefined}
      data-testid={testId}
      className="flex flex-col items-center px-8 pb-6 pt-12 text-center"
    >
      <span className="flex size-13 items-center justify-center rounded-2xl border border-border bg-surface">
        <Icon
          aria-hidden
          className={failed ? 'size-6 text-destructive' : 'size-6 text-muted-foreground'}
        />
      </span>
      <Title className="mt-4 text-[17px] font-semibold leading-6">{title}</Title>
      {text ? (
        <p className="mt-1.5 max-w-75 text-[13px] leading-[18px] text-muted-foreground wrap-anywhere">
          {text}
        </p>
      ) : null}
      {children}
    </div>
  )
}

/** Nothing to show and no answer: offline has its own words, a refusal and silence share one. */
export function ProjectsLoadFailure({
  online,
  busy,
  onRetry,
}: {
  online: boolean
  busy: boolean
  onRetry: () => void
}) {
  if (!online) {
    return (
      <StateBlock
        icon={WifiOff}
        testId="projects-offline-empty"
        title={<Trans>Немає з’єднання</Trans>}
        text={<Trans>Список проєктів з’явиться, щойно з’єднання повернеться.</Trans>}
      />
    )
  }
  return (
    <StateBlock
      failed
      icon={CloudAlert}
      testId="projects-fetch-error"
      title={<Trans>Не вдалося завантажити проєкти</Trans>}
      text={<Trans>Спробуйте ще раз трохи пізніше.</Trans>}
    >
      <Button
        type="button"
        variant="secondary"
        className={STATE_BUTTON}
        aria-busy={busy || undefined}
        onClick={onRetry}
      >
        <RefreshCw aria-hidden className="mr-2 size-4" />
        <Trans>Повторити</Trans>
      </Button>
    </StateBlock>
  )
}

/** What a search looked through: the view it was typed in. */
const SEARCHED_MESSAGES = {
  ACTIVE: msg`Пошук «{query}» серед активних`,
  PENDING: msg`Пошук «{query}» серед тих, що очікують рішення`,
  REJECTED: msg`Пошук «{query}» серед відхилених`,
  ARCHIVED: msg`Пошук «{query}» в архіві`,
} satisfies Record<ProjectStatusFilter, MessageDescriptor>

/** The list has answered and there is no row: say why, and what the way out is. */
export function ProjectsEmpty({
  view,
  total,
  query,
  owner,
  isAdmin,
  canCreate,
  onReset,
}: {
  view: ProjectStatusFilter
  /** Rows of this view before search and filter. */
  total: number
  query: string
  /** The name of the person the list is narrowed to. */
  owner: string | undefined
  isAdmin: boolean
  canCreate: boolean
  onReset: () => void
}) {
  const { t, i18n } = useLingui()
  if (total > 0) {
    return (
      <StateBlock
        icon={SearchX}
        testId="projects-no-match"
        title={<Trans>Нічого не знайдено</Trans>}
        text={
          <>
            {query ? (
              <span className="block">{i18n._(SEARCHED_MESSAGES[view].id, { query })}</span>
            ) : null}
            {owner ? (
              <span className="block">
                <Trans>Відповідальний: {owner}</Trans>
              </span>
            ) : null}
          </>
        }
      >
        <Button type="button" variant="secondary" className={STATE_BUTTON} onClick={onReset}>
          <Trans>Скинути фільтри</Trans>
        </Button>
      </StateBlock>
    )
  }
  switch (view) {
    case 'ARCHIVED':
      return <StateBlock icon={Briefcase} testId="projects-empty" title={t`Архів порожній`} />
    case 'PENDING':
      return (
        <StateBlock
          icon={Clock}
          testId="projects-empty"
          title={
            isAdmin
              ? t`Немає проєктів, що очікують рішення`
              : t`Немає проєктів, що очікують вашого рішення`
          }
        />
      )
    case 'REJECTED':
      return (
        <StateBlock icon={XCircle} testId="projects-empty" title={t`Відхилених проєктів немає`} />
      )
    case 'ACTIVE':
      return (
        <StateBlock
          icon={Briefcase}
          testId="projects-empty"
          title={t`Проєктів поки немає`}
          text={
            canCreate
              ? t`Створіть перший проєкт, щоб призначити сеньйора й джуніорів.`
              : t`Тут з’являться проєкти, до яких вас додасть адміністратор.`
          }
        />
      )
  }
}

const NOTICES = {
  list: {
    stale: msg`Не вдалося оновити список. Показано проєкти, завантажені раніше.`,
    offline: msg`Немає з’єднання. Показано останні завантажені проєкти. Зміни зараз не збережуться.`,
  },
  project: {
    stale: msg`Не вдалося оновити проєкт. Показано дані, завантажені раніше.`,
    offline: msg`Немає з’єднання. Показано останні завантажені дані. Зміни зараз не збережуться.`,
  },
  mine: {
    stale: msg`Не вдалося оновити проєкт. Показано дані, завантажені раніше.`,
    offline: msg`Немає з’єднання. Показано останні завантажені дані. Паролі зараз недоступні.`,
  },
  decisions: {
    stale: msg`Не вдалося оновити список. Показано рішення, завантажені раніше.`,
    offline: msg`Немає з’єднання. Показано останній список. Рішення зараз не збережуться.`,
  },
}

/** Old data stays on the screen; this line above it says why it may be old. */
export function ProjectsNotice({
  of = 'list',
  online,
  failed,
  busy,
  onRetry,
}: {
  of?: keyof typeof NOTICES
  online: boolean
  failed: boolean
  busy: boolean
  onRetry: () => void
}) {
  const { i18n } = useLingui()
  if (online && !failed) return null
  return (
    <div
      role={online ? 'alert' : 'status'}
      data-testid={online ? 'projects-stale' : 'projects-offline'}
      className="flex items-start gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm leading-[18px]"
    >
      {online ? (
        <>
          <span className="flex-1 self-center">{i18n._(NOTICES[of].stale)}</span>
          <button
            type="button"
            aria-busy={busy || undefined}
            onClick={onRetry}
            className={NOTICE_ACTION}
          >
            <Trans>Повторити</Trans>
          </button>
        </>
      ) : (
        <>
          <WifiOff aria-hidden className="mt-px size-4 shrink-0 text-amber-400" />
          {i18n._(NOTICES[of].offline)}
        </>
      )}
    </div>
  )
}
