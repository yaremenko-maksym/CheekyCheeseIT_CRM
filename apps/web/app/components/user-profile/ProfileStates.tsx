import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { Link } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { CircleAlert, Lock, RefreshCw, UserX, WifiOff, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/context/auth'

export function Notice({
  icon: Icon,
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  tone = 'text-muted-foreground',
  title,
  children,
  action,
  testId,
  heading: Heading = 'h1',
}: {
  icon: LucideIcon
  tone?: string
  title: ReactNode
  children: ReactNode
  action: ReactNode
  testId: string
  /** `h2` beside a list, which has the heading of the page. */
  heading?: 'h1' | 'h2'
}) {
  return (
    <div data-testid={testId} className="px-4 py-7 sm:px-6">
      <div className="flex size-11 items-center justify-center rounded-xl border border-border bg-card">
        <Icon
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          className={`size-5 ${tone}`}
          aria-hidden
        />
      </div>
      <Heading className="mt-4 text-lg leading-6 font-semibold">{title}</Heading>
      <p className="mt-1 max-w-prose text-[15px] leading-5 text-muted-foreground">{children}</p>
      <div className="mt-4">{action}</div>
    </div>
  )
}

const ACTION = 'h-11 px-5'

/** Nothing about the person is said here, not even whose profile it is. */
export function ProfileNoAccess() {
  return (
    <Notice
      testId="profile-no-access"
      icon={Lock}
      title={<Trans>Немає доступу до профілю</Trans>}
      action={
        <Button asChild variant="secondary" className={ACTION}>
          <Link to="/">
            <Trans>На головну</Trans>
          </Link>
        </Button>
      }
    >
      <Trans>Якщо він потрібен для роботи, напишіть адміністратору</Trans>
    </Notice>
  )
}

export function ProfileNotFound() {
  const { user: viewer } = useAuth()
  return (
    <Notice
      testId="profile-not-found"
      icon={UserX}
      title={<Trans>Профіль не знайдено</Trans>}
      action={
        <Button asChild variant="secondary" className={ACTION}>
          <Link to="/">
            <Trans>На головну</Trans>
          </Link>
        </Button>
      }
    >
      {/* Nobody else has the list of users. */}
      {viewer?.role === 'ADMIN' ? (
        <Trans>Можливо, користувача архівовано. Перевірте фільтр «Архів» у списку</Trans>
      ) : (
        <Trans>Можливо, посилання застаріло або профіль недоступний.</Trans>
      )}
    </Notice>
  )
}

export function RetryButton({
  retrying,
  onRetry,
  ref,
}: {
  retrying: boolean
  onRetry: () => void
  ref?: Ref<HTMLButtonElement>
}) {
  return (
    <Button
      ref={ref}
      variant="secondary"
      className={`${ACTION} aria-disabled:cursor-default`}
      aria-disabled={retrying || undefined}
      aria-busy={retrying || undefined}
      onClick={() => !retrying && onRetry()}
    >
      <RefreshCw
        aria-hidden
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        className={retrying ? 'size-4 animate-spin motion-reduce:animate-none' : 'size-4'}
      />
      <Trans>Повторити</Trans>
    </Button>
  )
}

/** The profile was never loaded: with no connection it comes by itself, after an error on request. */
export function ProfileLoadFailed({
  online,
  retrying,
  onRetry,
}: {
  online: boolean
  retrying: boolean
  onRetry: () => void
}) {
  return (
    <div role="alert">
      <Notice
        testId="profile-load-failed"
        icon={online ? CircleAlert : WifiOff}
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        tone={online ? 'text-destructive' : 'text-amber-300'}
        title={
          online ? <Trans>Не вдалося завантажити профіль</Trans> : <Trans>Немає з’єднання</Trans>
        }
        action={<RetryButton retrying={retrying} onRetry={onRetry} />}
      >
        {online ? (
          <Trans>Спробуйте ще раз трохи пізніше.</Trans>
        ) : (
          <Trans>Перевірте з’єднання і спробуйте ще раз.</Trans>
        )}
      </Notice>
    </div>
  )
}

/** Over a profile that is in the cache: it can be read, and what is saved now will not arrive. */
export function ProfileOffline() {
  return (
    <p
      role="status"
      data-testid="profile-offline"
      className="mb-4 flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm leading-5"
    >
      <WifiOff aria-hidden className="size-4 shrink-0 text-amber-300" />
      <Trans>Немає з’єднання. Показано збережені дані, зміни зараз зберегти не вдасться.</Trans>
    </p>
  )
}

/** Over rows or a profile that did load once: the newest answer was a failure. */
export function StaleNotice({ query }: { query: { refetch: () => Promise<unknown> } }) {
  return (
    <div
      role="status"
      data-testid="profile-stale"
      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm leading-5"
    >
      <Trans>Не вдалося оновити. Показано дані, завантажені раніше.</Trans>
      <Retry query={query} />
    </div>
  )
}

function Retry({ query }: { query: { refetch: () => Promise<unknown> } }) {
  const [retrying, setRetrying] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  // When it helped, the pressed button goes away: the focus stays with the page or the pane.
  useLayoutEffect(
    () => {
      const own = button.current!
      return () => {
        if (document.activeElement !== own) return
        own.closest<HTMLElement>('[data-focus-holder]')?.focus({ preventScroll: true })
      }
    },
    // Stryker disable next-line ArrayDeclaration: equivalent, a constant list runs once
    [],
  )
  return (
    <RetryButton
      ref={button}
      retrying={retrying}
      onRetry={() => {
        setRetrying(true)
        void query.refetch().finally(() => setRetrying(false))
      }}
    />
  )
}

export function SectionEmpty({ children }: { children: ReactNode }) {
  return <p className="py-3 text-[15px] leading-5 text-muted-foreground">{children}</p>
}

/** The rows of a section did not come: that is not the same as there being none. */
export function SectionFailed({ query }: { query: { refetch: () => Promise<unknown> } }) {
  return (
    <div role="alert" className="space-y-3 py-3">
      <div className="space-y-1 text-[15px] leading-5">
        <p>
          <Trans>Не вдалося завантажити дані</Trans>
        </p>
        <p className="text-muted-foreground">
          <Trans>Спробуйте ще раз трохи пізніше.</Trans>
        </p>
      </div>
      <Retry query={query} />
    </div>
  )
}

export function SectionRowsSkeleton() {
  const { t } = useLingui()
  return (
    <div
      role="status"
      // Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's t() macro must read this descriptor as a literal at compile time; an instrumented literal misses the en entry and the dry run fails before any mutant
      aria-label={t({ message: `Завантаження`, context: `loading data` })}
      className="pt-11"
    >
      <div className="divide-y divide-border rounded-xl border border-border bg-card">
        {
          // Stryker disable next-line ArrayDeclaration,ArrowFunction: a hidden placeholder, only its shape
          [0, 1, 2].map((row) => (
            <div key={row} className="flex h-[58px] items-center gap-3 px-4">
              <Skeleton className="size-10 rounded-full" />
              <Skeleton className="h-4 w-40" />
            </div>
          ))
        }
      </div>
    </div>
  )
}

/** The geometry of the overview, so nothing moves when the data is there. */
export function OverviewSkeleton() {
  return (
    <div className="space-y-4" aria-hidden data-testid="profile-skeleton">
      {
        // Stryker disable next-line ArrayDeclaration,ArrowFunction: a hidden placeholder, only its shape
        [4, 2, 1].map((rows) => (
          <div key={rows}>
            <div className="flex h-11 items-center">
              <Skeleton className="h-3 w-20" />
            </div>
            <div className="rounded-xl border border-border bg-card sm:rounded-none sm:border-x-0 sm:border-b-0 sm:bg-transparent">
              {
                // Stryker disable next-line ObjectLiteral,ArrowFunction: a hidden placeholder, only its shape
                Array.from({ length: rows }, (_, row) => (
                  <div
                    key={row}
                    data-testid="profile-skeleton-row"
                    className="ml-4 flex h-[67px] flex-col justify-center gap-2 border-t border-border pr-4 first:h-[66px] first:border-t-0 sm:ml-0 sm:h-[45px] sm:flex-row sm:items-center sm:justify-start sm:gap-4 sm:first:h-[45px]"
                  >
                    <Skeleton className="h-3 w-24 sm:mr-12" />
                    <Skeleton className="h-4 w-48" />
                  </div>
                ))
              }
            </div>
          </div>
        ))
      }
    </div>
  )
}
