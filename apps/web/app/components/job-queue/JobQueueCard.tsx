import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { Check, RefreshCw } from 'lucide-react'
import { formatRelativeTime, type JobQueueCardResponseDto } from '@crm/shared'
import { PostingMarkdown } from '@/components/job-sourcing/PostingMarkdown'
import { Clamped, FactRows, Section } from '@/components/recruiting/ReadView'
import { LoadFailure, StaleNotice } from '@/components/recruiting/ScreenStates'
import { SidePanel } from '@/components/recruiting/SidePanel'
import { Skeleton } from '@/components/ui/skeleton'
import { useIsMutating } from '@tanstack/react-query'
import { jobQueueScopeKey, useJobQueueCard, type QueueScopeSignature } from '@/hooks/use-job-queue'
import { useOnline } from '@/hooks/use-online'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { QUEUE_WRITE_KEY } from '@/hooks/queue-write-key'
import { AdminVacancyMenu } from './AdminMenus'
import { AlsoSeenOn } from './AlsoSeenOn'
import { HideButton } from './HideQuestion'
import {
  ApplyFirst,
  OpenOriginalButton,
  SeniorAction,
  hasOpenSubmit,
  useCardGate,
} from './JobQueueActions'
import { SENIORITY_LABEL, sourceLabel } from './JobQueueRow'
import { displayKeyword } from './keyword-display'
import { skillKey, uniqueSkills } from '@crm/shared'
import { HIT_CHIP, MatchedSeniors } from './MatchedSeniors'
import { PossibleDuplicates } from './PossibleDuplicates'
import { formatSalary } from './salary-format'
import { showsTriageBadge } from './triage-badge'

/** The event's target is inside an element matching `selector`. */
const inside = (target: EventTarget | null, selector: string) =>
  target instanceof Element && target.closest(selector) !== null

/** A vacancy stack token no senior of the scope matches. */
const STACK_CHIP = 'rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground'

/** Where and on what terms: one label and one value a line. */
function CardFacts({ card }: { card: JobQueueCardResponseDto }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  // an excluded vacancy is neither triage nor a zero match (UX-M-2): its seniors block says so
  const triage = showsTriageBadge(card)
  const closed = card.availability === 'CLOSED' || card.availability === 'EXPIRED'
  const level = SENIORITY_LABEL[card.seniority]
  const primary = card.primarySource
  const others = [
    ...new Set(
      card.sources.items
        .filter((one) => one.sourceRecordId !== primary?.sourceRecordId)
        .map((one) => sourceLabel(one.sourceType)),
    ),
  ]
  const firstSeen = formatRelativeTime(card.firstSeenAt, locale)
  const row = (label: string, value: ReactNode, testId: string) => ({
    label,
    value: <span data-testid={testId}>{value}</span>,
  })
  return (
    <>
      {triage || closed ? (
        <div data-testid="job-queue-card-badges" className="flex flex-wrap items-center gap-1.5">
          {triage ? (
            <span className="inline-flex h-[22px] items-center rounded-md border border-amber-500/40 bg-amber-500/10 px-2 text-xs text-amber-400">
              <Trans>Потребує розгляду</Trans>
            </span>
          ) : null}
          {closed ? (
            <span
              data-testid="job-queue-card-closed"
              className="inline-flex h-[22px] items-center rounded-md border border-red-500/30 bg-red-500/10 px-2 text-xs text-red-400"
            >
              {card.availability === 'EXPIRED' ? (
                <Trans>Прострочена</Trans>
              ) : (
                <Trans>Закрита</Trans>
              )}
            </span>
          ) : null}
        </div>
      ) : null}
      <FactRows
        rows={[
          row(
            t`Компанія`,
            card.companyName ??
              (card.employerDisclosure === 'WITHHELD_AT_SOURCE'
                ? t`Роботодавця не розкрито джерелом`
                : t`Компанію не вказано`),
            'job-queue-card-company',
          ),
          row(
            t`Джерело`,
            primary ? sourceLabel(primary.sourceType) : t`Додано вручну`,
            'job-queue-card-source',
          ),
          ...(level ? [row(t`Рівень`, i18n._(level), 'job-queue-card-level')] : []),
          ...(card.salary
            ? [row(t`Зарплата`, formatSalary(card.salary, locale, i18n), 'job-queue-card-salary')]
            : []),
          row(
            t`Форма співпраці`,
            card.engagementForm === 'B2B'
              ? 'B2B'
              : card.engagementForm === 'EMPLOYMENT'
                ? t`Трудовий договір`
                : t`Не вказано`,
            'job-queue-terms',
          ),
          row(
            t`Опубліковано`,
            card.publishedAt
              ? formatRelativeTime(card.publishedAt, locale)
              : t`Дата невідома, вперше побачено ${firstSeen}`,
            'job-queue-card-published',
          ),
          row(
            t`Востаннє бачили`,
            formatRelativeTime(card.lastSeenAt, locale),
            'job-queue-card-last-seen',
          ),
          ...(others.length > 0
            ? [row(t`Також на`, others.join(', '), 'job-queue-card-also-on')]
            : []),
        ]}
      />
    </>
  )
}

