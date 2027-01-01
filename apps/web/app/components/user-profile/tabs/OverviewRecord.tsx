import type { ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, type UserProfileDto, type ViewPermissions } from '@crm/shared'
import { CancelPendingShareButton } from '@/components/pending-share/cancel-pending-share'
import { RoleChips } from '@/components/users/RoleChips'
import { formatAmount } from '@/lib/format-amount'
import { hasRealPhone } from '@/lib/format-phone'
import { useLocale } from '@/lib/i18n'
import { safeTelegramHref } from '@/lib/tg-url'
import { EmailText, RecordField, RecordFields, RecordSection, TelegramText } from '../RecordSection'
import { cn } from '@/lib/utils'

/** The read-only groups of the overview. What is shown follows `permissions`, never the values. */
type Props = { user: UserProfileDto; permissions: ViewPermissions }

// By touch 44 px tall, without making the row taller; a value on two lines keeps its room.
const LINK = cn(
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'rounded-sm underline-offset-4 hover:underline pointer-coarse:-my-[11px] pointer-coarse:items-center',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
  'pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:py-[11px]',
)

export function ContactFields({ user, action }: { user: UserProfileDto; action?: ReactNode }) {
  const telegram = user.telegram ? safeTelegramHref(user.telegram) : null
  return (
    <RecordSection title={<Trans>Контакти</Trans>} action={action} testId="profile-contacts">
      <RecordFields>
        <RecordField label={<Trans>Робоча пошта</Trans>}>
          {user.email && (
            <a href={`mailto:${user.email}`} aria-label={user.email} className={LINK}>
              <EmailText>{user.email}</EmailText>
            </a>
          )}
        </RecordField>
        {/* Only for the owner and an ADMIN; without an address the row is not there, as on main. */}
        {user.personalEmail && (
          <RecordField label={<Trans>Особиста пошта</Trans>}>
            <a
              href={`mailto:${user.personalEmail}`}
              aria-label={user.personalEmail}
              className={LINK}
            >
              <EmailText>{user.personalEmail}</EmailText>
            </a>
            {user.personalEmailCanLogin === false && (
              <span
                className="block text-[13px] leading-5 text-amber-300"
                data-testid="personal-email-not-confirmed-badge"
              >
                <Trans>не підтверджено</Trans>
              </span>
            )}
          </RecordField>
        )}
        <RecordField label={<Trans>Телефон</Trans>}>
          {hasRealPhone(user.phone) && (
            <a
              href={`tel:${user.phone}`}
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              className={`${LINK} tabular-nums`}
            >
              {user.phone}
            </a>
          )}
        </RecordField>
        <RecordField label="Telegram">
          {telegram ? (
            <a href={telegram} target="_blank" rel="noopener noreferrer" className={LINK}>
              <TelegramText>{user.telegram!}</TelegramText>
            </a>
          ) : (
            user.telegram
          )}
        </RecordField>
      </RecordFields>
    </RecordSection>
  )
}

export function MoneyFields({
  user,
  permissions,
  showsPendingBanner,
  action,
}: Props & { showsPendingBanner: boolean; action?: ReactNode }) {
  const { t } = useLingui()
  const { salary, share, managerShare, paymentMethodKpi } = permissions.fields
  if (!salary && !share && !managerShare && !paymentMethodKpi) return null
  const pending = showsPendingBanner ? null : user.pendingSeniorShare
  const proposed = pending && (pending.percent ?? pending.effectivePercentAfterApproval)
  return (
    <RecordSection title={<Trans>Гроші</Trans>} action={action} testId="profile-money">
      <RecordFields>
        {salary && (
          <RecordField label={<Trans>Зарплата</Trans>}>
            {user.monthlySalary && (
              <span className="tabular-nums">
                {formatAmount(user.monthlySalary, user.salaryCurrency ?? 'USD')}
              </span>
            )}
          </RecordField>
        )}
        {share && (
          <RecordField label={<Trans>Частка</Trans>}>
            <span className="tabular-nums">
              {(user.role === 'DROP' ? user.dropSharePercent : user.seniorSharePercent) ?? 0}%
            </span>
            {pending && (
              <div className="mt-1 space-y-1">
                <p className="tabular-nums" data-testid="user-senior-share-pending-badge">
                  {t`Запропоновано ${proposed}%`}
                </p>
                <p className="text-[13px] leading-5 text-muted-foreground">
                  <Trans>
                    Чекає підтвердження від {pending.approverName}. Поки діє{' '}
                    {user.seniorSharePercent}%
                  </Trans>
                </p>
                {permissions.actions.includes('set-note') && (
                  <CancelPendingShareButton
                    scope="user"
                    id={user.id}
                    pendingPercent={proposed ?? 0}
                  />
                )}
              </div>
            )}
          </RecordField>
        )}
        {managerShare && (
          <RecordField
            label={<Trans>Частка чистого прибутку</Trans>}
            testId="profile-manager-share"
          >
            {user.managerSharePercent != null && (
              <span className="tabular-nums">{user.managerSharePercent}%</span>
            )}
          </RecordField>
        )}
        {paymentMethodKpi && (
          <RecordField label={<Trans>Спосіб виплати</Trans>}>
            {user.paymentMethod === 'USDT_ERC20'
              ? 'USDT (ERC-20)'
              : user.paymentMethod === 'BANK_UAH_FOP'
                ? t`ФОП (UAH)`
                : null}
          </RecordField>
        )}
      </RecordFields>
    </RecordSection>
  )
}

export function WorkFields({ user, permissions, action }: Props & { action?: ReactNode }) {
  if (permissions.fields.techStack === false) return null
  return (
    <RecordSection title={<Trans>Робота</Trans>} action={action} testId="profile-work">
      <RecordFields>
        {/* A SENIOR shows the roles; the stale stack of his row is never shown. */}
        {user.role === 'SENIOR' ? (
          <RecordField label={<Trans>Технічні ролі</Trans>} testId="profile-technical-roles">
            {user.technicalRoles.length > 0 && <RoleChips roles={user.technicalRoles} />}
          </RecordField>
        ) : (
          <RecordField label={<Trans>Технології</Trans>} testId="profile-tech-stack">
            {user.techStack?.join(', ')}
          </RecordField>
        )}
      </RecordFields>
    </RecordSection>
  )
}

export function AccountFields({
  user,
  showCreatedAt,
  tos,
}: {
  user: UserProfileDto
  showCreatedAt: boolean
  /** Absent for a viewer the API does not tell: a `null` there does not mean "not accepted". */
  tos?: { acceptedAt: string | null; version: number | null } | undefined
}) {
  const locale = useLocale()
  if (!showCreatedAt && !tos) return null
  return (
    <RecordSection title={<Trans>Обліковий запис</Trans>} testId="profile-account">
      <RecordFields>
        {showCreatedAt && (
          <RecordField label={<Trans>Дата реєстрації</Trans>}>
            {formatDate(user.createdAt, locale, 'long')}
          </RecordField>
        )}
        {tos && (
          <RecordField label={<Trans>Умови використання</Trans>} testId="tos-acceptance-card">
            {tos.acceptedAt ? (
              <span data-testid="tos-accepted-text">
                <Trans>Прийнято {formatDate(tos.acceptedAt, locale, 'long')}</Trans>
                {tos.version === null ? '' : `, v${tos.version}`}
              </span>
            ) : (
              <span data-testid="tos-not-accepted-text">
                <Trans>Не прийнято</Trans>
              </span>
            )}
          </RecordField>
        )}
      </RecordFields>
    </RecordSection>
  )
}
