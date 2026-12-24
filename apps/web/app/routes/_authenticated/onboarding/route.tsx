import { createFileRoute, Outlet, useNavigate, useSearch } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useAuth } from '@/context/auth'
import { fetchOnboardingStatus, onboardingStep } from '@/context/onboarding'
import type { OnboardingStatusDto } from '@crm/shared'

export const Route = createFileRoute('/_authenticated/onboarding')({
  component: OnboardingRoot,
})

function OnboardingRoot() {
  const { user, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()

  const { data: status } = useQuery<OnboardingStatusDto>({
    queryKey: ['onboarding-status'],
    queryFn: fetchOnboardingStatus,
    enabled: !!user,
    staleTime: 0, // always fresh on onboarding page
  })

  // If user doesn't need onboarding → redirect to dashboard (/)
  useEffect(() => {
    if (!status) return
    if (!status.requiresContract && !status.requiresTos) {
      void navigate({ to: '/' })
    }
  }, [status, navigate])

  // Auth guard
  useEffect(() => {
    if (!authLoading && !user) {
      void navigate({ to: '/login' })
    }
  }, [user, authLoading, navigate])

  // A step that ends takes the focused control with it: the next one, also of another account, gets
  // the focus. The first step of a visit leaves it where the browser put it, and so does a status
  // that changes while its step stays.
  // Stryker disable next-line ObjectLiteral, BooleanLiteral: `strict` only sets the type here
  const { step: asked } = useSearch({ strict: false })
  const seenStep = useRef(false)
  const step = user && status && `${user.id} ${onboardingStep(status, asked)}`
  useEffect(() => {
    if (!step) return
    if (seenStep.current) {
      // The card is in the frame, which another account gets anew: no ref of this layout outlives it.
      document.querySelector('main')!.focus()
      // The button was at the end of a long text: the step starts under the header with the account.
      window.scrollTo(0, 0)
    }
    seenStep.current = true
  }, [step])

  // A step belongs to one account: ticks and answers of another one do not carry over
  return user ? <Outlet key={user.id} /> : null
}
