import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { m, AnimatePresence } from 'motion/react'
import { z } from 'zod'
import { CircleCheck, CloudAlert } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import type { OnboardingStatusDto, SessionUser } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { fetchOnboardingStatus } from '@/context/onboarding'
import { AcceptTosStep } from '@/components/onboarding/AcceptTosStep'
import { ContractWaitScreen } from '@/components/onboarding/ContractWaitScreen'
import { OnboardingFrame, type OnboardingStep } from '@/components/onboarding/OnboardingFrame'
import { SignContractStep } from '@/components/onboarding/SignContractStep'
import { RetryButton, Step, StepNotice } from '@/components/onboarding/step-parts'
import { RetryAdvice } from '@/components/retry-advice'
import { LoadingSkeleton } from '@/components/ui/loading-skeleton'
import { useRoutePending } from '@/hooks/use-route-pending'

// Search params schema — ?step=contract|tos
const onboardingSearchSchema = z.object({
  step: z.enum(['contract', 'tos']).optional(),
})

export const Route = createFileRoute('/_authenticated/onboarding/')({
  validateSearch: onboardingSearchSchema,
  component: OnboardingPage,
})

function OnboardingPage() {
  const { user } = useAuth()
  return user ? <Wizard user={user} /> : null
}

function Wizard({ user }: { user: SessionUser }) {
  const search = Route.useSearch()
  const query = useQuery<OnboardingStatusDto>({
    queryKey: ['onboarding-status'],
    queryFn: fetchOnboardingStatus,
    staleTime: 0,
    // A3-4: poll every 15s ONLY while waiting for ADMIN to mark the contract
    // ready (requiresContract=true AND contractReady=false → ContractWaitScreen).
    // No polling needed once the user can sign (contractReady=true) or after
    // onboarding completes (requiresContract=false) — avoids unnecessary traffic
    // during sign/done states (code-review MED-2).
    refetchInterval: ({ state: { data } }) =>
      data?.requiresContract === true && data.contractReady !== true
        ? 15_000
        : // Stryker disable next-line BooleanLiteral: the library polls by a number only, true and false are both no polling
          false,
  })
  const status = query.data
  // `isLoading` is false for a read parked offline: that is a failure too, not endless loading.
  // The first load only: another try keeps the failure, with its button, on the screen.
  const { pending, showSkeleton } = useRoutePending(query.isLoading && query.errorUpdateCount === 0)

  // The status alone decides, so no other step shows first, not even for a frame. The onboarding
  // layout (`route.tsx` here) leaves for the dashboard once nothing is required.
  let step: OnboardingStep = null
  if (status?.requiresTos && (search.step === 'tos' || !status.requiresContract)) step = 'tos'
  else if (status) step = status.requiresContract ? 'contract' : 'done'

  return (
    <OnboardingFrame
      user={user}
      step={step}
      done={{ contract: status?.requiresContract === false, tos: status?.requiresTos === false }}
    >
      {!status ? (
        <Step title={<Trans>Ласкаво просимо до CRM</Trans>}>
          {!pending ? (
            <StepNotice
              testId="onboarding-status-failed"
              icon={CloudAlert}
              iconClass="text-destructive"
              title={<Trans>Не вдалося перевірити, що лишилося зробити</Trans>}
              text={<RetryAdvice />}
            >
              <RetryButton busy={query.isFetching} onClick={() => void query.refetch()} />
            </StepNotice>
          ) : showSkeleton ? (
            <LoadingSkeleton data-testid="onboarding-loading" className="h-40 rounded-xl" />
          ) : (
            <div className="min-h-40" aria-busy="true" />
          )}
        </Step>
      ) : (
        <AnimatePresence mode="wait">
          <m.div
            key={step}
            // Stryker disable next-line ObjectLiteral: a presentational fade; no browser check measures it
            initial={{ opacity: 0 }}
            // Stryker disable next-line ObjectLiteral: a presentational fade; no browser check measures it
            animate={{ opacity: 1 }}
            // Stryker disable next-line ObjectLiteral: a presentational fade; no browser check measures it
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            data-testid={`onboarding-step-${step}`}
            className="flex flex-1 flex-col"
          >
            {step === 'tos' ? (
              <AcceptTosStep user={user} />
            ) : step === 'done' ? (
              <Done />
            ) : status.contractReady ? (
              // A3-4: a draft is waited for, a ready contract is signed.
              <SignContractStep user={user} />
            ) : (
              <ContractWaitScreen />
            )}
          </m.div>
        </AnimatePresence>
      )}
    </OnboardingFrame>
  )
}

function Done() {
  return (
    <Step
      title={
        <>
          <CircleCheck aria-hidden className="mb-4 h-10 w-10 text-emerald-400" />
          <Trans>Онбординг завершено</Trans>
        </>
      }
      lead={<Trans>Відкриваємо дашборд</Trans>}
    >
      {null}
    </Step>
  )
}
