import { useQuery } from '@tanstack/react-query'
import { Coins, HelpCircle } from 'lucide-react'
import { Trans } from '@lingui/react/macro'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Tooltip as UITooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { companyAccountApi } from '../../finance/api'

// USDT balance formatting + short address — mirrors the (removed) CompanyAccountCard
// so the company-account KPI reads identically on /stats.
export function fmtUsdt(n: number): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function shortAddress(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr
}

// ── Company account (USDT) card ──────────────────────────────────────────────
// The sidebar card next to the chart. It used to carry the partner balances too;
// those moved to the full-width PartnerAccountsSection (partner-accounts §2.1).

export function CompanyAccountCard() {
  const { data: account, isLoading: accountLoading } = useQuery({
    queryKey: ['company-account'],
    queryFn: companyAccountApi.getAccount,
  })

  return (
    <Card
      className="overflow-hidden flex flex-col h-full"
      data-testid="stats-company-account-balance"
    >
      <CardHeader className="pb-2 pt-4 px-4">
        <div className="flex items-center gap-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Coins className="h-4 w-4 text-yellow-500" aria-hidden="true" />
            <Trans>Рахунок компанії · USDT</Trans>
          </CardTitle>
          <TooltipProvider delayDuration={200}>
            <UITooltip>
              <TooltipTrigger asChild>
                <HelpCircle className="h-3.5 w-3.5 text-muted-foreground/40 cursor-help" />
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-60 text-xs leading-relaxed">
                <Trans>
                  Накопичений USDT-баланс на рахунку компанії — поповнюється через підтверджені
                  виплати (метод «Рахунок компанії») і зменшується виведенням дивідендів.
                </Trans>
              </TooltipContent>
            </UITooltip>
          </TooltipProvider>
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        {accountLoading ? (
          <div className="space-y-1.5">
            <div className="h-7 w-32 rounded-md bg-muted animate-pulse" />
            <div className="h-3.5 w-24 rounded bg-muted animate-pulse" />
          </div>
        ) : (
          <div className="space-y-0.5">
            <p className="text-2xl font-bold tabular-nums text-yellow-500">
              {account ? `${fmtUsdt(account.balance)} USDT` : '—'}
            </p>
            {account?.walletAddress && (
              <p className="text-xs text-muted-foreground font-mono">
                {shortAddress(account.walletAddress)}
              </p>
            )}
            {!account?.walletAddress && (
              <p className="text-xs text-muted-foreground">
                <Trans>Гаманець не налаштовано</Trans>
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
