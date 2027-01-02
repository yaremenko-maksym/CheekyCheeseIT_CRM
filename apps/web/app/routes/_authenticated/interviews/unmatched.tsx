import { useRoutePending } from '@/hooks/use-route-pending'
import { useMemo, useRef, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { ChevronLeft, CloudAlert, Mic, MicOff, RefreshCw } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  MEETING_RECORDER_UNMATCHED_LIMIT,
  type MeetingRecorderUnmatchedRecordingDto,
} from '@crm/shared'
import { SafeHttpLink } from '@/components/SafeHttpLink'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useUnmatchedInterviewRecordings } from '@/lib/meeting-recorder-api'
import { LinkRecordingDialog } from './components/LinkRecordingDialog'
import { RecordingDuration } from './components/RecordingDuration'
import { StateBlock } from './components/StateBlock'

export const Route = createFileRoute('/_authenticated/interviews/unmatched')({
  component: UnmatchedInterviewRecordingsPage,
})

const TILE_CLASS =
  // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
  'flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground'

function UnmatchedInterviewRecordingsPage() {
  const { t } = useLingui()
  const { denied, isLoading: roleLoading } = useRoleGuard(['ADMIN'])
  const recordingsQuery = useUnmatchedInterviewRecordings(!denied && !roleLoading)
  const { pending, showSkeleton } = useRoutePending(recordingsQuery.isLoading)
  const [selectedRecording, setSelectedRecording] =
    useState<MeetingRecorderUnmatchedRecordingDto | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const linkButtonRefs = useRef(new Map<string, HTMLButtonElement | null>())

  const orderedIds = useMemo(
    () => recordingsQuery.data?.map((recording) => recording.id) ?? [],
    [recordingsQuery.data],
  )

  if (denied) return null

  function recoverFocus(removedRecordingId: string) {
    const removedIndex = orderedIds.indexOf(removedRecordingId)
    const nextId = orderedIds[removedIndex + 1] ?? orderedIds[removedIndex - 1]
    requestAnimationFrame(() => {
      if (nextId && linkButtonRefs.current.get(nextId)) {
        linkButtonRefs.current.get(nextId)?.focus()
      } else {
        headingRef.current?.focus()
      }
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto px-4 pb-6 pt-2 sm:px-6 lg:pt-4">
      {/* Column cap under lg (tablet frame); the desktop card spans the pane. */}
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 lg:max-w-none">
        <header className="flex flex-col gap-1">
          {/* The shell bar draws no back chevron or page title for this static child route
              (TopBar `useIsPushed` needs a `$` param; shell files are frozen in stage A), so the
              page carries its own back link and h1. */}
          <div className="flex items-center gap-1">
            <Link
              to="/interviews"
              className="-ml-3 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:-ml-1.5 lg:size-8"
            >
              <ChevronLeft aria-hidden className="size-6 lg:size-5" />
              <span className="sr-only">
                <Trans>Співбесіди</Trans>
              </span>
            </Link>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="min-w-0 text-xl font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Trans>Неприв’язані записи</Trans>
            </h1>
          </div>
          <p className="text-sm text-muted-foreground">
            <Trans>Записи Meeting Recorder, для яких співбесіду потрібно обрати вручну.</Trans>
          </p>
        </header>

        {pending && !showSkeleton ? null : pending ? (
          <RowsSkeleton />
        ) : recordingsQuery.isLoadingError ? (
          <StateBlock
            role="alert"
            icon={<CloudAlert className="size-5 text-destructive" />}
            title={<Trans>Не вдалося завантажити неприв’язані записи.</Trans>}
          >
            <Button
              variant="secondary"
              className="mt-2 h-11 px-4 text-base font-semibold lg:h-9 lg:text-sm"
              onClick={() => void recordingsQuery.refetch()}
            >
              <RefreshCw aria-hidden />
              <Trans>Повторити</Trans>
            </Button>
          </StateBlock>
        ) : !recordingsQuery.data?.length ? (
          <StateBlock
            icon={<MicOff className="size-5" />}
            title={<Trans>Неприв’язаних записів немає</Trans>}
          >
            <p className="text-sm text-muted-foreground">
              <Trans>Кожен запис уже прив’язано до співбесіди.</Trans>
            </p>
          </StateBlock>
        ) : (
          <>
            {recordingsQuery.data.length > MEETING_RECORDER_UNMATCHED_LIMIT && (
              <p className="text-sm text-muted-foreground">
                <Trans>
                  Показано найновіші записи ({MEETING_RECORDER_UNMATCHED_LIMIT}). Старіші з’являться
                  тут, коли ви прив’яжете частину цих.
                </Trans>
              </p>
            )}
            <ul aria-label={t`Неприв’язані записи`} className={LIST_CLASS}>
              {recordingsQuery.data.slice(0, MEETING_RECORDER_UNMATCHED_LIMIT).map((recording) => (
                <RecordingRow
                  key={recording.id}
                  recording={recording}
                  buttonRef={(node) => {
                    linkButtonRefs.current.set(recording.id, node)
                  }}
                  onLink={() => setSelectedRecording(recording)}
                />
              ))}
            </ul>
          </>
        )}
      </div>

      {selectedRecording && (
        <LinkRecordingDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setSelectedRecording(null)
          }}
          recordingId={selectedRecording.id}
          recordingTitle={selectedRecording.title}
          onLinked={() => recoverFocus(selectedRecording.id)}
        />
      )}
    </div>
  )
}

