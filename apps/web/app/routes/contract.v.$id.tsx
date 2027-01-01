/**
 * Public contract check: `/contract/v/:id`, the target of the QR code on a signed contract PDF.
 *
 * The path is printed on contracts that people already hold, so it must not change. Like
 * `invoice.v.$transactionId.tsx` it lives outside the protected layout and uses a raw `fetch`
 * without credentials: the shared `api` instance would send a visitor to /login on a 401.
 */
import { useRef } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, FileQuestion, LoaderCircle, ShieldCheck } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { contractVerifyResponseSchema, formatDate, type ContractVerifyResponse } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { BrandMark } from '@/components/brand-mark'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

export const Route = createFileRoute('/contract/v/$id')({
  component: PublicContractVerifyPage,
})

// Dot access: Vite does not fold bracket access to `import.meta.env` in a production build.
const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3001/api'

/** `null` = no such contract (404) or a malformed id (400). Anything else unexpected throws. */
async function fetchContract(id: string): Promise<ContractVerifyResponse | null> {
  const res = await fetch(`${API_URL}/contracts/verify/${encodeURIComponent(id)}`, {
    credentials: 'omit',
  })
  if (res.status === 404 || res.status === 400) return null
  if (!res.ok) throw new Error()
  return contractVerifyResponseSchema.parse(await res.json())
}

function PublicContractVerifyPage() {
  const { id } = Route.useParams()
  const mainRef = useRef<HTMLElement>(null)
  const locale = useLocale()
  const {
    data,
    dataUpdatedAt,
    errorUpdatedAt,
    errorUpdateCount,
    isError,
    isFetching,
    isPending,
    refetch,
  } = useQuery({
    queryKey: ['contract-verify', id],
    queryFn: () => fetchContract(id),
    retry: false,
    // Offline the request fails and offers a retry, instead of waiting behind the skeleton.
    // Stryker disable next-line StringLiteral: with `retry: false` query-core only asks if the mode is 'online', so '' acts as 'always'
    networkMode: 'always',
  })
  // A retry puts the query back to pending; the failed card stays until there is an answer.
  const failed = isError || (isPending && errorUpdateCount > 0)
  // The moment of the answer on the screen, 0 until the first one.
  const checkedAt = failed ? errorUpdatedAt : dataUpdatedAt

  const retry = async () => {
    // A press while a check runs joins it and sends nothing.
    const { isSuccess } = await refetch({ cancelRefetch: false })
    // The answer replaces the card and its button: keep the keyboard focus on the page content.
    if (isSuccess) mainRef.current?.focus()
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border/60 bg-card/40 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-4 sm:px-6">
          <BrandMark className="h-9 w-9 shrink-0 text-primary" />
          <div>
            <p className="text-base font-semibold tracking-tight">CheekyCheeseIT</p>
            <h1 className="text-xs text-muted-foreground">
              <Trans>Перевірка контракту</Trans>
            </h1>
          </div>
        </div>
      </header>

      <main
        ref={mainRef}
        tabIndex={-1}
        className="mx-auto max-w-3xl px-4 py-8 outline-none sm:px-6"
      >
        <p role="status" className="sr-only">
          {isFetching ? (
            <Trans>Перевіряємо контракт</Trans>
          ) : failed ? (
            <Trans>Не вдалося перевірити контракт</Trans>
          ) : data ? (
            <Trans>Контракт підписано</Trans>
          ) : (
            <Trans>Контракт не знайдено</Trans>
          )}
        </p>
        {failed ? (
          <FailedState busy={isFetching} onRetry={() => void retry()} />
        ) : isPending ? (
          <LoadingState />
        ) : data ? (
          <SignedState data={data} />
        ) : (
          <NotFoundState />
        )}
      </main>

      {/* Hidden, not absent, during the first check: the line keeps its place. */}
      <footer
        data-pending={checkedAt === 0 || undefined}
        className="mx-auto max-w-3xl px-4 pb-8 pt-4 text-center text-xs text-muted-foreground data-pending:invisible sm:px-6"
      >
        <p className="flex flex-wrap justify-center gap-x-4">
          <span>CheekyCheeseIT CRM</span>
          <span>{formatDate(new Date(checkedAt), locale, 'dateTimeWithYear')}</span>
        </p>
      </footer>
    </div>
  )
}

function LoadingState() {
  return (
    // The heights of the two cards of `SignedState`, so that they do not move when the answer comes.
    <div className="space-y-6" data-testid="contract-verify-loading">
      <Skeleton className="h-[174px] w-full rounded-2xl sm:h-[130px]" />
      <Skeleton className="h-[115px] w-full rounded-xl" />
    </div>
  )
}

function NotFoundState() {
  return (
    <div
      data-testid="contract-verify-not-found"
      className="flex flex-col items-center rounded-2xl border border-border bg-card p-8 text-center sm:p-12"
    >
      <FileQuestion className="h-12 w-12 text-muted-foreground" aria-hidden />
      <h2 className="mt-4 text-lg font-semibold">
        <Trans>Контракт не знайдено</Trans>
      </h2>
      <p className="mt-2 max-w-md text-sm text-muted-foreground">
        <Trans>Перевірте посилання або відскануйте QR-код ще раз.</Trans>
      </p>
    </div>
  )
}

function FailedState({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
  return (
    <div
      data-testid="contract-verify-failed"
      className="flex flex-col items-center rounded-2xl border border-destructive/30 bg-destructive/5 p-8 text-center sm:p-12"
    >
      <AlertCircle className="h-12 w-12 text-destructive" aria-hidden />
      <h2 className="mt-4 text-lg font-semibold">
        <Trans>Не вдалося перевірити контракт</Trans>
      </h2>
      <p className="mt-2 max-w-md text-sm text-muted-foreground">
        <Trans>Спробуйте ще раз трохи пізніше.</Trans>
      </p>
      {/* `aria-disabled`, not `disabled`: a disabled button would lose the focus. */}
      <Button
        size="lg"
        className="relative mt-6 aria-disabled:cursor-progress"
        aria-disabled={busy || undefined}
        onClick={onRetry}
      >
        {busy && (
          <LoaderCircle
            aria-hidden
            data-testid="contract-verify-spinner"
            className="absolute left-2 animate-spin motion-reduce:animate-none"
          />
        )}
        <Trans>Повторити</Trans>
      </Button>
    </div>
  )
}

function SignedState({ data }: { data: ContractVerifyResponse }) {
  const locale = useLocale()
  return (
    <div className="space-y-6" data-testid="contract-verify-signed">
      <div className="flex flex-col items-center rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-8 text-center sm:flex-row sm:gap-6 sm:text-left">
        <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-300">
          <ShieldCheck className="h-9 w-9" aria-hidden />
        </div>
        <h2 className="mt-4 text-xl font-bold tracking-tight sm:mt-0 sm:text-2xl">
          <Trans>Контракт підписано</Trans>
        </h2>
      </div>

      <Card>
        <CardContent className="p-6">
          <dl className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/30 pb-3">
              <dt className="text-xs text-muted-foreground">
                <Trans>Номер контракту</Trans>
              </dt>
              <dd className="text-sm font-semibold">{data.contractNumber}</dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <dt className="text-xs text-muted-foreground">
                <Trans>Дата підписання</Trans>
              </dt>
              {/* `signedOn` is the UTC day, as on the PDF; 'long' prints a date-only value as it is. */}
              <dd className="text-sm">{formatDate(data.signedOn, locale, 'long')}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </div>
  )
}
