import { useLayoutEffect, useRef, useState } from 'react'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { Ban, Ellipsis, PenLine, Rss, Users } from 'lucide-react'
import {
  formatRelativeTime,
  type JobQueueListItemDto,
  type JobQueueTab,
  type JobSeniorityLevel,
  type JobSourceType,
} from '@crm/shared'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { QueueRole } from '@/hooks/use-job-queue'
import { useLocale } from '@/lib/i18n'
import { usePanelItem } from '@/components/recruiting/focus-panel'
import { cn } from '@/lib/utils'
import { displayKeyword } from './keyword-display'
import { formatSalary } from './salary-format'
import { SwipeToHide } from './SwipeToHide'
import { showsTriageBadge } from './triage-badge'

/* Product names, deliberately not translated. */
const SOURCE_NAME: Record<JobSourceType, string> = {
  DOU_RSS: 'DOU',
  REMOTEOK_API: 'RemoteOK',
  REMOTIVE_API: 'Remotive',
  HIMALAYAS_API: 'Himalayas',
  JOBICY_API: 'Jobicy',
  ARBEITNOW_API: 'Arbeitnow',
  WORKINGNOMADS_API: 'Working Nomads',
  JOBGETHER_API: 'Jobgether',
  HN_HIRING: 'Hacker News: Who is hiring',
  GREENHOUSE_ATS: 'Greenhouse',
  LEVER_ATS: 'Lever',
  ASHBY_ATS: 'Ashby',
  WORKABLE_ATS: 'Workable',
  SMARTRECRUITERS_ATS: 'SmartRecruiters',
  RECRUITEE_ATS: 'Recruitee',
  PERSONIO_ATS: 'Personio',
  JOOBLE_API: 'Jooble',
  JSEARCH_API: 'JSearch',
  THEIRSTACK_API: 'TheirStack',
  REED_API: 'Reed',
  DJINNI_RSS: 'Djinni',
  WWR_RSS: 'We Work Remotely',
  EUREMOTEJOBS_RSS: 'EU Remote Jobs',
  JUSTJOIN_HTML: 'Just Join IT',
  NOFLUFF_HTML: 'No Fluff Jobs',
  LANDINGJOBS_HTML: 'Landing.jobs',
  NEXTLEVELJOBS_HTML: 'Next Level Jobs',
  DICE_HTML: 'Dice',
  THEHUB_HTML: 'The Hub',
  WTTJ_HTML: 'Welcome to the Jungle',
  PYTHONORG_RSS: 'Python.org Jobs',
  SOLIDJOBS_RSS: 'solid.jobs',
  BERLINSTARTUPJOBS_RSS: 'Berlin Startup Jobs',
  HELLOWORLD_RSS: 'HelloWorld.rs',
  LARAJOBS_RSS: 'LaraJobs',
  RELOCATEME_HTML: 'Relocate.me',
  REACTJOBS_HTML: 'ReactJobs',
  REMOTEIO_HTML: 'Remote.io',
  REMOTEFIRSTJOBS_HTML: 'Remote First Jobs',
  JOBSPRESSO_HTML: 'Jobspresso',
  FOURDAYWEEK_API: '4 Day Week',
  GERMANTECHJOBS_API: 'GermanTechJobs',
  JOBTECH_API: 'Arbetsförmedlingen',
  WEB3CAREER_API: 'Web3.career',
  FINDWORK_API: 'Findwork',
  ADZUNA_API: 'Adzuna',
  CAREERJET_API: 'Careerjet',
}

/** Product name of a source type; an unknown code falls back to the raw value. */
export function sourceLabel(sourceType: string): string {
  return Object.hasOwn(SOURCE_NAME, sourceType)
    ? SOURCE_NAME[sourceType as JobSourceType]
    : sourceType
}

