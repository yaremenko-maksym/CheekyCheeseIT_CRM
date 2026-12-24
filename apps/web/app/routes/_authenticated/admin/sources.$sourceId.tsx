import type { ReactNode } from 'react'
import { useForm } from '@tanstack/react-form'
import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowRight, ChevronLeft, Loader2 } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import {
  createJobSourceNoteSchema,
  JOB_SOURCE_NOTE_MAX,
  type JobSourceDetailDto,
  type JobSourceRunDto,
  type JobSourceTimelineEventDto,
} from '@crm/shared'
import { HealthStateHelp } from '@/components/job-sourcing/HealthStateHelp'
import { SourceTypeName } from '@/components/job-sourcing/SourceTypeName'
import {
  outcomeBadgeVariant,
  stateBadgeVariant,
  useSourceHealthLabels,
} from '@/components/job-sourcing/use-source-health-labels'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useAddJobSourceNote, useJobSourceDetail } from '@/hooks/use-job-source-admin'
import { useOfflineRefusal } from '@/hooks/use-offline-refusal'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { useRoutePending } from '@/hooks/use-route-pending'
import { getUserFacingErrorMessage, hasNoAnswer } from '@/lib/axios-utils'
import { LoadFailed, StaleNotice } from './components/publish/LoadFailed'

export const Route = createFileRoute('/_authenticated/admin/sources/$sourceId')({
  component: SourceDetailPage,
})

type Format = (iso: string) => string

function useDateTime(): Format {
  const { i18n } = useLingui()
  return (iso) =>
    new Intl.DateTimeFormat(i18n.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    )
}

function Pill(props: BadgeProps) {
  return <Badge {...props} className="h-[22px] rounded-full px-2 font-medium" />
}

function RunRow({ run, fmt }: { run: JobSourceRunDto; fmt: Format }) {
  const { outcomeLabel } = useSourceHealthLabels()
  return (
    <li
      className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 px-4 py-3 text-[13px] leading-[18px] sm:grid-cols-[152px_104px_minmax(0,1fr)]"
      data-testid="job-source-run-row"
    >
      <span className="text-sm font-medium tabular-nums">{fmt(run.startedAt)}</span>
      <span>
        <Pill variant={outcomeBadgeVariant(run.outcome)}>{outcomeLabel(run.outcome)}</Pill>
      </span>
      <span className="flex min-w-0 flex-col gap-0.5 text-muted-foreground tabular-nums max-sm:col-span-2">
        <span>
          <Trans>
            отримано {run.received ?? 0}, нових {run.created ?? 0}, відхилено {run.invalid ?? 0}
          </Trans>
        </span>
        <span className="flex flex-wrap gap-x-3 empty:hidden">
          {run.lastHttpStatus !== null && <span>HTTP {run.lastHttpStatus}</span>}
          {run.adapterVersion && (
            <span className="[overflow-wrap:anywhere]">
              <Trans>адаптер {run.adapterVersion}</Trans>
            </span>
          )}
        </span>
      </span>
    </li>
  )
}

function EventRow({ event, fmt }: { event: JobSourceTimelineEventDto; fmt: Format }) {
  const { stateLabel, reasonLabel, correlationLabel } = useSourceHealthLabels()
  const correlation = correlationLabel(event.correlation, {
    adapterVersion: event.adapterVersion,
    configVersion: event.configVersion,
  })

  return (
    <li
      className="grid gap-x-4 gap-y-1.5 px-4 py-3 text-[13px] leading-[18px] text-muted-foreground sm:grid-cols-[152px_minmax(0,1fr)]"
      data-testid="job-source-event-row"
      data-event-kind={event.kind}
    >
      <span className="tabular-nums">{fmt(event.at)}</span>
      {event.kind === 'TRANSITION' ? (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            {event.fromState && (
              <>
                <span>{stateLabel(event.fromState)}</span>
                <ArrowRight aria-hidden className="h-3.5 w-3.5" />
              </>
            )}
            <Pill variant={stateBadgeVariant(event.toState)}>{stateLabel(event.toState)}</Pill>
          </span>
          {event.reasonCode && <span>{reasonLabel(event.reasonCode)}</span>}
          {correlation && <span className="[overflow-wrap:anywhere]">{correlation}</span>}
          {event.errorSample && (
            <span className="font-mono text-xs [overflow-wrap:anywhere]">{event.errorSample}</span>
          )}
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="[overflow-wrap:anywhere]">
            {event.actorName ? <Trans>Нотатка: {event.actorName}</Trans> : <Trans>Нотатка</Trans>}
          </span>
          <span className="text-[15px] leading-[22px] whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
            {event.note}
          </span>
        </div>
      )}
    </li>
  )
}