/** Desktop frames frame the list in a card; phone and tablet rows sit on the page. */
// Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
const LIST_CLASS = 'flex flex-col lg:rounded-xl lg:border lg:border-border lg:bg-card/40 lg:p-4'

function RecordingRow({
  recording,
  buttonRef,
  onLink,
}: {
  recording: MeetingRecorderUnmatchedRecordingDto
  buttonRef: (node: HTMLButtonElement | null) => void
  onLink: () => void
}) {
  const { t, i18n } = useLingui()
  const startedAt = new Intl.DateTimeFormat(i18n.locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(recording.startedAt))
  const transcriptPending = recording.readiness.pending.includes('transcript')
  const analysisPending = recording.readiness.pending.includes('analysis')

  return (
    <li className="flex gap-3 pt-3 first:pt-0">
      <span aria-hidden className={TILE_CLASS}>
        <Mic className="size-4" />
      </span>
      {/* The divider runs under the content only, as in the frames. */}
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1 border-b border-border pb-3">
        <p className="w-full text-base font-medium wrap-anywhere">{recording.title}</p>
        <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
          <time dateTime={recording.startedAt}>{startedAt}</time>
          {recording.durationMs !== null && (
            <span className="tabular-nums">
              <RecordingDuration durationMs={recording.durationMs} />
            </span>
          )}
          {
            // Stryker disable next-line LogicalOperator: a set provider prints the same text either way (a bare text run in this flex line is an anonymous flex item like the span), and a missing one only adds an empty span with no text
            recording.provider && <span>{recording.provider}</span>
          }
        </p>
        <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
          <span>{transcriptPending ? t`Транскрипт обробляється` : t`Транскрипт готовий`}</span>
          <span>{analysisPending ? t`Аналіз обробляється` : t`Аналіз готовий`}</span>
          {recording.readiness.pending.includes('artifact-delivery') && (
            <span>
              <Trans>Доставка матеріалів триває</Trans>
            </span>
          )}
        </p>
        {/* shortcut: the unmatched DTO does not say whether a match was searched for or found, so
            the match line of the frames is left out; add it when the API returns that. */}
        {recording.meetingUrl && (
          <SafeHttpLink
            url={recording.meetingUrl}
            className="block max-w-full break-all text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            fallbackClassName="block max-w-full break-all text-xs text-muted-foreground"
          />
        )}
        <Button
          ref={buttonRef}
          variant="secondary"
          className="mt-2 h-11 px-4 text-base font-semibold lg:h-8 lg:px-3 lg:text-sm"
          onClick={onLink}
        >
          <Trans>Прив’язати</Trans>
        </Button>
      </div>
    </li>
  )
}

/** Placeholder rows built like a loaded row: tile, title, two meta lines, the button. */
function RowsSkeleton() {
  return (
    <>
      <p role="status" className="sr-only">
        <Trans context="loading data">Завантаження…</Trans>
      </p>
      <div aria-hidden className={LIST_CLASS}>
        {[0, 1, 2].map((item) => (
          <div key={item} className="flex gap-3 pt-3 first:pt-0">
            <Skeleton className="size-10 shrink-0 rounded-lg motion-reduce:animate-none" />
            <div className="flex min-w-0 flex-1 flex-col gap-2 border-b border-border pb-3">
              <Skeleton className="h-4 w-3/5 motion-reduce:animate-none" />
              <Skeleton className="h-3.5 w-28 motion-reduce:animate-none" />
              <Skeleton className="h-3.5 w-48 max-w-full motion-reduce:animate-none" />
              <Skeleton className="mt-2 h-11 w-28 motion-reduce:animate-none lg:h-8" />
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
