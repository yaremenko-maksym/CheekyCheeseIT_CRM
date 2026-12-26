import { useState, type ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { Briefcase, FileSignature, HelpCircle, Percent, type LucideIcon } from 'lucide-react'
import { DecisionActions, type RejectState } from '@/components/pending/DecisionActions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/lib/i18n'
import { DOCUMENT_STATUS_MESSAGES } from '@/components/documents/document-labels'
import { ProjectApprovalActions } from '@/components/projects/ProjectApprovalActions'
import { CancelPendingShareButton } from '@/components/pending-share/cancel-pending-share'
import { SeniorShareApprovalActions } from '@/components/pending/SeniorShareApprovalActions'
import { renderPendingTitle, resolveProposer } from '@/components/pending/pending-title'
import { formatRelativeTime } from '@crm/shared'
import type { Locale, PendingItem, PendingItemOrUnknown } from '@crm/shared'

export type PendingZone = 'mine' | 'proposedByMe'

const ICONS: Record<string, LucideIcon> = {
  PROJECT_APPROVAL: Briefcase,
  SHARE_APPROVAL: Percent,
  CONTRACT_TO_SIGN: FileSignature,
}

/** `Intl.RelativeTimeFormat` throws on an unparsable date; the raw text beats a crashed screen. */
function fmtRelative(iso: string, locale: Locale): string {
  try {
    return formatRelativeTime(iso, locale)
  } catch {
    return iso
  }
}

/** `subjectType` is the server's own answer to which endpoints the actions of this row belong to. */
function shareScopeOf(item: PendingItem): 'user' | 'project' {
  return item.subjectType === 'USER' ? 'user' : 'project'
}

/** The pieces of a line keep a gap between them and wrap whole, never inside «2 год тому». */
function Meta({ item, zone }: { item: PendingItemOrUnknown; zone: PendingZone }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  // `in`: a degraded row (`kind: 'UNKNOWN'`) carries nothing beyond the structural fields.
  const waitingFor =
    zone === 'proposedByMe' && 'waitingFor' in item && item.waitingFor?.length
      ? item.waitingFor.join(', ')
      : null
  // The title of a usual share already names the one who has to answer.
  const named = item.kind === 'SHARE_APPROVAL' && item.subjectType === 'USER'
  const proposer =
    zone === 'mine' && (item.kind === 'PROJECT_APPROVAL' || item.kind === 'SHARE_APPROVAL')
      ? resolveProposer(i18n, item.proposedBy)
      : null
  return (
    <p className="flex flex-wrap gap-x-3">
      {proposer ? <span>{t`Пропонує ${proposer}`}</span> : null}
      {waitingFor && !named ? <span>{t`Чекаємо: ${waitingFor}`}</span> : null}
      <span className="whitespace-nowrap">{fmtRelative(item.createdAt, locale)}</span>
    </p>
  )
}

function SharePart({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="w-16 text-right">
      <dt className="text-xs leading-4">{label}</dt>
      <dd className="text-[15px] leading-5 tabular-nums text-foreground">{children}</dd>
    </div>
  )
}

/** What a yes would change, in numbers: the row is all there is before «Підтвердити». */
function ShareChange({ item }: { item: PendingItem & { kind: 'SHARE_APPROVAL' } }) {
  return (
    <div className="flex items-end pt-1.5" data-testid={`pending-share-change-${item.subjectId}`}>
      <span className="w-24 text-sm leading-5">
        <Trans>Частка</Trans>
      </span>
      <dl className="flex">
        <SharePart label={<Trans>Було</Trans>}>{item.currentPercent}%</SharePart>
        <SharePart label={<Trans>Стане</Trans>}>
          <span className="font-semibold">{item.pendingPercent}%</span>
        </SharePart>
      </dl>
    </div>
  )
}

/**
 * The viewer's own share of the project they are asked to join. A DROP cannot open the project, so
 * without this line, or the warning in its place, «Підтвердити» would be a yes given blind.
 */
function ViewerShare({ item }: { item: PendingItem & { kind: 'PROJECT_APPROVAL' } }) {
  if (item.viewerSharePercent == null) {
    return (
      <p className="text-amber-300">
        <Trans>Вашої частки тут немає. Поки не підтверджуйте, запитайте адміністратора.</Trans>
      </p>
    )
  }
  return (
    <p className="flex flex-wrap gap-x-3">
      <span>
        <Trans>Ваша частка: {item.viewerSharePercent}%</Trans>
      </span>
      {item.seniorName ? (
        <span>
          <Trans>Сеньйор: {item.seniorName}</Trans>
        </span>
      ) : null}
    </p>
  )
}

function OpenLink({ item, primary }: { item: PendingItemOrUnknown; primary?: boolean }) {
  const navigate = useNavigate()
  // `item.link` is server data, not a route the typed `Link` can check: the same fallback to a hard
  // navigation as in the notifications bell.
  function handleOpen() {
    try {
      void navigate({ to: item.link as never })
    } catch {
      window.location.assign(item.link)
    }
  }
  return (
    <Button
      type="button"
      variant={primary ? undefined : 'secondary'}
      className="h-11 lg:pointer-fine:h-9"
      onClick={handleOpen}
      data-testid={`pending-item-open-${item.subjectId}`}
    >
      <Trans>Відкрити</Trans>
    </Button>
  )
}

const DECISION =
  // Stryker disable next-line StringLiteral: layout classes only, happy-dom computes no layout
  'flex-wrap justify-start max-[374px]:gap-2 max-[374px]:*:px-3 sm:max-lg:*:flex-none lg:justify-end'

function Actions({ item, zone, onActed, onRejectStateChange }: PendingItemRowProps) {
  const has = (a: PendingItemOrUnknown['actions'][number]) => item.actions.includes(a)
  const decide = zone === 'mine' && has('approve') && has('reject')

  if (item.kind === 'PROJECT_APPROVAL' && decide) {
    return (
      <ProjectApprovalActions
        projectId={item.subjectId}
        companyName={item.titleParams.projectName}
        onActed={onActed}
        onRejectStateChange={onRejectStateChange}
        className={DECISION}
      />
    )
  }
  if (item.kind === 'SHARE_APPROVAL' && decide) {
    return (
      <SeniorShareApprovalActions
        scope={shareScopeOf(item)}
        id={item.subjectId}
        approvalId={item.approvalId}
        percent={item.pendingPercent}
        onActed={onActed}
        onRejectStateChange={onRejectStateChange}
        className={DECISION}
      />
    )
  }
  if (item.kind === 'SHARE_APPROVAL' && zone === 'proposedByMe' && has('cancel')) {
    return (
      <CancelPendingShareButton
        scope={shareScopeOf(item)}
        id={item.subjectId}
        subject={item.titleParams.projectName ?? item.titleParams.seniorName}
        currentPercent={item.currentPercent}
        pendingPercent={item.pendingPercent}
        onActed={onActed}
      />
    )
  }
  // Signing stays in the contract itself. An unknown kind offers 'open' or nothing: no guess at what
  // another action would even mean.
  return has('open') ? <OpenLink item={item} primary={item.kind === 'CONTRACT_TO_SIGN'} /> : null
}

export interface PendingItemRowProps {
  item: PendingItemOrUnknown
  zone: PendingZone
  onActed: () => void
  /** The reject form of this row opened or closed. */
  onRejectStateChange: (state: RejectState) => void
}

/** One row shape for every kind: the tile, what it is about, and the decision in one fixed place. */
export function PendingItemRow(props: PendingItemRowProps) {
  return (
    <RowShape item={props.item} zone={props.zone}>
      <Actions {...props} />
    </RowShape>
  )
}

function RowShape({
  item,
  zone,
  children,
}: Pick<PendingItemRowProps, 'item' | 'zone'> & { children: ReactNode }) {
  const { t, i18n } = useLingui()
  const Icon = ICONS[item.kind] ?? HelpCircle
  return (
    <div
      className="grid grid-cols-[36px_minmax(0,1fr)] gap-x-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring lg:grid-cols-[36px_minmax(0,1fr)_260px]"
      data-testid={`pending-item-row-${item.kind}-${item.subjectId}`}
      // Out of the Tab order, but the page can put the focus here when the row above goes away.
      tabIndex={-1}
    >
      <span className="mt-2 flex size-9 items-center justify-center rounded-[10px] border border-border bg-surface text-muted-foreground">
        <Icon aria-hidden className="size-4" />
      </span>
      <div className="col-start-2 grid min-w-0 gap-y-2.5 border-b border-border/60 py-2.5 lg:col-span-2 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 text-base leading-[22px] wrap-anywhere">
              {renderPendingTitle(i18n, item) ?? t`Запит на дію`}
            </p>
            {item.kind === 'CONTRACT_TO_SIGN' ? (
              <Badge variant="default" className="flex-none">
                {i18n._(DOCUMENT_STATUS_MESSAGES.READY_TO_SIGN)}
              </Badge>
            ) : null}
          </div>
          <div
            data-testid={`pending-item-meta-${item.subjectId}`}
            className="text-[13px] leading-[18px] text-muted-foreground"
          >
            <Meta item={item} zone={zone} />
            {item.kind === 'SHARE_APPROVAL' ? <ShareChange item={item} /> : null}
            {item.kind === 'PROJECT_APPROVAL' && zone === 'mine' ? (
              <ViewerShare item={item} />
            ) : null}
            {ICONS[item.kind] ? null : (
              // A kind this bundle does not know yet. A reload brings one that does.
              <p>
                <Trans>Оновіть сторінку, щоб побачити подробиці.</Trans>
              </p>
            )}
          </div>
        </div>
        <div className="min-w-0 empty:hidden lg:flex lg:flex-col lg:items-end">{children}</div>
      </div>
    </div>
  )
}

/** The words take their room unseen; a grey bar stands for each line, the tile and each button. */
const GHOST =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'animate-pulse motion-reduce:animate-none [&_dl]:invisible [&_:is(p,button,div>span)]:invisible [&_:is(p,button,div>span)]:relative [&_:is(p,button,div>span)]:after:visible [&_:is(p,button,div>span)]:after:absolute [&_:is(p,button,div>span)]:after:inset-y-0.5 [&_:is(p,button,div>span)]:after:left-0 [&_:is(p,button,div>span)]:after:w-44 [&_:is(p,button,div>span)]:after:max-w-full [&_:is(p,button,div>span)]:after:rounded-md [&_:is(p,button,div>span)]:after:bg-muted'

const SAMPLE_AGE_MS = 3 * 24 * 60 * 60_000
const SAMPLE = {
  kind: 'SHARE_APPROVAL',
  subjectType: 'USER',
  subjectId: 'sample',
  approvalId: 'sample',
  titleKind: 'SHARE_BASE_MINE',
  titleParams: {},
  link: '/pending',
  proposedBy: 'Kateryna Kovalchuk',
  actions: ['approve', 'reject'],
  currentPercent: 26,
  pendingPercent: 31,
} satisfies Omit<PendingItem & { kind: 'SHARE_APPROVAL' }, 'createdAt'>
const GHOST_IDS = {
  actions: 'pending-ghost-actions',
  approve: 'pending-ghost-approve',
  reject: 'pending-ghost-reject',
  submit: 'pending-ghost-submit',
  reason: 'pending-ghost-reason',
  discard: 'pending-ghost-discard',
}
const nothing = () => {}

/**
 * The grey stand-in of a usual share row: the row itself with sample words, so it wraps where the row
 * does. Its buttons are the bare ones, without the hooks that send: a sample value reaches no request.
 */
export function PendingGhostRow() {
  const [createdAt] = useState(() => new Date(Date.now() - SAMPLE_AGE_MS).toISOString())
  return (
    <div aria-hidden inert data-testid="pending-loading-row" className={GHOST}>
      <RowShape item={{ ...SAMPLE, createdAt }} zone="mine">
        <DecisionActions
          testIds={GHOST_IDS}
          busy
          approve={{ pending: false, error: null, run: nothing }}
          reject={{
            pending: false,
            error: null,
            unanswered: false,
            title: '',
            description: '',
            placeholder: '',
            run: nothing,
          }}
          className={DECISION}
        />
      </RowShape>
    </div>
  )
}