function NoteForm({ sourceId }: { sourceId: string }) {
  const { t } = useLingui()
  const addNote = useOneAtATime(useAddJobSourceNote(sourceId))
  const refusedOffline = useOfflineRefusal()

  const form = useForm({
    defaultValues: { note: '' },
    onSubmit: ({ value }) => {
      const parsed = createJobSourceNoteSchema.safeParse({ note: value.note })
      if (!parsed.success || addNote.isPending || refusedOffline()) return
      addNote.mutate(parsed.data.note, {
        onSuccess: () => {
          form.reset()
          toast.success(t`Нотатку додано`)
        },
        onError: (error) => {
          if (hasNoAnswer(error))
            toast.warning(
              t`Невідомо, чи нотатку додано. Перевірте історію подій, перш ніж надсилати ще раз`,
            )
          else
            toast.error(t`Не вдалося додати нотатку`, {
              description: getUserFacingErrorMessage(error),
            })
        },
      })
    },
  })

  return (
    <form
      data-testid="job-source-note-form"
      className="flex flex-col gap-2 px-4 pt-3 pb-4"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
    >
      <label htmlFor="source-note" className="text-[13px] font-medium text-muted-foreground">
        <Trans>Додати нотатку</Trans>
      </label>
      <p id="source-note-about" className="text-[13px] leading-[18px] text-muted-foreground">
        <Trans>
          Нотатку не можна редагувати: вона залишається в історії джерела. Зафіксуйте оголошення
          провайдера або рішення.
        </Trans>
      </p>
      <form.Field
        name="note"
        validators={{
          onChange: ({ value }) => !createJobSourceNoteSchema.safeParse({ note: value }).success,
        }}
      >
        {(field) => {
          const invalid = field.state.meta.errors.length > 0
          return (
            <>
              <Textarea
                id="source-note"
                className="min-h-[88px] text-base sm:text-[15px]"
                value={field.state.value}
                maxLength={JOB_SOURCE_NOTE_MAX}
                rows={3}
                placeholder={t`Напр.: провайдер повідомив про зміну автентифікації`}
                readOnly={addNote.isPending}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
                aria-invalid={invalid}
                aria-describedby="source-note-about source-note-limit"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                {/* The key makes a new line of it, so the error is announced. */}
                <p
                  key={String(invalid)}
                  id="source-note-limit"
                  role={invalid ? 'alert' : undefined}
                  data-invalid={invalid}
                  className="text-[13px] leading-[18px] text-muted-foreground data-[invalid=true]:text-destructive"
                >
                  <Trans>Введіть нотатку (до 500 символів).</Trans>
                </p>
                <Button
                  type="submit"
                  // Not `disabled`: the focus stays on it while the request runs.
                  aria-disabled={addNote.isPending || undefined}
                  aria-busy={addNote.isPending || undefined}
                  className="relative h-11 px-10 aria-disabled:cursor-not-allowed aria-disabled:opacity-45 max-sm:w-full lg:pointer-fine:h-9"
                >
                  {addNote.isPending ? (
                    <Loader2
                      aria-hidden
                      className="absolute left-4 h-4 w-4 animate-spin motion-reduce:animate-none"
                    />
                  ) : null}
                  <Trans>Зберегти нотатку</Trans>
                </Button>
              </div>
            </>
          )
        }}
      </form.Field>
      <span role="status" className="sr-only">
        {addNote.isPending ? <Trans>Зберігаємо</Trans> : null}
      </span>
    </form>
  )
}

