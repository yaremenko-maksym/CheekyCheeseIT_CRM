import { createFileRoute, Outlet, useNavigate, useSearch } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { Trans } from '@lingui/react/macro'
import { useAuth } from '@/context/auth'
import { fetchOnboardingStatus, onboardingStep } from '@/context/onboarding'
import { useLogout } from '@/lib/use-logout'
import type { OnboardingStatusDto } from '@crm/shared'
import { BrandMark } from '@/components/brand-mark'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StateFrameContext } from '@/components/state-block'
import { LogOut } from 'lucide-react'

export const Route = createFileRoute('/_authenticated/onboarding')({
  component: OnboardingRoot,
})

function OnboardingRoot() {
  const { user, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()
  const logout = useLogout()

  const { data: status, isLoading: statusLoading } = useQuery<OnboardingStatusDto>({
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
  const card = useRef<HTMLElement>(null)
  const seenStep = useRef(false)
  const step = user && status && `${user.id} ${onboardingStep(status, asked)}`
  useEffect(() => {
    if (!step) return
    if (seenStep.current) {
      // Stryker disable next-line OptionalChaining: the card is on the page whenever there is a step
      card.current?.focus()
      // The button was at the end of a long text: the step starts under the header with the account.
      window.scrollTo(0, 0)
    }
    seenStep.current = true
  }, [step])

  if (authLoading || (user && statusLoading)) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center bg-background">
        <Skeleton className="h-10 w-64 mb-4" />
        <Skeleton className="h-6 w-40" />
      </div>
    )
  }

  if (!user) return null

  return (
    // Full-screen layout without sidebar — wizard card is centred
    <div className="relative flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-12">
      {/* Logout button — top-right corner, always accessible even without sidebar */}
      <div className="absolute inset-x-4 top-4 flex items-center justify-end gap-2 sm:gap-3">
        <span
          className="min-w-0 truncate text-sm text-muted-foreground"
          data-testid="onboarding-user-email"
        >
          {user.email}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={logout}
          data-testid="onboarding-logout"
        >
          <LogOut className="mr-2 h-4 w-4" aria-hidden="true" />
          <Trans>Вийти</Trans>
        </Button>
      </div>

      {/* Brand header */}
      <div className="mb-8 flex items-center gap-3">
        <BrandMark className="h-8 w-8 text-primary" />
        <span className="text-xl font-semibold tracking-tight">CheekyCheeseIT CRM</span>
      </div>

      {/* Wizard card */}
      <main
        ref={card}
        tabIndex={-1}
        className="w-full max-w-2xl rounded-2xl border border-border bg-card p-4 sm:p-8 shadow-lg outline-none"
      >
        {/* A step belongs to one account: ticks and answers of another one do not carry over */}
        <StateFrameContext.Provider value="card">
          <Outlet key={user.id} />
        </StateFrameContext.Provider>
      </main>

      {/* Footer */}
      <p className="mt-6 text-xs text-muted-foreground">
        <Trans>© {new Date().getFullYear()} Cheeky Cheese IT. Усі права захищено.</Trans>
      </p>
    </div>
  )
}
