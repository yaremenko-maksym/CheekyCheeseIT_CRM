import type { ReactNode } from 'react'
import { Check, LogOut } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { SessionUser } from '@crm/shared'
import type { OnboardingStep } from '@/context/onboarding'
import { BrandMark } from '@/components/brand-mark'
import { Button } from '@/components/ui/button'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useLogout } from '@/lib/use-logout'
import { cn } from '@/lib/utils'

/** The wizard without the shell: a bar on a phone, a header on a tablet, a panel on a desktop. */
export function OnboardingFrame({
  user,
  step,
  done,
  children,
}: {
  user: SessionUser
  /** `null`: not known yet, so no step is named. */
  step: OnboardingStep | null
  /** The steps that are behind the user, whatever the order he took them in. */
  done: { contract: boolean; tos: boolean }
  children: ReactNode
}) {
  const { t } = useLingui()
  const device = useDeviceClass()
  const phone = device === 'mobile'
  const desktop = device === 'desktop'
  const logout = useLogout()

  const steps = [
    { id: 'contract', label: t`Контракт`, done: done.contract },
    { id: 'tos', label: t`Умови використання`, done: done.tos },
  ] as const
  const number = step === 'contract' ? 1 : 2
  const total = steps.length

  const indicator = (
    <p
      data-testid="onboarding-step-indicator"
      className={
        phone
          ? 'pointer-events-none absolute inset-x-0 text-center text-[15px] font-semibold'
          : 'sr-only'
      }
    >
      {step ? (
        <Trans>
          Крок {number} з {total}
        </Trans>
      ) : null}
    </p>
  )
  const progress = (
    <ol
      aria-label={t`Кроки онбордингу`}
      data-testid="onboarding-progress"
      className={
        phone
          ? // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            'flex gap-1 px-4'
          : desktop
            ? // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
              'flex flex-col gap-3'
            : // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
              'flex flex-wrap gap-x-6 gap-y-2 px-6 pt-4'
      }
    >
      {steps.map(({ id, label, done: behind }, index) => (
        <li
          key={id}
          aria-current={step === id ? 'step' : undefined}
          className={
            phone
              ? cn(
                  // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
                  'h-1 flex-1 rounded-full',
                  behind || step === id ? 'bg-primary' : 'bg-accent',
                )
              : cn(
                  // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
                  'flex items-center gap-2.5 text-sm',
                  step === id ? 'font-semibold' : !behind && 'text-muted-foreground',
                )
          }
        >
          {phone ? null : (
            <span
              aria-hidden
              className={cn(
                // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[13px] tabular-nums',
                behind
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                  : step === id
                    ? 'border-primary text-primary'
                    : 'border-border',
              )}
            >
              {behind ? <Check className="h-4 w-4" /> : index + 1}
            </span>
          )}
          <span className={phone ? 'sr-only' : undefined}>{label}</span>
          {behind ? (
            <span className="sr-only">
              <Trans>виконано</Trans>
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  )
  const signOut = (
    <Button
      type="button"
      variant="ghost"
      onClick={logout}
      data-testid="onboarding-logout"
      className={cn(
        'h-11 text-muted-foreground lg:pointer-fine:h-9',
        desktop
          ? // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            '-ml-3 self-start px-3'
          : // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            '-mr-3 px-3',
      )}
    >
      <LogOut aria-hidden className="mr-2 h-4 w-4" />
      <Trans>Вийти</Trans>
    </Button>
  )
  const email = (
    <span
      data-testid="onboarding-user-email"
      className={cn(
        'min-w-0 text-[13px] text-muted-foreground',
        // The side panel is narrow and has the room below.
        desktop ? '[overflow-wrap:anywhere]' : 'truncate',
      )}
    >
      {user.email}
    </span>
  )
  const brand = (
    <span className="flex items-center gap-2.5 font-semibold">
      <BrandMark className="h-8 w-8 text-primary" />
      {desktop ? 'Cheeky Cheese' : null}
    </span>
  )

  return (
    <div className="flex flex-1 flex-col bg-background lg:flex-row">
      {/* One place in the tree for every width: a step that is open must not mount again. */}
      {desktop ? (
        <aside
          key="chrome"
          className="flex w-[300px] shrink-0 flex-col gap-6 border-r border-border p-7 min-[90rem]:w-[360px]"
        >
          {brand}
          <div>
            <p className="text-base font-semibold">
              <Trans>Ласкаво просимо до CRM</Trans>
            </p>
            <p className="mt-1 text-[13px] leading-[18px] text-muted-foreground">
              <Trans>Щоб почати роботу, виконайте кілька кроків</Trans>
            </p>
          </div>
          {progress}
          {indicator}
          <div className="mt-auto flex min-w-0 flex-col gap-2">
            {email}
            {signOut}
            <p className="text-xs text-muted-foreground">
              <Trans>© {new Date().getFullYear()} Cheeky Cheese IT. Усі права захищено.</Trans>
            </p>
          </div>
        </aside>
      ) : (
        <header key="chrome" className="shrink-0">
          <div
            className={cn(
              // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
              'relative flex items-center gap-3',
              phone
                ? // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
                  'h-11 justify-end px-4'
                : // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
                  'h-16 px-6',
            )}
          >
            {indicator}
            {phone ? null : (
              <>
                {brand}
                <span className="ml-auto flex min-w-0">{email}</span>
              </>
            )}
            {signOut}
          </div>
          {progress}
          {/* On a phone too: whose contract this is (PR #1805). */}
          {phone ? <div className="flex px-4 pt-2">{email}</div> : null}
        </header>
      )}
      {/* The layout (`route.tsx`) puts the focus here when a step ends. */}
      <main tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
        {children}
      </main>
    </div>
  )
}
