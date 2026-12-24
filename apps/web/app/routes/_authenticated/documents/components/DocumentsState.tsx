import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Archive, CloudAlert, FolderOpen, RefreshCw, SearchX, WifiOff } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { DocumentFilters } from '../documents-list'
import { SECTION_MESSAGES } from '../messages'
import type { Role } from '../types'

const FINANCE_LINK =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class; the E2E measures it
  'mt-4 inline-flex min-h-11 items-center rounded-sm text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
// Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class; the E2E measures it
const BUTTON = 'mt-4 h-11 px-5 lg:pointer-fine:h-9'

function StateBlock({
  icon: Icon,
  tone,
  title,
  children,
  ...rest
}: {
  icon: LucideIcon
  tone?: 'destructive'
  title: ReactNode
  children?: ReactNode
  role?: 'alert'
  'data-testid'?: string
}) {
  return (
    <div {...rest} className="flex flex-col items-center px-6 py-12 text-center">
      <span className="flex size-11 items-center justify-center rounded-xl border border-border bg-card">
        <Icon
          aria-hidden
          className={cn(
            // Stryker disable next-line StringLiteral: only a size, which no unit test can see
            'h-5 w-5',
            tone
              ? // Stryker disable next-line StringLiteral: only a colour, which no unit test can see
                'text-destructive'
              : // Stryker disable next-line StringLiteral: only a colour, which no unit test can see
                'text-muted-foreground',
          )}
        />
      </span>
      <p className="mt-4 text-base font-semibold">{title}</p>
      {children}
    </div>
  )
}

function Line({ children }: { children: ReactNode }) {
  return <p className="mt-1 max-w-80 text-[13px] leading-5 text-muted-foreground">{children}</p>
}

/** No data: offline has its own words, everything else is a server that did not answer. */
export function DocumentsLoadFailure({
  online,
  busy,
  onRetry,
}: {
  online: boolean
  busy: boolean
  onRetry: () => void
}) {
  return online ? (
    <StateBlock
      role="alert"
      icon={CloudAlert}
      tone="destructive"
      title={<Trans>Не вдалося завантажити документи</Trans>}
    >
      <Line>
        <Trans>Сервер не відповів. Нічого не змінено. Спробуйте ще раз.</Trans>
      </Line>
      <Button
        type="button"
        variant="secondary"
        className={BUTTON}
        aria-busy={busy || undefined}
        onClick={onRetry}
      >
        <RefreshCw
          aria-hidden
          className={cn(
            // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class
            'mr-2 h-4 w-4 motion-reduce:animate-none',
            // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: motion only; `aria-busy` carries the state
            busy && 'animate-spin',
          )}
        />
        <Trans>Повторити</Trans>
      </Button>
    </StateBlock>
  ) : (
    <StateBlock icon={WifiOff} title={<Trans>Немає з’єднання</Trans>}>
      <Line>
        <Trans>Список документів з’явиться, щойно з’єднання повернеться.</Trans>
      </Line>
    </StateBlock>
  )
}

/** The list came back with nothing to draw: say why, and what the way out is. */
export function DocumentsEmpty({
  role,
  query,
  filters,
  owner,
  onReset,
}: {
  role: Role
  query: string
  filters: DocumentFilters
  /** The name of the owner filter's person. */
  owner: string | undefined
  onReset: () => void
}) {
  const { i18n } = useLingui()
  const { category } = filters
  const narrowed = query !== '' || filters.ownerId !== 'ALL'

  if (!narrowed && filters.archive && category === 'ALL') {
    return (
      <StateBlock
        icon={Archive}
        data-testid="documents-empty-archive"
        title={<Trans>В архіві порожньо</Trans>}
      >
        <Line>
          <Trans>Тут з’являться видалені документи.</Trans>
        </Line>
      </StateBlock>
    )
  }
  if (!narrowed && !filters.archive) {
    if (category === 'RECEIPT' || category === 'INVOICE') {
      const receipts = category === 'RECEIPT'
      return (
        <StateBlock
          icon={FolderOpen}
          data-testid={receipts ? 'documents-empty-receipts' : 'documents-empty-invoices'}
          title={receipts ? <Trans>Ще немає чеків</Trans> : <Trans>Ще немає рахунків</Trans>}
        >
          <Line>
            {receipts ? (
              <Trans>
                Чеки додаються в розділі «Фінанси» під час створення транзакції або пізніше, у самій
                транзакції.
              </Trans>
            ) : (
              <Trans>Рахунки створюються автоматично після оплати транзакцій.</Trans>
            )}
          </Line>
          <Link to="/finance" className={FINANCE_LINK}>
            <Trans>Перейти до Фінансів</Trans>
          </Link>
        </StateBlock>
      )
    }
    if (category === 'AVATAR' || category === 'LOGO') {
      const avatars = category === 'AVATAR'
      return (
        <StateBlock
          icon={FolderOpen}
          data-testid={avatars ? 'documents-empty-avatars' : 'documents-empty-logos'}
          title={avatars ? <Trans>Немає аватарів</Trans> : <Trans>Немає логотипів</Trans>}
        >
          <Line>
            {avatars ? (
              <Trans>Аватари додають у профілях користувачів.</Trans>
            ) : (
              <Trans>Логотипи додають у налаштуваннях проєктів.</Trans>
            )}
          </Line>
        </StateBlock>
      )
    }
    if (category === 'ALL') {
      return (
        <StateBlock
          icon={FolderOpen}
          data-testid="documents-empty-generic"
          title={<Trans>Ще немає документів</Trans>}
        >
          {role === 'JUNIOR' ? (
            <Line>
              <Trans>
                Тут з’являться ваші договори й рахунки, а також резюме та скани, які ви додасте.
              </Trans>
            </Line>
          ) : role === 'HR' ? (
            <Line>
              <Trans>Тут з’являться резюме й скани, які ви додасте.</Trans>
            </Line>
          ) : role === 'MANAGER' ? null : (
            <Line>
              <Trans>Тут з’являться резюме, скани й договори, які ви додасте.</Trans>
            </Line>
          )}
        </StateBlock>
      )
    }
  }

  // Stryker disable next-line ConditionalExpression,StringLiteral: for the types; the table has no name for `ALL`, and Lingui answers a missing message with nothing
  const categoryName = category === 'ALL' ? null : i18n._(SECTION_MESSAGES[category])
  return (
    <StateBlock
      icon={SearchX}
      data-testid="documents-empty-no-results"
      title={<Trans>Нічого не знайдено</Trans>}
    >
      {query || categoryName ? (
        <Line>
          {query && categoryName ? (
            <Trans>
              Пошук «{query}» у категорії «{categoryName}»
            </Trans>
          ) : query ? (
            <Trans>Пошук «{query}»</Trans>
          ) : (
            <Trans>Категорія «{categoryName}»</Trans>
          )}
        </Line>
      ) : null}
      {owner ? (
        <Line>
          <Trans>Власник: {owner}</Trans>
        </Line>
      ) : null}
      <Button type="button" variant="secondary" className={BUTTON} onClick={onReset}>
        <Trans>Скинути фільтри</Trans>
      </Button>
    </StateBlock>
  )
}
