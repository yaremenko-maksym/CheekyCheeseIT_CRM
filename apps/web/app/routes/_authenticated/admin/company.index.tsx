import { createFileRoute } from '@tanstack/react-router'
import { Trans } from '@lingui/react/macro'
import { CompanyDetailsForm, CompanyDetailsSkeleton } from '@/components/admin/CompanyDetailsForm'
import { useCompanyDetails } from '@/hooks/use-company-details'
import { useRoutePending } from '@/hooks/use-route-pending'
import { LoadFailed, StaleNotice } from './components/publish/LoadFailed'

// Stryker disable next-line StringLiteral: the generated route tree sets the path; this literal only types it.
export const Route = createFileRoute('/_authenticated/admin/company/')({
  component: CompanyDetailsPage,
})

function CompanyDetailsPage() {
  const query = useCompanyDetails()
  const { pending, showSkeleton } = useRoutePending(query.isLoading && query.errorUpdateCount === 0)

  async function reload() {
    const { data } = await query.refetch({ throwOnError: true })
    // Stryker disable next-line ConditionalExpression,StringLiteral: with throwOnError a resolved refetch always has data, so this only narrows the type.
    if (!data) throw new Error('Company details reload returned no data')
    return data
  }

  return (
    <div className="flex w-full max-w-[760px] flex-col gap-3">
      <div>
        <h2 className="text-xl leading-7 font-semibold max-sm:sr-only">
          <Trans>Реквізити компанії</Trans>
        </h2>
        <p className="mt-1 text-[13px] leading-[18px] text-muted-foreground">
          <Trans>Збережені значення діють для контрактів, які ще не надіслано на підпис.</Trans>
        </p>
      </div>
      {query.isError && query.data ? <StaleNotice onRetry={() => void query.refetch()} /> : null}
      {pending ? (
        showSkeleton && <CompanyDetailsSkeleton />
      ) : query.data ? (
        <CompanyDetailsForm details={query.data} onReload={reload} />
      ) : (
        <LoadFailed
          title={<Trans>Не вдалося завантажити реквізити компанії.</Trans>}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
    </div>
  )
}
