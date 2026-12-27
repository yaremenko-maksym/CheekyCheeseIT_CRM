/**
 * Public invoice verification — `/invoice/v/:transactionId` (design v2, Task 1.4).
 * Spec: `docs/design/screens/public-invoice/public-invoice.md`.
 *
 * Reachable without authentication (the QR code on the signed PDF resolves
 * here). Raw `fetch` with `credentials: 'omit'`, not the shared axios
 * instance: that one carries credentials and a 401 → /login interceptor.
 * The page renders only the public projection; `mixedCurrency` is stripped at
 * parse time and never reaches the UI (open owner question, backlog item 83).
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  CircleAlert,
  CircleCheck,
  Clock,
  FileX,
  LoaderCircle,
  Printer,
  RotateCw,
  Share2,
  WifiOff,
} from 'lucide-react'
import { toast } from 'sonner'
import { Trans, useLingui } from '@lingui/react/macro'
import { i18n, type MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { formatDate, invoiceVerifyResponseSchema, type InvoiceVerifyResponse } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { formatAmount } from '@/lib/format-amount'
import { cn } from '@/lib/utils'
import { BrandMark } from '@/components/brand-mark'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { canonicalVerifyUrl, shareVerifyUrl } from './share'

// Dot access: bracket access to `import.meta.env.VITE_*` is not statically
// foldable by Vite (task-telemetry-env-gate hotfix).
const API_URL =
  // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: `import.meta.env` always exists under Vite and Vitest, so the guard (and its `typeof` comparison) is always true and its `true` variants are equivalent. The `false` variants are not equivalent: the `VITE_API_URL` test kills them, and they sit on this line only because the suppression is per line.
  (typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env.VITE_API_URL as string | undefined)
    : undefined) ?? 'http://localhost:3001/api'
const publicVerifySchema = invoiceVerifyResponseSchema.omit({ mixedCurrency: true })
type PublicVerify = Omit<InvoiceVerifyResponse, 'mixedCurrency'>

type VerifyFailure = 'unavailable' | 'network' | 'service'

class VerifyError extends Error {
  constructor(readonly kind: VerifyFailure) {
    super(kind)
  }
}

async function fetchVerify(transactionId: string): Promise<PublicVerify> {
  let res: Response
  try {
    res = await fetch(`${API_URL}/invoices/verify/${encodeURIComponent(transactionId)}`, {
      method: 'GET',
      credentials: 'omit',
    })
  } catch {
    throw new VerifyError('network')
  }
  // 400 malformed link and 404 (missing, unsigned, revoked) look the same to the reader.
  if (res.status === 400 || res.status === 404) throw new VerifyError('unavailable')
  if (!res.ok) throw new VerifyError('service')
  // Stryker disable next-line ArrowFunction: safeParse(undefined) fails exactly like safeParse(null).
  const parsed = publicVerifySchema.safeParse(await res.json().catch(() => null))
  if (!parsed.success) throw new VerifyError('service')
  return parsed.data
}

// Labels with `context`: the same uk source carries a different en wording elsewhere in the CRM.
const TYPE_LABEL = {
  // Stryker disable next-line all: a Lingui macro needs a literal argument; an instrumented one fails to compile.
  SENIOR_INCOME: msg({
    // Stryker disable next-line all: a Lingui macro needs a literal argument; an instrumented one fails to compile.
    message: 'Акт виконаних робіт (дохід сеньйора)',
    // Stryker disable next-line all: a Lingui macro needs a literal argument; an instrumented one fails to compile.
    context: 'public-invoice',
  }),
  SALARY: msg`Виплата зарплати`,
} satisfies Record<PublicVerify['type'], MessageDescriptor>

const STATUS_LABEL = {
  PENDING: msg`Очікує підпису контрагента`,
  SIGNED: msg`Підписано повністю`,
} satisfies Record<PublicVerify['status'], MessageDescriptor>

const ROLE_LABEL = {
  COMPANY: msg`Компанія`,
  COUNTERPARTY: msg`Контрагент`,
} satisfies Record<PublicVerify['signatures'][number]['role'], MessageDescriptor>

// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const SECTION = 'border-t border-border p-4 sm:px-6 print:px-0'
const ACTION =
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  'h-auto min-h-11 rounded-[12px] py-2 shadow-none ps-3.5 pe-2.5 text-base leading-5 font-semibold whitespace-normal focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-[3px] focus-visible:outline-primary'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const DOCUMENT = 'rounded-lg border border-border bg-card print:rounded-none print:border-0'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const SUMMARY = 'grid min-h-[108px] content-center gap-3 p-4 break-inside-avoid sm:p-6 print:px-0'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const NOTICE_ICON = 'mt-px size-5'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const MUTED = 'text-[15px] leading-5 text-muted-foreground'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const MONO = 'font-mono text-[12px]'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const WRAP = 'min-w-0 [overflow-wrap:anywhere]'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const ACTIONS = 'mb-4 grid grid-cols-2 gap-2 sm:grid-cols-[156px_120px] sm:justify-end print:hidden'

export function PublicInvoicePage({ transactionId }: { transactionId: string }) {
  const { t } = useLingui()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const retried = useRef(false)
  const query = useQuery<PublicVerify, VerifyError>({
    // Stryker disable next-line ArrayDeclaration,StringLiteral: cache key; one query per page, no second reader in unit scope.
    queryKey: ['invoice-verify', transactionId],
    queryFn: () => fetchVerify(transactionId),
    retry: false,
    staleTime: 60_000,
    // 'online' (the default) pauses a request made offline: a retry would then show the skeleton until reconnection.
    // Stryker disable next-line StringLiteral: query-core's canFetch() pauses only for the exact value 'online', so an empty string behaves as 'always' (equivalent mutant); the offline tests kill the removal of the option.
    networkMode: 'always',
  })
  // A retry of a never-successful query resets it to `pending`; keep the notice
  // (and the focused Retry button) on screen until the retry settles.
  const [retryingFrom, setRetryingFrom] = useState<VerifyFailure | null>(null)
  const busy = query.isFetching
  // A failure, including a background refresh, clears the rendered invoice.
  const failure = query.isError ? query.error.kind : busy ? retryingFrom : null
  const invoice = failure ? undefined : query.data
  const loading = query.status === 'pending' && !failure

  useEffect(() => {
    if (invoice && retried.current) {
      retried.current = false
      // Stryker disable next-line OptionalChaining: the h1 is always mounted when this effect runs.
      headingRef.current?.focus()
    }
  }, [invoice])

  const onRetry = () => {
    // Stryker disable next-line ConditionalExpression,LogicalOperator: refetch({ cancelRefetch: false }) also dedups an in-flight request.
    if (busy || !failure) return
    retried.current = true
    setRetryingFrom(failure)
    // Stryker disable next-line ObjectLiteral,BooleanLiteral: the guard above already blocks a second call while busy.
    void query.refetch({ cancelRefetch: false }).then((result) => {
      // A failed retry moves no focus, now or on a later background refresh.
      if (result.isError) retried.current = false
      setRetryingFrom(null)
    })
  }

  const onShare = async () => {
    const url = canonicalVerifyUrl(window.location.origin, transactionId)
    const outcome = await shareVerifyUrl(url, navigator)
    if (outcome === 'copied') toast.success(t`Посилання скопійовано`)
    if (outcome === 'failed')
      toast.error(t`Не вдалося поділитися. Скопіюйте посилання з адресного рядка.`)
  }

  const notices: Record<VerifyFailure, { title: string; help: string; icon: ReactNode }> = {
    unavailable: {
      title: t`Рахунок недоступний`,
      help: t`Перевірте посилання або QR-код. За потреби попросіть відправника надіслати актуальне посилання.`,
      icon: <FileX aria-hidden className={NOTICE_ICON} />,
    },
    network: {
      title: t`Немає з’єднання`,
      help: t`Перевірте інтернет-з’єднання та спробуйте ще раз.`,
      icon: <WifiOff aria-hidden className={NOTICE_ICON} />,
    },
    service: {
      title: t`Сервіс перевірки тимчасово недоступний`,
      help: t`Спробуйте ще раз трохи пізніше.`,
      icon: <CircleAlert aria-hidden className={NOTICE_ICON} />,
    },
  }
  // Stryker disable next-line all: a Lingui macro needs a literal argument.
  const retryLabel = t`Повторити`
  // A pending Retry keeps its label; the -ing word goes only to the status region.
  const announcement =
    loading || (failure && busy) ? t`Перевіряємо рахунок` : failure ? notices[failure].title : ''

  return (
    <div
      data-testid="invoice-verify-page"
      className="public-invoice min-h-dvh bg-background text-foreground"
    >
      <header className="border-b border-border bg-card print:border-0">
        <div className="mx-auto w-[min(100%_-_32px,800px)] sm:w-[min(100%_-_64px,800px)] print:w-full grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center sm:min-h-16">
          <div className="flex items-center gap-2">
            <BrandMark variant="flat" className="size-7 text-primary print:text-foreground" />
            <span aria-hidden className="hidden text-[15px] leading-5 font-semibold sm:inline">
              CheekyCheeseIT
            </span>
          </div>
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="col-start-2 text-center text-[17px] leading-[22px] font-semibold outline-none sm:col-start-3 sm:text-end"
          >
            <Trans>Перевірка рахунку</Trans>
          </h1>
          <span aria-hidden className="w-7 sm:hidden" />
        </div>
      </header>

      <p role="status" className="sr-only">
        {announcement}
      </p>

      <main
        className="mx-auto w-[min(100%_-_32px,800px)] sm:w-[min(100%_-_64px,800px)] print:w-full pt-6 pb-8 sm:py-8 print:pt-4 print:pb-0"
        aria-busy={loading || undefined}
      >
        <div
          data-testid="invoice-verify-actions"
          className={cn(ACTIONS, !invoice && 'invisible')}
          aria-hidden={!invoice || undefined}
          inert={!invoice || undefined}
        >
          <Button className={ACTION} onClick={() => void onShare()}>
            <Share2 aria-hidden />
            <Trans>Поділитися</Trans>
          </Button>
          <Button variant="secondary" className={ACTION} onClick={() => window.print()}>
            <Printer aria-hidden />
            <Trans>Друк</Trans>
          </Button>
        </div>

        {loading ? (
          <LoadingDocument />
        ) : failure ? (
          <section
            data-testid="invoice-verify-error"
            className="rounded-lg border border-border bg-card print:rounded-none print:border-0 grid grid-cols-[20px_minmax(0,1fr)] gap-3 p-4 sm:px-6 print:hidden"
          >
            {notices[failure].icon}
            <div className="min-w-0">
              <h2
                data-testid="invoice-verify-error-message"
                className="text-[20px] leading-[26px] font-semibold tracking-[-0.01em]"
              >
                {notices[failure].title}
              </h2>
              <p className="mt-1 text-[15px] leading-5 text-muted-foreground">
                {notices[failure].help}
              </p>
              {failure !== 'unavailable' && (
                <Button
                  className="h-auto min-h-11 rounded-[12px] py-2 shadow-none ps-3.5 pe-2.5 text-base leading-5 font-semibold whitespace-normal focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-[3px] focus-visible:outline-primary mt-3"
                  aria-disabled={busy || undefined}
                  aria-busy={busy || undefined}
                  onClick={onRetry}
                >
                  {busy ? (
                    <LoaderCircle
                      aria-hidden
                      data-testid="invoice-verify-retry-spinner"
                      className="animate-spin motion-reduce:animate-none"
                    />
                  ) : (
                    <RotateCw aria-hidden />
                  )}
                  {retryLabel}
                </Button>
              )}
            </div>
          </section>
        ) : invoice ? (
          <InvoiceDocument invoice={invoice} checkedAt={query.dataUpdatedAt} />
        ) : null}
      </main>
    </div>
  )
}

function InvoiceDocument({ invoice, checkedAt }: { invoice: PublicVerify; checkedAt: number }) {
  const { t } = useLingui()
  const locale = useLocale()
  const detailsId = useId()
  const signaturesId = useId()
  const signed = invoice.status === 'SIGNED'
  const checked = new Date(checkedAt)
  const columns = [
    t`Сторона`,
    // Stryker disable next-line all: a Lingui macro needs a literal argument; an instrumented one fails to compile.
    t({ message: 'Підписант', context: 'public-invoice' }),
    // Stryker disable next-line all: a Lingui macro needs a literal argument; an instrumented one fails to compile.
    t({ message: 'Дата підпису', context: 'public-invoice' }),
    t`Хеш PDF`,
  ]

  const amount = formatAmount(invoice.amount, invoice.currency)

  return (
    <article
      data-testid="invoice-verify-success"
      className="rounded-lg border border-border bg-card print:rounded-none print:border-0 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200"
    >
      <div className={SUMMARY}>
        <p
          data-testid="invoice-verify-status-heading"
          className="text-[13px] leading-[18px] inline-flex items-center gap-1.5 justify-self-start rounded-full bg-surface px-2 py-1 print:bg-transparent print:px-0"
        >
          {signed ? (
            <CircleCheck
              aria-hidden
              data-testid="invoice-verify-icon-signed"
              className="size-4 text-emerald-400 print:text-foreground"
            />
          ) : (
            <Clock aria-hidden className="size-4 text-muted-foreground" />
          )}
          {i18n._(STATUS_LABEL[invoice.status])}
        </p>
        <p className="flex min-h-[34px] flex-wrap items-baseline justify-between gap-x-2">
          <span className={MUTED}>
            <Trans>Сума</Trans>
          </span>
          <strong
            data-testid="invoice-verify-amount"
            className={cn(
              // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
              'ms-auto min-w-0 text-end text-[28px] leading-[34px] font-bold tracking-[-0.02em] tabular-nums [overflow-wrap:anywhere]',
              // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout only; happy-dom computes no layout, `public-invoice.spec.ts` measures it.
              amount.length > 16 && 'max-[413px]:text-[24px] max-[374px]:text-[22px]',
            )}
          >
            {amount}
          </strong>
        </p>
      </div>

      <section aria-labelledby={detailsId} className={SECTION}>
        <h2 id={detailsId} className="mb-2 text-[17px] leading-[22px] font-semibold">
          <Trans>Деталі рахунку</Trans>
        </h2>
        <dl className="text-[15px] leading-5">
          <DetailRow label={t`Тип`}>{i18n._(TYPE_LABEL[invoice.type])}</DetailRow>
          <DetailRow label={t`ID транзакції`}>
            <code className={MONO}>{invoice.transactionId}</code>
          </DetailRow>
        </dl>
      </section>

      <section aria-labelledby={signaturesId} className={SECTION}>
        <h2
          id={signaturesId}
          data-testid="invoice-verify-signatures-count"
          className="mb-2 text-[17px] leading-[22px] font-semibold"
        >
          <Trans>Підписи ({invoice.signatures.length} з 2)</Trans>
        </h2>
        {invoice.signatures.length === 0 ? (
          <p className={MUTED}>
            <Trans>Підписів немає</Trans>
          </p>
        ) : (
          // CSS changes the presentation only; explicit roles keep table semantics
          // once `display` is no longer `table`.
          <table
            role="table"
            aria-labelledby={signaturesId}
            data-testid="invoice-verify-signatures-table"
            className="block w-full text-[15px] leading-5"
          >
            <thead role="rowgroup" className="sr-only sm:not-sr-only sm:block">
              <tr
                role="row"
                className="text-[13px] leading-[18px] sm:grid sm:grid-cols-[112px_minmax(0,1fr)_156px_100px] sm:gap-3 border-b border-border py-2 text-muted-foreground"
              >
                {columns.map((label) => (
                  <th
                    key={label}
                    role="columnheader"
                    scope="col"
                    className="text-start font-normal"
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody role="rowgroup" className="block divide-y divide-border">
              {invoice.signatures.map((s, i) => (
                <tr
                  key={i}
                  role="row"
                  className="grid gap-1.5 py-3 break-inside-avoid sm:grid sm:grid-cols-[112px_minmax(0,1fr)_156px_100px] sm:gap-3"
                >
                  <SigCell label={columns[0]}>{i18n._(ROLE_LABEL[s.role])}</SigCell>
                  <SigCell label={columns[1]}>{s.signerName}</SigCell>
                  <SigCell label={columns[2]}>
                    <time dateTime={s.signedAt} className="text-[13px] leading-[18px] tabular-nums">
                      {formatDate(s.signedAt, locale, 'dateTimeWithYear')}
                    </time>
                  </SigCell>
                  <SigCell label={columns[3]}>
                    <code className={MONO}>{s.pdfHashShort}</code>
                  </SigCell>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <footer className="text-[13px] leading-[18px] flex min-h-[52px] flex-wrap justify-between gap-x-4 gap-y-0.5 border-t border-border p-4 text-muted-foreground sm:px-6 print:px-0">
        <span>
          <Trans>CheekyCheeseIT CRM</Trans>
        </span>
        <time
          dateTime={checked.toISOString()}
          data-testid="invoice-verify-checked-at"
          className="tabular-nums"
        >
          {formatDate(checked, locale, 'dateTimeWithYear')}
        </time>
      </footer>
    </article>
  )
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-h-[38px] grid-cols-[100px_minmax(0,1fr)] gap-3 border-border py-2 break-inside-avoid not-first:border-t sm:grid-cols-[148px_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={WRAP}>{children}</dd>
    </div>
  )
}

function SigCell({ label, children }: { label: string | undefined; children: ReactNode }) {
  return (
    <td role="cell" className="grid grid-cols-[100px_minmax(0,1fr)] items-baseline gap-3 sm:block">
      <span aria-hidden className="text-[13px] leading-[18px] text-muted-foreground sm:hidden">
        {label}
      </span>
      <span className={WRAP}>{children}</span>
    </td>
  )
}

function LoadingDocument() {
  return (
    <article
      data-testid="invoice-verify-loading"
      aria-hidden
      // The outline of a document that has not come is not a document: it never prints.
      className={cn(DOCUMENT, 'print:hidden')}
    >
      <LoadingBody />
    </article>
  )
}

/** One grey line of the loading page. */
function Line({ className }: { className: string }) {
  return (
    <Skeleton
      // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
      className={cn('my-[3px] h-3 max-w-full', className)}
    />
  )
}

