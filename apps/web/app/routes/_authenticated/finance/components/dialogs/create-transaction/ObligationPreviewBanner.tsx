import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ObligationPreview } from './shared'

const SHARE_SOURCE_LABEL: Record<ObligationPreview['source'], MessageDescriptor> = {
  PROJECT: msg`проєкт`,
  TEAM: msg`команда`,
  USER_DEFAULT: msg`за замовчуванням`,
}

// task-admin-income-unified (AC5/AC6). Pre-submit preview of the obligation(s)
// this income books — the exact beneficiary, the exact percent + its source, and
// an amount computed with the SAME `roundShareAmount` the server books with (see
// `computeObligationPreviews`).
export function ObligationPreviewBanner({
  obligationPreviews,
  hasPositiveAmount,
  fmtUsdt,
}: {
  obligationPreviews: ObligationPreview[]
  hasPositiveAmount: boolean
  fmtUsdt: (n: number) => string
}) {
  const { t } = useLingui()

  // One whole sentence per role and state: the word order differs between the languages.
  const sentence = ({ role, name, amount }: ObligationPreview) => {
    const beneficiary = <span className="font-medium">{name}</span>
    if (!hasPositiveAmount) {
      // task-admin-income-unified (§3, AC7): an empty/zero amount must NOT
      // claim a $0.00 figure — that reads as "no share will be created",
      // the opposite of the truth. Stay silent on the number, keep the
      // qualitative fact ("a share WILL be booked") — see the module doc
      // above §3 for why the condition is deliberately wider than "receiver
      // is an admin".
      return role === 'SENIOR' ? (
        <Trans>Сеньйору {beneficiary} буде створена частка</Trans>
      ) : (
        <Trans>Дропу {beneficiary} буде створена частка</Trans>
      )
    }
    const credited = (
      <span
        className="font-bold tabular-nums"
        data-testid={`admin-income-obligation-amount-${role.toLowerCase()}`}
      >
        {fmtUsdt(amount)} USDT
      </span>
    )
    return role === 'SENIOR' ? (
      <Trans>
        Сеньйору {beneficiary} буде нараховано {credited}
      </Trans>
    ) : (
      <Trans>
        Дропу {beneficiary} буде нараховано {credited}
      </Trans>
    )
  }

  return (
    <div
      className="space-y-1 border-t border-primary/20 bg-primary/5 px-4 py-2.5 text-xs"
      data-testid="admin-income-obligation-preview"
    >
      {obligationPreviews.map((p) => (
        <p key={p.role} data-testid={`admin-income-obligation-preview-${p.role.toLowerCase()}`}>
          {sentence(p)}{' '}
          <Trans>
            (частка {p.percent}%, джерело:{' '}
            <span data-testid={`admin-income-obligation-source-${p.role.toLowerCase()}`}>
              {t(SHARE_SOURCE_LABEL[p.source])}
            </span>
            )
          </Trans>
        </p>
      ))}
    </div>
  )
}