// Module-level `msg` plurals, not the `plural()` macro (breaks under Stryker, see TxDateField).
const MATCHED_HR = msg`{n, plural, one {# сеньйор ваших команд збігається за стеком} few {# сеньйори ваших команд збігаються за стеком} many {# сеньйорів ваших команд збігаються за стеком} other {# сеньйора ваших команд збігаються за стеком}}`
const MATCHED_ADMIN = msg`{n, plural, one {# сеньйор має збіг стеку} few {# сеньйори мають збіг стеку} many {# сеньйорів мають збіг стеку} other {# сеньйора мають збіг стеку}}`
const MORE_KEYWORDS = msg`{n, plural, one {ще # ключове слово} few {ще # ключові слова} many {ще # ключових слів} other {ще # ключового слова}}`
const MORE_SOURCES = msg`{n, plural, one {+# джерело} few {+# джерела} many {+# джерел} other {+# джерела}}`

/* UNKNOWN has no label: an unclassified role shows no badge rather than a noise chip. */
export const SENIORITY_LABEL: Record<JobSeniorityLevel, MessageDescriptor | null> = {
  MIDDLE: msg`Мідл`,
  SENIOR: msg`Сеньйор`,
  LEAD: msg`Лід`,
  UNKNOWN: null,
}

/** Icon, vacancy, level, match, sources, date: the same tracks in the header, the rows and the skeleton. */
export const DESK_TRACKS =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'grid grid-cols-[16px_minmax(0,1fr)_72px_60px_120px] items-start gap-x-3 @min-[1132px]:grid-cols-[16px_minmax(0,1fr)_72px_60px_88px_120px]'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
export const DESK_WIDE = 'hidden @min-[1132px]:block'
/** Tile, vacancy, match. The menu has a track of its own beside the button. */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
export const TOUCH_TRACKS = 'grid grid-cols-[40px_minmax(0,1fr)_40px] items-start gap-x-3 gap-y-0.5'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
export const MENU_TRACK = 'w-11 shrink-0 max-lg:self-center lg:py-0.5 lg:pointer-fine:w-12'
/** Spans, not <Badge>: Badge renders a <div>, invalid inside the row's <button>. */
const CHIP =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'inline-flex h-[22px] items-center rounded-md border border-border bg-surface px-2 text-xs leading-none'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const WARN_CHIP = 'shrink-0 border-amber-500/40 bg-amber-500/10 text-amber-400'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const DONE_CHIP = 'shrink-0 border-green-500/30 bg-green-500/10 text-green-400 tabular-nums'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const MORE_CHIP = 'shrink-0 text-muted-foreground tabular-nums'

export interface JobQueueRowProps {
  item: JobQueueListItemDto
  tab: JobQueueTab
  /** ADMIN sees studio-wide counts, HR sees its team's (spec §4.3). */
  role: QueueRole
  /** The table of a desktop, or the rows of a phone and a tablet. */
  desk: boolean
  /** The most stack chips this screen shows; fewer where they do not fit. */
  chips: number
  /** Its card is open beside the list. */
  selected?: boolean
  /** `newTab`: Ctrl/Cmd-, Shift- or middle-click — HR opens several cards side by side. */
  onOpen: (opportunityId: string, newTab?: true) => void
  /** Absent on «Приховані»: the row is hidden already. */
  onHide?: ((item: JobQueueListItemDto) => void) | undefined
}