/** The description opens with this much of it; «Читати повністю» shows the rest. */
const DESCRIPTION_LINES = 12

function CardBody({
  scope,
  card,
  refetch,
  titleRef,
  onAccessLost,
}: {
  scope: QueueScopeSignature
  card: JobQueueCardResponseDto
  refetch: () => void
  titleRef: RefObject<HTMLElement | null>
  onAccessLost: () => void
}) {
  const gate = useCardGate(card, refetch, titleRef)
  // a write belongs to the scope it started in: another team's actions are other buttons
  const scopeKey = JSON.stringify(jobQueueScopeKey(scope))
  return (
    <>
      {gate.notes}
      <CardFacts card={card} />
      {card.newerThanList && !gate.stale && (
        <div
          data-testid="job-queue-card-updated"
          role="status"
          className="flex items-start gap-2 rounded-lg bg-yellow-subtle p-3 text-sm text-foreground"
        >
          <RefreshCw aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="font-medium">
              <Trans>Вакансію оновлено після побудови списку</Trans>
            </p>
            <p className="text-foreground/70">
              <Trans>Нижче актуальні дані.</Trans>
            </p>
          </div>
        </div>
      )}
      <PossibleDuplicates preview={card.possibleDuplicates} />
      <VacancyStack card={card} />
      <MatchedSeniors
        scope={scope}
        card={card}
        notice={!gate.blocked && hasOpenSubmit(card) && <ApplyFirst />}
        renderAction={(senior) => (
          <SeniorAction
            key={scopeKey}
            scope={scope}
            card={card}
            senior={senior}
            blocked={gate.blocked}
            onConflict={gate.setConflict}
          />
        )}
        onAccessLost={onAccessLost}
      />
      {/* backlog 417: the card schema allows an empty description; no heading over nothing */}
      {card.descriptionMd.trim() !== '' && (
        <Section heading="h3" title={<Trans>Опис</Trans>}>
          <Clamped lines={DESCRIPTION_LINES}>
            <PostingMarkdown markdown={card.descriptionMd} testId="job-queue-card-description" />
          </Clamped>
        </Section>
      )}
      <AlsoSeenOn scope={scope} card={card} onAccessLost={onAccessLost} />
    </>
  )
}

/**
 * «Збіг за стеком» (spec §5.1): the vacancy's stack, the tokens the scope's seniors match in the hit
 * style. A row stored before the stack was kept (Task 7.3b) falls back to the matched tokens.
 */
function VacancyStack({ card }: { card: JobQueueCardResponseDto }) {
  const stack = uniqueSkills(
    card.stackKeywords.length > 0 ? card.stackKeywords : card.matchedKeywords,
  )
  if (stack.length === 0) return null
  // By the API's own rule of one skill: a resume says `Amazon Web Services (AWS)` for the `aws` here.
  const hits = new Set(card.matchedKeywords.map(skillKey))
  return (
    <Section heading="h3" title={<Trans>Збіг за стеком</Trans>}>
      <div data-testid="job-queue-card-stack" className="flex flex-wrap gap-1.5">
        {stack.map((keyword) => {
          const hit = hits.has(skillKey(keyword))
          return (
            <Fragment key={keyword}>
              <span
                data-testid="job-queue-card-stack-chip"
                data-hit={hit}
                className={cn(
                  hit ? cn(HIT_CHIP, 'inline-flex items-center gap-1') : STACK_CHIP,
                  'max-w-full [overflow-wrap:anywhere]',
                )}
                title={displayKeyword(keyword)}
              >
                {/* the hit style alone would be the only cue (SC 1.4.1) */}
                {hit && (
                  <Check
                    aria-hidden="true"
                    data-testid="job-queue-card-stack-hit-icon"
                    className="size-3 shrink-0"
                  />
                )}
                {displayKeyword(keyword)}
              </span>
              {hit && (
                <span className="sr-only">
                  , <Trans context="job-queue stack chip, screen-reader suffix">збігається</Trans>
                </span>
              )}
            </Fragment>
          )
        })}
      </div>
    </Section>
  )
}

/** The facts of a vacancy on their way, in the lines of the real ones. */
function CardSkeleton() {
  return (
    <div aria-hidden="true" data-testid="job-queue-card-skeleton">
      {'w-32 w-16 w-24 w-40 w-28 w-36'.split(' ').map((width) => (
        <div
          key={width}
          className="grid h-10 grid-cols-[120px_minmax(0,1fr)] items-center gap-x-4 border-b border-border"
        >
          <Skeleton className="h-3 w-20" />
          <span className={width}>
            <Skeleton className="h-3 w-full" />
          </span>
        </div>
      ))}
    </div>
  )
}

