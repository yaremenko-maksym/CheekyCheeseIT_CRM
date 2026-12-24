import { createFileRoute, Outlet, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useAuth } from '@/context/auth'
import { fetchOnboardingStatus } from '@/context/onboarding'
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

  // A step belongs to one account: ticks and answers of another one do not carry over
  return user ? <Outlet key={user.id} /> : null
}
