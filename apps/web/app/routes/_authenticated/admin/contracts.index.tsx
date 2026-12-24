import type { ReactNode } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, FileText } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { contractTargetRoleSchema, formatDate } from '@crm/shared'
import type { ContractTargetRole, ContractTemplateRow, Locale } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { LoadingSkeleton } from '@/components/ui/loading-skeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { ByDevice } from '@/hooks/use-device-class'
import { useRoutePending } from '@/hooks/use-route-pending'
import { api } from '@/lib/axios'
import { useLocale } from '@/lib/i18n'
import { LoadFailed, StaleNotice } from './components/publish/LoadFailed'

export const Route = createFileRoute('/_authenticated/admin/contracts/')({
  component: ContractsListPage,
})

// Every contract target role (ADMIN excluded per spec), in schema order
const ALL_ROLES: readonly ContractTargetRole[] = contractTargetRoleSchema.options

type ActiveByRole = Partial<Record<ContractTargetRole, ContractTemplateRow>>

function ContractsListPage() {
  const query = useQuery<ContractTemplateRow[]>({
    queryKey: ['contract-templates-all'],
    queryFn: async () => {
      const res = await api.get<ContractTemplateRow[]>('/contracts/templates')
      return res.data
    },
    staleTime: 30_000,
    // Offline a read fails at once: a parked one looks like «no templates».
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    refetchOnReconnect: true,
  })
  const active: ActiveByRole = {}
  // Stryker disable next-line ArrayDeclaration: without data the rows are not drawn
  for (const template of query.data ?? [])
    if (template.isActive) active[template.targetRole] = template

  const { pending, showSkeleton } = useRoutePending(query.isLoading && query.errorUpdateCount === 0)

  let body: ReactNode
  if (pending) {
    body = showSkeleton ? <ListLoading /> : <div className="min-h-40" aria-busy="true" />
  } else if (!query.data) {
    // Without this every role would read «Не налаштовано».
    body = (
      <LoadFailed
        title={<Trans>Не вдалося завантажити шаблони</Trans>}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    )
  } else {
    body = (
      <>
        {query.isError ? <StaleNotice onRetry={() => void query.refetch()} /> : null}
        <ByDevice mobile={<PhoneList active={active} />} desktop={<Table active={active} />} />
      </>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-xl leading-7 font-semibold">
          <Trans>Шаблони договорів</Trans>
        </h2>
        <p className="text-[13px] leading-[18px] text-muted-foreground">
          <Trans>
            Один активний шаблон на роль. Нову версію отримають контракти, створені після
            публікації. Уже підготовлені контракти зберігають свій текст.
          </Trans>
        </p>
      </div>
      {body}
    </div>
  )
}

/** The rows as they will be, so that nothing under them moves. */
function ListLoading() {
  return (
    <LoadingSkeleton
      data-testid="contract-templates-loading"
      className="animate-none divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="h-[33px] max-sm:hidden" />
      {ALL_ROLES.map((role) => (
        <div key={role} data-testid="contract-templates-loading-row" className="px-3 sm:py-1">
          <div className="flex h-16 items-center sm:h-11 lg:pointer-fine:h-8">
            <Skeleton className="h-4 w-40" />
          </div>
        </div>
      ))}
    </LoadingSkeleton>
  )
}

function Status({ active }: { active: boolean }) {
  return active ? (
    <span className="inline-flex rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-xs whitespace-nowrap text-emerald-400">
      <Trans>Активний</Trans>
    </span>
  ) : (
    <span className="inline-flex rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs whitespace-nowrap text-amber-400">
      <Trans>Не налаштовано</Trans>
    </span>
  )
}

const updated = (template: ContractTemplateRow, locale: Locale) =>
  // Stryker disable next-line StringLiteral: a name the formatter does not know prints the same
  formatDate(template.createdAt, locale, 'shortYYYY')

function Table({ active }: { active: ActiveByRole }) {
  const { i18n } = useLingui()
  const locale = useLocale()
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted-foreground [&>th]:px-3 [&>th]:py-2 [&>th]:font-medium">
            <th scope="col">
              <Trans>Роль</Trans>
            </th>
            <th scope="col" className="w-20">
              <Trans>Версія</Trans>
            </th>
            <th scope="col" className="w-28">
              <Trans>Оновлено</Trans>
            </th>
            <th scope="col" className="w-36">
              <Trans>Статус</Trans>
            </th>
            <th scope="col" className="w-[152px]">
              <span className="sr-only">
                <Trans>Дії</Trans>
              </span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {ALL_ROLES.map((role) => {
            const template = active[role]
            const name = i18n._(ROLE_LABEL_MESSAGES[role])
            return (
              <tr key={role} data-testid={`contract-template-row-${role.toLowerCase()}`}>
                <th scope="row" className="px-3 py-1 text-left font-medium">
                  {name}
                </th>
                <td className="px-3 py-1 tabular-nums text-muted-foreground">
                  {template?.version}
                </td>
                <td className="px-3 py-1 tabular-nums text-muted-foreground">
                  {template ? updated(template, locale) : null}
                </td>
                <td className="px-3 py-1">
                  <Status active={template !== undefined} />
                </td>
                <td className="py-1 pr-2 pl-3">
                  <Button
                    asChild
                    variant="secondary"
                    className="h-11 w-full lg:pointer-fine:h-8"
                    data-testid={`contract-template-edit-${role.toLowerCase()}`}
                  >
                    <Link to="/admin/contracts/$role" params={{ role: role.toLowerCase() }}>
                      {template ? <Trans>Відкрити</Trans> : <Trans>Налаштувати</Trans>}
                      <span className="sr-only">{name}</span>
                    </Link>
                  </Button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function PhoneList({ active }: { active: ActiveByRole }) {
  const { i18n } = useLingui()
  const locale = useLocale()
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
      {ALL_ROLES.map((role) => {
        const template = active[role]
        return (
          <li key={role} data-testid={`contract-template-row-${role.toLowerCase()}`}>
            <Link
              to="/admin/contracts/$role"
              params={{ role: role.toLowerCase() }}
              data-testid={`contract-template-edit-${role.toLowerCase()}`}
              className="flex min-h-16 items-center gap-3 px-4 py-2.5 transition-colors active:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent max-[359px]:hidden">
                <FileText aria-hidden className="h-5 w-5" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-base leading-[22px] font-medium">
                  {i18n._(ROLE_LABEL_MESSAGES[role])}
                </span>
                <span className="text-[13px] leading-[18px] tabular-nums text-muted-foreground">
                  {template ? (
                    <Trans>
                      Версія {template.version}, {updated(template, locale)}
                    </Trans>
                  ) : (
                    <Trans>Налаштувати</Trans>
                  )}
                </span>
              </span>
              <Status active={template !== undefined} />
              <ChevronRight aria-hidden className="h-5 w-5 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        )
      })}
    </ul>
  )
}
