import type { ReactNode } from 'react'
import {
  Bitcoin,
  Brain,
  Briefcase,
  Building2,
  Clapperboard,
  Cloud,
  Dices,
  Ellipsis,
  GraduationCap,
  HeartPulse,
  Landmark,
  Loader2,
  Lock,
  Megaphone,
  Plane,
  ShieldCheck,
  ShoppingCart,
  Truck,
  UserSearch,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Vacancy, VacancyDomain, VacancyStatus } from '@crm/shared'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import {
  DOMAIN_LABELS,
  getVacancyDeleteGate,
  getVacancyPublishGate,
  VACANCY_STATUS_LABEL_MESSAGES,
} from '../constants'
import type { VacancyActions } from '../use-vacancy-actions'

const DOMAIN_ICONS: Record<VacancyDomain, LucideIcon> = {
  AI: Brain,
  EDTECH: GraduationCap,
  ECOMMERCE: ShoppingCart,
  FINTECH: Landmark,
  IGAMING: Dices,
  ADULT: Lock,
  SAAS: Cloud,
  HEALTHTECH: HeartPulse,
  ADTECH: Megaphone,
  LOGISTICS: Truck,
  PROPTECH: Building2,
  TRAVEL: Plane,
  MEDIA: Clapperboard,
  WEB3: Bitcoin,
  HRTECH: UserSearch,
  CYBERSEC: ShieldCheck,
  OTHER: Briefcase,
}

/** The domain as a picture; its name is there for a screen reader and on hover. */
export function DomainIcon({ domain, className }: { domain: VacancyDomain; className?: string }) {
  const Icon = DOMAIN_ICONS[domain]
  return (
    <span title={DOMAIN_LABELS[domain]} className={cn('text-muted-foreground', className)}>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="sr-only">{DOMAIN_LABELS[domain]}</span>
    </span>
  )
}

const STATUS_CLASS: Record<VacancyStatus, string> = {
  DRAFT: 'border-border bg-surface text-foreground',
  PUBLISHED: 'border-green-500/30 bg-green-500/10 text-green-400',
  CLOSED: 'border-red-500/30 bg-red-500/10 text-red-400',
}

export function VacancyStatusPill({ status, testId }: { status: VacancyStatus; testId: string }) {
  const { i18n } = useLingui()
  return (
    <span
      data-testid={testId}
      className={cn(
        'inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-md border px-1.5 text-xs font-medium',
        // Stryker disable next-line StringLiteral: colour only; the label names the status
        STATUS_CLASS[status],
      )}
    >
      {i18n._(VACANCY_STATUS_LABEL_MESSAGES[status])}
    </span>
  )
}

/**
 * A menu line that says itself why it cannot be used: a finger has no hover for a tooltip. The arrow
 * keys stop on it (a `disabled` item is skipped), so the reason is read out too.
 */
function GatedItem({
  reason,
  onSelect,
  testId,
  className,
  children,
}: {
  reason: string | null
  onSelect: () => void
  testId: string
  className?: string
  children: ReactNode
}) {
  return (
    <DropdownMenuItem
      aria-disabled={reason !== null || undefined}
      onSelect={(event) => (reason === null ? onSelect() : event.preventDefault())}
      data-testid={testId}
      className={cn(MENU_ITEM, className)}
    >
      <span
        // Stryker disable next-line StringLiteral,ConditionalExpression,EqualityOperator: colour only; `aria-disabled` carries the state
        className={reason === null ? undefined : 'opacity-50'}
      >
        {children}
      </span>
      {reason ? <span className="text-xs text-muted-foreground">{reason}</span> : null}
    </DropdownMenuItem>
  )
}

// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const MENU_ITEM =
  'max-w-64 flex-col items-start justify-center gap-0.5 max-lg:min-h-11 pointer-coarse:min-h-11'

/** «Дії» of one vacancy, the same on the list and on its page. */
export function VacancyMenu({
  vacancy,
  actions,
  pending,
  blocked,
  onEdit,
  className,
}: {
  vacancy: Vacancy
  actions: VacancyActions
  /** A write of this vacancy is on its way. */
  pending: boolean
  /** Its last write is not over, on its way or without an answer: no other one is sent. */
  blocked: boolean
  /** Only where «Редагувати» is not a button of its own. */
  onEdit?: (vacancy: Vacancy) => void
  className?: string
}) {
  const { t } = useLingui()
  const { id, title, status } = vacancy
  const publishGate = getVacancyPublishGate(vacancy)
  const deleteGate = getVacancyDeleteGate(vacancy)
  const publishReason = publishGate.canPublish ? null : publishGate.tooltip
  const Icon = pending ? Loader2 : Ellipsis
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t`Дії: ${title}`}
        aria-busy={pending || undefined}
        aria-disabled={blocked || undefined}
        // The menu stays shut while a write is not over; the button keeps its place and focus.
        onPointerDown={(event) => blocked && event.preventDefault()}
        onKeyDown={(event) => blocked && event.key !== 'Tab' && event.preventDefault()}
        data-testid={`vacancy-more-${id}`}
        className={cn(
          'flex size-11 items-center justify-center rounded-lg text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:opacity-45 lg:pointer-fine:size-8',
          className,
        )}
      >
        <Icon
          aria-hidden
          // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: motion only; `aria-busy` carries the state
          className={cn('size-5', pending && 'animate-spin')}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {status === 'DRAFT' ? (
          <GatedItem
            reason={publishReason}
            onSelect={() => actions.publish(vacancy)}
            testId={`vacancy-publish-${id}`}
          >
            <Trans>Опублікувати</Trans>
          </GatedItem>
        ) : null}
        {status === 'CLOSED' ? (
          <GatedItem
            reason={publishReason}
            onSelect={() => actions.restore(vacancy)}
            testId={`vacancy-reopen-${id}`}
          >
            <Trans>Відновити</Trans>
          </GatedItem>
        ) : null}
        {onEdit ? (
          <GatedItem reason={null} onSelect={() => onEdit(vacancy)} testId={`vacancy-edit-${id}`}>
            <Trans>Редагувати</Trans>
          </GatedItem>
        ) : null}
        {status === 'PUBLISHED' ? (
          <GatedItem
            reason={null}
            onSelect={() => actions.close(vacancy)}
            testId={`vacancy-close-${id}`}
          >
            <Trans>Закрити вакансію</Trans>
          </GatedItem>
        ) : null}
        <GatedItem
          reason={deleteGate.canDelete ? null : deleteGate.tooltip}
          onSelect={() => actions.remove(vacancy)}
          testId={deleteGate.canDelete ? `vacancy-delete-${id}` : `vacancy-delete-disabled-${id}`}
          className="text-red-400 focus:text-red-400"
        >
          <Trans>Видалити вакансію</Trans>
        </GatedItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