function Fact({ name, children }: { name: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-4 py-3 text-[15px] leading-5">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="tabular-nums [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

function Facts({ source, fmt }: { source: JobSourceDetailDto['source']; fmt: Format }) {
  const { stateLabel, reasonLabel, profileSummaryText } = useSourceHealthLabels()
  const unknown = <Trans>Немає даних</Trans>
  return (
    <div
      className="rounded-xl border border-border bg-card px-4 pt-4 pb-1"
      data-testid="job-source-facts"
    >
      <div className="flex items-center gap-2">
        <Pill variant={stateBadgeVariant(source.state)}>{stateLabel(source.state)}</Pill>
        {/* Backlog 345 (vi): the threshold of a silent source, beside its label. */}
        <HealthStateHelp state={source.state} />
      </div>
      <dl className="divide-y divide-border">
        {source.reasonCode && (
          <Fact name={<Trans>Причина</Trans>}>{reasonLabel(source.reasonCode)}</Fact>
        )}
        <Fact name={<Trans>Періодичність</Trans>}>{profileSummaryText(source.profileSummary)}</Fact>
        <Fact name={<Trans>Остання спроба</Trans>}>
          {source.lastAttemptAt ? fmt(source.lastAttemptAt) : <Trans>Ще не запускалося</Trans>}
        </Fact>
        <Fact name={<Trans>Остання успішна спроба</Trans>}>
          {source.lastSuccessAt ? fmt(source.lastSuccessAt) : unknown}
        </Fact>
        <Fact name={<Trans>Остання вакансія</Trans>}>
          {source.newestItemPublishedAt ? fmt(source.newestItemPublishedAt) : unknown}
        </Fact>
      </dl>
    </div>
  )
}

function DetailSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-4">
      <div className="rounded-xl border border-border bg-card px-4 pt-4 pb-1">
        <Skeleton className="h-[22px] w-20 rounded-full" />
        <div className="divide-y divide-border">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              data-testid="job-source-skeleton-row"
              className="grid h-11 grid-cols-[112px_minmax(0,1fr)] items-center gap-x-4"
            >
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-3 w-40" />
            </div>
          ))}
        </div>
      </div>
      <Skeleton className="h-5 w-32" />
      <div className="divide-y divide-border rounded-xl border border-border bg-card">
        {[0, 1].map((i) => (
          <div
            key={i}
            data-testid="job-source-skeleton-row"
            className="grid gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[152px_minmax(0,1fr)]"
          >
            <Skeleton className="h-3 w-28" />
            <div className="flex flex-col gap-2">
              <Skeleton className="h-[22px] w-44" />
              <Skeleton className="h-3 w-60 max-w-full" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function SourceDetailPage() {
  const { sourceId } = Route.useParams()
  const phone = useDeviceClass() === 'mobile'
  const { data, isLoading, isFetching, isError, errorUpdateCount, refetch } =
    useJobSourceDetail(sourceId)
  const fmt = useDateTime()
  const { pending, showSkeleton } = useRoutePending(isLoading && errorUpdateCount === 0)

  return (
    <div className="flex w-full max-w-[880px] flex-col gap-4" data-testid="job-source-detail">
      <div className="flex flex-col gap-1">
        {/* On a phone the bar carries the way back. */}
        {phone ? null : (
          <Link
            to="/admin/sources"
            data-testid="back-button"
            className="-ml-1 inline-flex min-h-11 items-center gap-1 self-start rounded-md pr-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-8"
          >
            <ChevronLeft aria-hidden className="h-4 w-4" />
            <Trans>Усі джерела</Trans>
          </Link>
        )}
        <h2 className="text-xl leading-7 font-semibold">
          {data ? <SourceTypeName type={data.source.type} /> : <Trans>Джерела вакансій</Trans>}
        </h2>
      </div>

      {isError && data ? <StaleNotice onRetry={() => void refetch()} /> : null}

      {pending ? (
        showSkeleton ? (
          <DetailSkeleton />
        ) : null
      ) : !data ? (
        <div data-testid="job-source-detail-error">
          <LoadFailed
            title={<Trans>Не вдалося завантажити джерело.</Trans>}
            retry={<Trans>Повторити</Trans>}
            busy={isFetching}
            onRetry={() => void refetch()}
          />
        </div>
      ) : (
        <>
          <Facts source={data.source} fmt={fmt} />

          <section aria-labelledby="source-history" className="flex flex-col gap-2">
            <h3 id="source-history" className="text-base font-semibold">
              <Trans>Історія подій</Trans>
            </h3>
            <div className="divide-y divide-border rounded-xl border border-border bg-card">
              {data.events.length === 0 ? (
                <p className="p-4 text-[13px] text-muted-foreground">
                  <Trans>Подій ще немає.</Trans>
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {data.events.map((event) => (
                    <EventRow key={event.id} event={event} fmt={fmt} />
                  ))}
                </ul>
              )}
              <NoteForm sourceId={sourceId} />
            </div>
          </section>

          <section aria-labelledby="source-runs" className="flex flex-col gap-2">
            <h3 id="source-runs" className="text-base font-semibold">
              <Trans>Запуски</Trans>
            </h3>
            <div className="rounded-xl border border-border bg-card">
              {data.runs.length === 0 ? (
                <p className="p-4 text-[13px] text-muted-foreground">
                  <Trans>Запусків ще не було.</Trans>
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {data.runs.map((run) => (
                    <RunRow key={run.id} run={run} fmt={fmt} />
                  ))}
                </ul>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