/**
 * The vacancy card (spec §4): a sheet on a phone, a side panel from 640, and from 1440 a panel beside
 * the list, where pressing another row changes the vacancy in the open panel. A 403/404 on the card or
 * on one of its continuations closes it with one neutral toast for both, so the text never says whether
 * access changed; the hooks have already hidden the data and refreshed the scope's lists. The
 * per-senior actions are `JobQueueActions`, the hide is `HideQuestion`, the ADMIN ones are in
 * `AdminMenus.tsx`.
 */
export function JobQueueCard({
  scope,
  opportunityId,
  onClose,
  focusFallback,
}: {
  scope: QueueScopeSignature
  opportunityId: string
  /** `replace`: the vacancy is gone, so browser Back must not return to its link. */
  onClose: (options?: { replace: boolean }) => void
  /** Takes focus on close when the opener is gone or about to go (an access loss). */
  focusFallback?: RefObject<HTMLElement | null>
}) {
  const { t } = useLingui()
  const online = useOnline()
  const query = useJobQueueCard(scope, opportunityId)
  const card = query.data
  // Radix returns focus to a Dialog.Trigger; the card opens from a row instead, so remember it
  const [opener, setOpener] = useState<{ id: string; el: Element | null } | null>(null)
  if (opener?.id !== opportunityId) setOpener({ id: opportunityId, el: document.activeElement })
  const closedOnLoss = useRef(false)
  const titleRef = useRef<HTMLSpanElement>(null)
  // QA-MED-1 (r3): a write's outcome is shown in this card, so Escape waits for it to settle
  const writing = useIsMutating({ mutationKey: QUEUE_WRITE_KEY }) > 0

  const loseAccess = useCallback(() => {
    if (closedOnLoss.current) return
    closedOnLoss.current = true
    toast.error(t`Цю вакансію не знайдено`)
    onClose({ replace: true })
  }, [onClose, t])

  useEffect(() => {
    if (query.accessLost) loseAccess()
  }, [query.accessLost, loseAccess])

  if (query.accessLost) return null

  const loading = !card && !query.isError && online
  const retry = () => void query.refetch()

  return (
    <SidePanel
      open
      docked
      testId="job-queue-card"
      busy={loading}
      title={
        <span
          ref={titleRef}
          // backlog 401: focus target when the control holding focus goes away
          tabIndex={-1}
          className="leading-snug outline-none [overflow-wrap:anywhere]"
        >
          {card ? card.title : loading ? t`Завантажуємо вакансію` : t`Вакансія`}
        </span>
      }
      description={<Trans>Картка вакансії з черги</Trans>}
      tall
      onClose={onClose}
      // an inline confirm (`data-escape-scope`) takes Escape for itself; the card stays open
      onEscapeKeyDown={(event) => {
        if (writing || inside(event.target, '[data-escape-scope]')) event.preventDefault()
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        // after a loss the list refresh removes the opening row, so focus would fall to <body>;
        // a card opened by URL has no opener at all (<body> was active), so it parks there too
        const { el } = opener!
        const back =
          el instanceof HTMLElement &&
          el !== document.body &&
          el.isConnected &&
          !closedOnLoss.current
            ? el
            : focusFallback?.current
        back?.focus()
      }}
      footer={
        card ? (
          <div data-testid="job-queue-card-footer" className="flex w-full items-center gap-2">
            <OpenOriginalButton scope={scope} card={card} />
            <HideButton
              scope={scope}
              target={{ opportunityId: card.opportunityId, dismissal: card.dismissal }}
              onHidden={onClose}
            />
            {scope.role === 'ADMIN' && (
              <AdminVacancyMenu scope={scope} card={card} onClose={onClose} />
            )}
          </div>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4 pb-2">
        {card ? (
          <>
            <StaleNotice
              online={online}
              failed={query.isError}
              busy={query.isFetching}
              offlineText={<Trans>Немає з’єднання. Показуємо збережену картку.</Trans>}
              onRetry={retry}
            />
            <CardBody
              key={opportunityId}
              scope={scope}
              card={card}
              refetch={retry}
              titleRef={titleRef}
              onAccessLost={loseAccess}
            />
          </>
        ) : loading ? (
          <CardSkeleton />
        ) : (
          <LoadFailure
            title={<Trans>Не вдалося завантажити вакансію</Trans>}
            error={query.error}
            online={online}
            busy={query.isFetching}
            onRetry={retry}
            testId="job-queue-card-error"
          />
        )}
      </div>
    </SidePanel>
  )
}
