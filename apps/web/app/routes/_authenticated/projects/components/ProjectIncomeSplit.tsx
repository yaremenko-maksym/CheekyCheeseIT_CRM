import type { ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import type { ProjectDetailDto } from '@crm/shared'
import { formatNumber } from '@crm/shared'
import { BlockFailure } from '@/components/projects/BlockFailure'
import { seniorShareInForce } from '@/components/projects/senior-share-in-force'
import { useLocale } from '@/lib/i18n'
import { EXAMPLE_INCOME, splitIncome } from '../income-split'
import { dropShareInForce } from './ProjectShares'
import { Section } from './Section'

function SplitRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-x-4 border-t border-border/60 py-2.5 text-[15px] leading-5">
      <dt className="min-w-0 wrap-anywhere">{label}</dt>
      <dd className="shrink-0 tabular-nums">{children}</dd>
    </div>
  )
}

/** How an income of a project with a drop is divided, on a round example. The page decides who sees it. */
export function ProjectIncomeSplit({
  project,
  busy,
  onRetry,
}: {
  project: ProjectDetailDto
  busy: boolean
  onRetry: () => void
}) {
  const locale = useLocale()
  const title = <Trans>Розподіл доходу на прикладі</Trans>
  // The team shares did not load: the stored default may not be the share that applies. A project
  // without a senior has no name in it (the id may be masked) and nothing to wait for.
  if (project.effectiveSeniorSharePercent === null && project.seniorName) {
    return (
      <Section testId="project-drop-distribution" title={title}>
        <BlockFailure testId="project-split-unknown" busy={busy} onRetry={onRetry}>
          <Trans>Зараз приклад не можна порахувати: частка сеньйора невідома.</Trans>
        </BlockFailure>
      </Section>
    )
  }
  const seniorPercent = seniorShareInForce(project).percent
  const dropPercent = dropShareInForce(project)
  const { senior, drop, partners } = splitIncome(EXAMPLE_INCOME, seniorPercent, dropPercent)
  const amount = (value: number) => formatNumber(value, locale, { maximumFractionDigits: 2 })
  return (
    <Section testId="project-drop-distribution" title={title}>
      <dl>
        <SplitRow label={<Trans>Дохід проєкту</Trans>}>{amount(EXAMPLE_INCOME)} USD</SplitRow>
        <SplitRow label={<Trans>Сеньйору, {seniorPercent}%</Trans>}>
          <span data-testid="dist-senior-share">{amount(senior)} USD</span>
        </SplitRow>
        <SplitRow label={<Trans>Дропу, {dropPercent}%</Trans>}>
          <span data-testid="dist-drop-share">{amount(drop)} USD</span>
        </SplitRow>
        <SplitRow label={<Trans>Двом партнерам, порівну</Trans>}>
          <span data-testid="dist-partner-share">
            {amount(partners[0])} + {amount(partners[1])} USD
          </span>
        </SplitRow>
      </dl>
    </Section>
  )
}