/** «Дії» of one row: everything a gesture or a modifier key does, for everybody. */
function RowMenu({ item, onOpen, onHide }: Pick<JobQueueRowProps, 'item' | 'onOpen' | 'onHide'>) {
  const { t } = useLingui()
  const id = item.opportunityId
  const [open, setOpen] = useState(false)
  const panel = usePanelItem()
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        // Radix opens on the touch itself; a finger that comes down here may be starting a swipe of
        // the row, so it opens with the click, which a swipe keeps to itself.
        onPointerDown={(event) => event.pointerType === 'touch' && event.preventDefault()}
        onClick={() => setOpen(true)}
        aria-label={t`Дії: ${item.title}`}
        data-testid={`job-queue-more-${id}`}
        className="flex size-11 items-center justify-center rounded-lg text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:size-8"
      >
        <Ellipsis aria-hidden="true" className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={panel.onCloseAutoFocus}>
        <DropdownMenuItem
          className={MENU_ITEM}
          data-testid={`job-queue-open-${id}`}
          onSelect={panel.opens(() => onOpen(id))}
        >
          <Trans>Відкрити</Trans>
        </DropdownMenuItem>
        <DropdownMenuItem
          className={MENU_ITEM}
          data-testid={`job-queue-open-tab-${id}`}
          onSelect={() => onOpen(id, true)}
        >
          <Trans>Відкрити в новій вкладці</Trans>
        </DropdownMenuItem>
        {onHide ? (
          <DropdownMenuItem
            className={MENU_ITEM}
            data-testid={`job-queue-hide-${id}`}
            onSelect={() => onHide(item)}
          >
            <Trans>Приховати</Trans>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const MENU_ITEM = 'max-lg:min-h-11 pointer-coarse:min-h-11'

/** The width of «+N» with two digits, and the space between two chips. */
const MORE_PX = 40
const GAP_PX = 6

/** How many chips of these widths stand on one line, with room for «+N» where some are left out. */
export function chipsThatFit(widths: readonly number[], room: number, total: number): number {
  let used = 0
  let fit = 0
  widths.forEach((width, i) => {
    used += width + (i && GAP_PX)
    if (used + (i + 1 < total ? GAP_PX + MORE_PX : 0) <= room) fit = i + 1
  })
  // one name wider than the whole line is cut rather than left out
  return Math.max(fit, 1)
}

/** One line of the matched stack: a chip is shown whole or counted in «+N», never squeezed. */
function KeywordChips({ keywords, most }: { keywords: readonly string[]; most: number }) {
  const { i18n } = useLingui()
  const line = useRef<HTMLSpanElement>(null)
  const names = keywords.slice(0, most)
  const [fit, setFit] = useState(most)
  const more = keywords.length - Math.min(fit, names.length)
  const text = names.join()

  useLayoutEffect(() => {
    const node = line.current!
    const measure = () => {
      // not drawn, so nothing to measure
      if (node.clientWidth === 0) return
      const chips = [...node.querySelectorAll<HTMLElement>('[data-chip]')]
      setFit(
        chipsThatFit(
          chips.map((chip) => chip.offsetWidth),
          node.clientWidth,
          keywords.length,
        ),
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [text, keywords.length])

  return (
    <span ref={line} className="relative flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
      {names.map((keyword, i) => (
        <span
          key={keyword}
          data-chip
          // left out, it keeps its width for the next measure and takes no room
          aria-hidden={i >= fit || undefined}
          data-testid={i < fit ? 'job-queue-row-keyword' : undefined}
          title={displayKeyword(keyword)}
          className={cn(
            CHIP,
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
            'block max-w-full shrink-0 truncate leading-5',
            i >= fit && 'invisible absolute',
          )}
        >
          {displayKeyword(keyword)}
        </span>
      ))}
      {more > 0 ? (
        <span data-testid="job-queue-row-keywords-more" className={cn(CHIP, MORE_CHIP)}>
          {/* "+3" alone tells a screen reader nothing: it hears the sr-only phrase */}
          <span aria-hidden="true">+{more}</span>
          <span className="sr-only">{i18n._(MORE_KEYWORDS.id, { n: more })}</span>
        </span>
      ) : null}
    </span>
  )
}

export function JobQueueRow({
  item,
  tab,
  role,
  desk,
  chips,
  selected = false,
  onOpen,
  onHide,
}: JobQueueRowProps) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const source = item.primarySource
  const sourceName = source ? sourceLabel(source.sourceType) : t`Додано вручну`
  const SourceIcon = source ? Rss : PenLine
  // A withheld employer is a FACT about the source, not a gap in our data: the senior is told
  // the employer is undisclosed (Djinni reveals it only after an application), so they do not
  // read the row as broken. Any other missing employer keeps the older, vaguer line.
  const company =
    item.companyName ??
    (item.employerDisclosure === 'WITHHELD_AT_SOURCE'
      ? t`Роботодавця не розкрито джерелом`
      : t`Компанію не вказано`)
  const matched = item.matchedSeniorCount
  // id + values, not `{ ...MSG, values }`: the spread form crashes `lingui extract`.
  const matchedMsg = role === 'ADMIN' ? MATCHED_ADMIN : MATCHED_HR
  const submitted = item.submittedSeniorCount
  // a separate clause from the matched count: a manual submission can have no stack match (§4.3)
  const showSubmitted = tab === 'SUBMITTED' && submitted > 0
  // matched (LEAD) and stop-listed (EXCLUDED at SCOPED_RESTRICTIONS) are disjoint server counts;
  // the row must not read as "no matches" when every match is stop-listed (§4.6)
  const stopListedAll = matched === 0 && item.stopListedSeniorCount > 0
  // backlog 414: the card's rule; an excluded vacancy shows neither the badge nor the employer reason
  const triage = showsTriageBadge(item)
  const seniority = SENIORITY_LABEL[item.seniority]
  const keywords = triage ? [] : item.matchedKeywords

  const level = seniority ? (
    <span data-testid="job-queue-row-seniority">{i18n._(seniority)}</span>
  ) : null
  const also =
    item.alsoSeenOnCount > 0 ? (
      <span data-testid="job-queue-row-also-seen" className="whitespace-nowrap tabular-nums">
        {i18n._(MORE_SOURCES.id, { n: item.alsoSeenOnCount })}
      </span>
    ) : null
  const age = item.publishedAt ? (
    <span data-testid="job-queue-row-age" className="whitespace-nowrap">
      <span className="sr-only">
        <Trans>Опубліковано</Trans>{' '}
      </span>
      {formatRelativeTime(item.publishedAt, locale)}
    </span>
  ) : desk ? (
    // the column is «Опубліковано», so the first line needs no more
    <span data-testid="job-queue-row-age" className="*:block">
      <span>
        <Trans>Дата невідома</Trans>
      </span>{' '}
      <span className="text-[13px] leading-[18px]">
        <Trans>побачено {formatRelativeTime(item.firstSeenAt, locale)}</Trans>
      </span>
    </span>
  ) : (
    <span data-testid="job-queue-row-age" className="inline-flex flex-wrap gap-x-3">
      <span>
        <Trans>Дата публікації невідома</Trans>
      </span>{' '}
      <span className="whitespace-nowrap">
        <Trans>вперше побачено {formatRelativeTime(item.firstSeenAt, locale)}</Trans>
      </span>
    </span>
  )
  const match = (
    <span
      data-testid="job-queue-row-matched"
      className="flex items-center gap-1 text-sm tabular-nums max-lg:h-[22px] max-lg:justify-self-end max-lg:text-muted-foreground lg:leading-5"
    >
      {desk ? null : <Users aria-hidden="true" className="size-3.5" />}
      <span aria-hidden="true">{matched}</span>
      <span className="sr-only">{i18n._(matchedMsg.id, { n: matched })}</span>
    </span>
  )
  const hasMarks = triage || showSubmitted || item.hidden || keywords.length > 0

  const vacancy = (
    <span data-testid="job-queue-row-main" className="flex min-w-0 flex-col gap-0.5">
      <span className="text-base leading-[22px] font-medium wrap-anywhere lg:text-sm lg:leading-5">
        {item.title}
      </span>
      <span className="flex min-w-0 flex-wrap gap-x-3 text-[13px] leading-[18px] text-muted-foreground">
        <span className="wrap-anywhere">{company}</span>
        <span className="sr-only">, </span>
        <span data-testid="job-queue-row-source-name">{sourceName}</span>
        {desk ? null : level}
        {desk ? null : age}
        {desk ? null : also}
      </span>
      {item.salary ? (
        <span
          data-testid="job-queue-row-salary"
          className="text-[13px] leading-[18px] tabular-nums"
        >
          {formatSalary(item.salary, locale, i18n)}
        </span>
      ) : null}
      {hasMarks ? (
        <span
          data-testid="job-queue-row-marks"
          className="flex min-w-0 items-center gap-1.5 overflow-hidden pt-0.5"
        >
          {item.hidden ? (
            <span
              data-testid="job-queue-row-hidden"
              className="text-[13px] leading-[18px] text-muted-foreground"
            >
              <Trans>Приховано</Trans>
            </span>
          ) : null}
          {showSubmitted ? (
            <span data-testid="job-queue-row-submitted" className={cn(CHIP, DONE_CHIP)}>
              <Trans>{submitted} подано</Trans>
            </span>
          ) : null}
          {triage ? (
            <span data-testid="job-queue-row-triage" className={cn(CHIP, WARN_CHIP)}>
              <Trans>Потребує розгляду</Trans>
            </span>
          ) : null}
          {keywords.length > 0 ? <KeywordChips keywords={keywords} most={chips} /> : null}
        </span>
      ) : null}
      {/* all stop-listed arrives as TRIAGE too; then the stop-list line is the reason (§5.4) */}
      {triage && !stopListedAll ? (
        <span
          data-testid="job-queue-row-triage-reason"
          className="text-[13px] leading-[18px] text-muted-foreground"
        >
          <Trans>Вакансію не вдалося перевірити</Trans>
        </span>
      ) : null}
      {stopListedAll ? (
        <span
          data-testid="job-queue-row-stop-listed"
          className="flex items-start gap-1.5 text-[13px] leading-[18px] text-muted-foreground"
        >
          <Ban aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          {role === 'ADMIN' ? (
            <Trans>Усі сеньйори зі збігом внесли компанію до стоп-листа</Trans>
          ) : (
            <Trans>Усі сеньйори ваших команд зі збігом внесли компанію до стоп-листа</Trans>
          )}
        </span>
      ) : null}
    </span>
  )

  const row = (
    <div
      data-list-row
      aria-current={selected || undefined}
      className="flex items-start border-b border-border/70 pr-1 hover:bg-accent/50 aria-[current]:bg-accent aria-[current]:shadow-[inset_2px_0_0_var(--primary)]"
    >
      <button
        type="button"
        data-row-open
        data-testid={`job-queue-row-${item.opportunityId}`}
        onClick={(e) =>
          e.metaKey || e.ctrlKey || e.shiftKey
            ? onOpen(item.opportunityId, true)
            : onOpen(item.opportunityId)
        }
        onAuxClick={(e) => e.button === 1 && onOpen(item.opportunityId, true)}
        className={cn(
          'relative min-w-0 flex-1 py-3 pl-4 text-left lg:py-2 lg:pl-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          desk ? DESK_TRACKS : TOUCH_TRACKS,
        )}
      >
        <span className="flex items-center justify-center text-muted-foreground max-lg:size-10 max-lg:rounded-[10px] max-lg:border max-lg:border-border max-lg:bg-surface lg:h-5">
          <SourceIcon data-testid="job-queue-row-source" aria-hidden="true" className="size-4" />
        </span>
        {vacancy}
        {desk ? <span className={DESK_CELL}>{level}</span> : null}
        {match}
        {desk ? <span className={cn(DESK_CELL, DESK_WIDE)}>{also}</span> : null}
        {desk ? <span className={DESK_CELL}>{age}</span> : null}
      </button>
      <span className={MENU_TRACK}>
        <RowMenu item={item} onOpen={onOpen} onHide={onHide} />
      </span>
    </div>
  )

  return !desk && onHide ? <SwipeToHide onHide={() => onHide(item)}>{row}</SwipeToHide> : row
}
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const DESK_CELL = 'text-sm leading-5 text-muted-foreground'