function SignatureLines() {
  return (
    <>
      <div className="grid min-h-5 grid-cols-[100px_minmax(0,1fr)] gap-3 max-[351px]:min-h-[25px] sm:block">
        <span className="sm:hidden">
          <Line className="w-16" />
        </span>
        <Line className="w-[76px]" />
      </div>
      <div className="grid min-h-5 grid-cols-[100px_minmax(0,1fr)] gap-3 max-[351px]:min-h-[25px] sm:block">
        <span className="sm:hidden">
          <Line className="w-16" />
        </span>
        <Line className="w-[132px]" />
      </div>
      <div className="grid min-h-5 grid-cols-[100px_minmax(0,1fr)] gap-3 max-[351px]:min-h-[25px] sm:block">
        <span className="sm:hidden">
          <Line className="w-16" />
        </span>
        <Line className="w-[118px]" />
      </div>
      <div className="grid min-h-5 grid-cols-[100px_minmax(0,1fr)] gap-3 max-[351px]:min-h-[25px] sm:block">
        <span className="sm:hidden">
          <Line className="w-16" />
        </span>
        <Line className="w-[58px]" />
      </div>
    </>
  )
}

/** Neutral placeholders in the same tracks and row heights as the two-signature reference. */
function LoadingBody() {
  return (
    <>
      <div className={SUMMARY}>
        <div className="inline-flex items-center gap-1.5 justify-self-start rounded-full bg-surface px-2 py-1 print:bg-transparent print:px-0">
          <Line className="w-[136px]" />
        </div>
        <div className="flex min-h-[34px] items-baseline justify-between gap-2">
          <Line className="w-11" />
          <Line className="h-6 w-[156px]" />
        </div>
      </div>
      <div className={SECTION}>
        <div className="mb-2 flex min-h-[22px] items-center">
          <Line className="h-4 w-[126px]" />
        </div>
        <div>
          <div className="grid min-h-[38px] grid-cols-[100px_minmax(0,1fr)] gap-3 border-border py-2 break-inside-avoid not-first:border-t sm:grid-cols-[148px_minmax(0,1fr)] max-[351px]:min-h-[76px]">
            <Line className="w-[66px]" />
            <Line className="h-[34px] w-[272px] sm:h-3" />
          </div>
          <div className="grid grid-cols-[100px_minmax(0,1fr)] gap-3 border-border py-2 break-inside-avoid not-first:border-t sm:grid-cols-[148px_minmax(0,1fr)] min-h-[59px] sm:min-h-[38px]">
            <Line className="w-[66px]" />
            <Line className="h-7 w-[262px] sm:h-3" />
          </div>
        </div>
      </div>
      <div className={SECTION}>
        <div className="mb-2 flex min-h-[22px] items-center">
          <Line className="h-4 w-[122px]" />
        </div>
        <div className="sm:grid sm:grid-cols-[112px_minmax(0,1fr)_156px_100px] sm:gap-3 hidden min-h-[35px] items-center border-b border-border py-2">
          <span>
            <Line className="w-[62px]" />
          </span>
          <span>
            <Line className="w-[62px]" />
          </span>
          <span>
            <Line className="w-[62px]" />
          </span>
          <span>
            <Line className="w-[62px]" />
          </span>
        </div>
        <div className="grid content-start gap-1.5 py-3 min-h-[123px] max-[351px]:min-h-[143px] sm:min-h-[45px] sm:grid sm:grid-cols-[112px_minmax(0,1fr)_156px_100px] sm:gap-3">
          <SignatureLines />
        </div>
        <div className="grid content-start gap-1.5 py-3 min-h-[124px] border-t border-border max-[351px]:min-h-[144px] sm:min-h-[46px] sm:grid sm:grid-cols-[112px_minmax(0,1fr)_156px_100px] sm:gap-3">
          <SignatureLines />
        </div>
      </div>
      <div className="flex min-h-[52px] flex-wrap justify-between gap-x-4 gap-y-0.5 border-t border-border p-4 text-muted-foreground sm:px-6 print:px-0 max-[351px]:min-h-[89px] max-[351px]:content-start">
        <Line className="w-[210px]" />
        <Line className="w-[126px]" />
      </div>
    </>
  )
}
