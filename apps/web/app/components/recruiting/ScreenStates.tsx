import type { ReactNode } from 'react'
import { CloudAlert, Lock, RefreshCw, WifiOff } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import { getAxiosStatus } from '@/lib/axios-utils'

// Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
export const STATE_BUTTON = 'mt-3.5 h-11 px-5 text-base font-semibold lg:pointer-fine:text-sm'
const NOTICE_ACTION =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'min-h-11 shrink-0 rounded-sm px-2 font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-6'

/** One centred block in place of the rows: icon tile, title, a line of text, the way out. */
export function StateBlock({
  icon: Icon,
  failed = false,
  area = false,
  heading: Heading = 'p',
  title,
  text,
  testId,
  children,
}: {
  icon: LucideIcon
  failed?: boolean
  /** From 1024 px the block draws the bordered area of the rows itself: nothing around it does. */
  area?: boolean
  /** `h1` where the block stands in place of a page that has no other heading. */
  heading?: 'h1' | 'p'
  title: ReactNode
  text?: ReactNode
  testId: string
  children?: ReactNode
}) {
  return (
    <div
      role={failed ? 'alert' : undefined}
      data-testid={testId}
      data-area={area || undefined}
      className="flex flex-col items-center px-8 pb-6 pt-12 text-center lg:data-area:rounded-xl lg:data-area:border lg:data-area:border-border lg:data-area:bg-card lg:data-area:pb-12"
    >
      <span className="flex size-13 items-center justify-center rounded-2xl border border-border bg-surface">
        <Icon
          aria-hidden
          className={failed ? 'size-6 text-destructive' : 'size-6 text-muted-foreground'}
        />
      </span>
      <Heading className="mt-4 text-[17px] font-semibold leading-6">{title}</Heading>
      {text ? (
        <p className="mt-1.5 max-w-75 text-[13px] leading-[18px] text-muted-foreground wrap-anywhere">
          {text}
        </p>
      ) : null}
      {children}
    </div>
  )
}

/** A refusal: this viewer may not read it, so what an earlier answer left in the cache is not shown. */
export const isRefusal = (error: unknown): boolean => getAxiosStatus(error) === 403

/** Nothing to show and no answer: offline, a refusal and a failure each have their own words. */
export function LoadFailure({
  heading = 'p',
  title,
  error,
  online,
  busy,
  onRetry,
  testId,
}: {
  heading?: 'h1' | 'p'
  /** «Не вдалося завантажити …»: what did not load. */
  title: ReactNode
  error: unknown
  online: boolean
  busy: boolean
  onRetry: () => void
  testId: string
}) {
  if (isRefusal(error)) {
    return (
      <StateBlock
        failed
        heading={heading}
        icon={Lock}
        testId={testId}
        title={<Trans>Немає доступу</Trans>}
        text={<Trans>Сервер не дозволив показати ці дані вашому обліковому запису.</Trans>}
      />
    )
  }
  if (!online) {
    return (
      <StateBlock
        failed
        heading={heading}
        icon={WifiOff}
        testId={testId}
        title={<Trans>Немає з’єднання</Trans>}
        text={<Trans>Дані з’являться, щойно з’єднання повернеться.</Trans>}
      />
    )
  }
  return (
    <StateBlock
      failed
      heading={heading}
      icon={CloudAlert}
      testId={testId}
      title={title}
      text={<Trans>Спробуйте ще раз трохи пізніше.</Trans>}
    >
      <Button
        type="button"
        variant="secondary"
        className={STATE_BUTTON}
        aria-busy={busy || undefined}
        onClick={onRetry}
      >
        <RefreshCw
          aria-hidden
          className="mr-2 size-4 in-aria-busy:animate-spin motion-reduce:animate-none"
        />
        <Trans>Повторити</Trans>
      </Button>
    </StateBlock>
  )
}

/** Old data stays on the screen; this line above it says why it may be old. */
export function StaleNotice({
  online,
  failed,
  busy,
  offlineText,
  onRetry,
}: {
  online: boolean
  failed: boolean
  busy: boolean
  offlineText: ReactNode
  onRetry: () => void
}) {
  if (online && !failed) return null
  return (
    <div
      role={online ? 'alert' : 'status'}
      data-testid={online ? 'stale-notice' : 'offline-notice'}
      className="flex items-start gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm leading-[18px]"
    >
      {online ? (
        <>
          <span className="flex-1 self-center">
            <Trans>Не вдалося оновити. Показано дані, завантажені раніше.</Trans>
          </span>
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
          {offlineText}
        </>
      )}
    </div>
  )
}
