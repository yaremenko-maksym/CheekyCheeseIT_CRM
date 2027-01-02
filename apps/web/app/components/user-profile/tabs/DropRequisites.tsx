import { Trans, useLingui } from '@lingui/react/macro'
import { TriangleAlert } from 'lucide-react'
import type { UserProfileDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { RecordField, RecordFields, RecordSection, SectionAction } from '../RecordSection'

/** A DROP is paid only to filled requisites, so his own overview says at once that they are missing. */
export function RequisitesMissingBanner({ onGoToRequisites }: { onGoToRequisites: () => void }) {
  return (
    <div
      role="alert"
      className="rounded-xl border border-border bg-card p-4"
      data-testid="drop-requisites-missing-banner"
    >
      <p className="flex items-center gap-3 text-[15px] leading-5 font-semibold">
        <TriangleAlert className="size-5 shrink-0 text-amber-300" aria-hidden />
        <Trans>Реквізити не заповнено</Trans>
      </p>
      <p className="mt-1 pl-8 text-[13px] leading-5 text-muted-foreground">
        <Trans>
          Без реквізитів ми не зможемо вам заплатити. Вкажіть гаманець USDT або банківський рахунок
        </Trans>
      </p>
      <Button
        variant="secondary"
        className="mt-3 h-11 px-5"
        onClick={onGoToRequisites}
        data-testid="drop-requisites-missing-cta"
      >
        <Trans>Заповнити реквізити</Trans>
      </Button>
    </div>
  )
}

/** The DROP's own requisites on the overview: read here, changed in their section. */
export function DropRequisites({
  user,
  onGoToRequisites,
}: {
  user: UserProfileDto
  onGoToRequisites: () => void
}) {
  const { t } = useLingui()
  const usdt = user.paymentMethod === 'USDT_ERC20'
  return (
    <RecordSection
      title={<Trans>Реквізити для виплат</Trans>}
      testId="drop-requisites-snippet"
      action={
        <SectionAction
          onClick={onGoToRequisites}
          label={t`Змінити реквізити`}
          testId="drop-requisites-snippet-edit-btn"
        >
          <Trans>Змінити</Trans>
        </SectionAction>
      }
    >
      <RecordFields>
        {usdt ? (
          <RecordField label={<Trans>Гаманець USDT</Trans>}>{user.walletUsdtErc20}</RecordField>
        ) : (
          <>
            <RecordField label={<Trans>Отримувач</Trans>}>{user.bankUahRecipient}</RecordField>
            <RecordField label="IBAN">{user.bankUahIban}</RecordField>
            {user.bankUahRnokpp && (
              <RecordField label={<Trans>РНОКПП</Trans>}>{user.bankUahRnokpp}</RecordField>
            )}
            {user.bankUahBankName && (
              <RecordField label={<Trans>Банк</Trans>}>{user.bankUahBankName}</RecordField>
            )}
          </>
        )}
      </RecordFields>
    </RecordSection>
  )
}
