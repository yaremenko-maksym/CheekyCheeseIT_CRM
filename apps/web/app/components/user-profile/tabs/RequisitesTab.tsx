import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Check, Copy } from 'lucide-react'
import type { UserProfileDto, ViewPermissions } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { RecordField, RecordFields, RecordSection } from '../RecordSection'
import { SectionEdit } from '../SectionEdit'

/** Changed by the owner, and by whoever may change them for him while he is not archived. */
export function RequisitesTab({
  user,
  mode,
  permissions,
}: {
  user: UserProfileDto
  mode: 'self' | 'view'
  permissions: ViewPermissions
}) {
  const { t } = useLingui()
  const self = mode === 'self'
  const usdt = user.paymentMethod === 'USDT_ERC20'
  return (
    <RecordSection
      title={<Trans>Реквізити для виплат</Trans>}
      action={
        (self || (!user.archivedAt && permissions.actions.includes('change-requisites'))) && (
          <SectionEdit user={user} group="requisites" self={self} />
        )
      }
    >
      {self && !user.paymentMethod && (
        <p className="mb-4 text-[15px] leading-5 text-muted-foreground">
          <Trans>Оберіть спосіб виплати і заповніть реквізити</Trans>
        </p>
      )}
      <RecordFields>
        <RecordField label={<Trans>Спосіб виплати</Trans>}>
          {user.paymentMethod &&
            (usdt ? t`USDT (ERC-20), мережа Ethereum` : t`ФОП (UAH), рахунок в українському банку`)}
        </RecordField>
        {user.paymentMethod === 'USDT_ERC20' && (
          <>
            <Copied label={t`Гаманець USDT`} value={user.walletUsdtErc20} />
            {user.walletUsdtLabel && (
              <RecordField label={<Trans>Мітка</Trans>}>{user.walletUsdtLabel}</RecordField>
            )}
          </>
        )}
        {user.paymentMethod === 'BANK_UAH_FOP' && (
          <>
            <RecordField label={<Trans>Отримувач</Trans>}>{user.bankUahRecipient}</RecordField>
            <Copied label="IBAN" value={user.bankUahIban} />
            <Copied label={t`РНОКПП`} value={user.bankUahRnokpp} />
            {user.bankUahBankName && (
              <RecordField label={<Trans>Банк</Trans>}>{user.bankUahBankName}</RecordField>
            )}
          </>
        )}
      </RecordFields>
    </RecordSection>
  )
}

/** A value that is retyped into a bank or a wallet: it can be copied whole. */
function Copied({ label, value }: { label: string; value: string | null | undefined }) {
  const { t } = useLingui()
  const [copied, setCopied] = useState(false)
  const [refused, setRefused] = useState(false)
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      setRefused(true)
      return
    }
    setRefused(false)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <RecordField label={label}>
      {value && (
        <>
          <span className="flex items-center justify-between gap-2">
            <span className="min-w-0 tabular-nums">{value}</span>
            {/* Taller than the line it stands in, without making the row taller. */}
            <Button
              variant="ghost"
              size="icon"
              className="-my-3 -mr-3 size-11 shrink-0"
              aria-label={copied ? t`Скопійовано` : t`Скопіювати ${label}`}
              onClick={() => void copy(value)}
            >
              {copied ? (
                <Check className="size-4 text-primary" aria-hidden />
              ) : (
                <Copy className="size-4" aria-hidden />
              )}
            </Button>
          </span>
          {refused && (
            <p role="alert" className="text-[13px] leading-5 text-destructive">
              <Trans>Не вдалося скопіювати. Скопіюйте вручну</Trans>
            </p>
          )}
        </>
      )}
    </RecordField>
  )
}
