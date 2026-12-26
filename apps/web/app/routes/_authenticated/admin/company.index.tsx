import { createFileRoute } from '@tanstack/react-router'
import { Trans } from '@lingui/react/macro'
import { CompanyDetailsForm, CompanyDetailsSkeleton } from '@/components/admin/CompanyDetailsForm'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useCompanyDetails } from '@/hooks/use-company-details'
import { useRoutePending } from '@/hooks/use-route-pending'

// Stryker disable next-line StringLiteral: the generated route tree sets the path; this literal only types it.
export const Route = createFileRoute('/_authenticated/admin/company/')({
  component: CompanyDetailsPage,
})

function CompanyDetailsPage() {
  const query = useCompanyDetails()
  const { pending, showSkeleton } = useRoutePending(query.isLoading)

  async function reload() {
    const { data } = await query.refetch({ throwOnError: true })
    // Stryker disable next-line ConditionalExpression,StringLiteral: with throwOnError a resolved refetch always has data, so this only narrows the type.
    if (!data) throw new Error('Company details reload returned no data')
    return data
  }

  return (
    <div className="flex w-full max-w-3xl flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold max-sm:sr-only">
          <Trans>Реквізити компанії</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>Збережені значення діють для контрактів, які ще не надіслано на підпис.</Trans>
        </p>
      </div>
      {pending ? (
        showSkeleton && <CompanyDetailsSkeleton />
      ) : query.data ? (
        <CompanyDetailsForm details={query.data} onReload={reload} />
      ) : (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>
              <Trans>Не вдалося завантажити реквізити компанії.</Trans>
            </span>
            <Button
              variant="outline"
              className="h-11 lg:h-9"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <Trans>Повторити</Trans>
            </Button>
          </AlertDescription>
        </Alert>
      )}
    </div>
  )
}
