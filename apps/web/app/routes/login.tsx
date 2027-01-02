import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { AlertCircle, CheckCircle2, type LucideIcon } from 'lucide-react'
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { z } from 'zod'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { AuthProvider, useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { PublicColumn } from '@/components/public-column'

// One text for both codes on purpose: the page must not tell whether an account exists or was
// closed (owner decision 2026-12-05).
const NO_ACCESS = msg`Ця адреса не має доступу до CRM. Якщо це помилка, напишіть адміністратору.`

// copy-review PR #623 round 4 (COPY-M-8): `ERROR_MESSAGES` is now the ONE
// source of truth for which `?error=` codes this page understands —
// `searchSchema` below DERIVES its accepted values from these keys instead
// of maintaining a second, hand-written list. Before this, the two lists
// were independent: `AuthController.googleCallback`'s ordinary login path
// (NOT the invite branch) started emitting `account_mismatch` /
// `account_disabled`, nobody added them here, and `z.enum([...])` — which
// `validateSearch` calls `.parse()` on internally — threw `SearchParamError`
// on a REAL redirect, crashing to the generic error boundary. That is the
// exact same crash class `?invited=1` hit (see the comment on `searchSchema` below) —
// this time from the accepted-values list going stale, not the value shape.
// A single source of truth makes that specific divergence impossible: a
// code cannot be "in ERROR_MESSAGES but not in the schema" or vice versa,
// because the schema no longer HAS an independent list to fall behind.
//
// Exported for `__tests__/login.search-schema.spec.ts` — every entry here
// was a `[Survived] StringLiteral` mutant (Stryker mutated e.g.
// `'unauthorized'` → `''`) until that file pinned each one individually:
// only Playwright E2E (which Stryker cannot execute) previously exercised
// these exact strings end-to-end — see
// `.claude/rules/common/mutation-gate-integration-specs.md`.
export const ERROR_MESSAGES = {
  unauthorized: NO_ACCESS,
  // copy round 1 (COPY-M-3): "OAuth" is jargon a new hire has no reason to
  // know, and the failure it names — Google credential exchange failed — is
  // already worded once for `api-error.GOOGLE_CREDENTIAL_INVALID`; reusing
  // that exact text keeps the two entry points (invite-accept vs. ordinary
  // login redirect) saying the same thing for the same failure.
  google_error: msg`Не вдалося підтвердити вхід через Google. Спробуйте ще раз.`,
  // copy round 1 (COPY-M-4): the old text named a cause ("session expired")
  // that is usually wrong — `AuthController.googleCallback` also emits this
  // code when the state cookie is simply missing/mismatched OR when Google
  // never sent a `code` at all, which is the ordinary shape of clicking
  // Cancel on Google's account chooser. Names the fix (click the button
  // again) instead of guessing a cause; quotes the button label verbatim
  // (COPY-L-2 renamed it to "Увійти через Google" below).
  invalid_state: msg`Вхід не завершився. Натисніть «Увійти через Google» ще раз.`,
  // task-user-emails-invite (spec §2, §3) + copy-review PR #623 round 4
  // (COPY-H-3): the invite-accept branch of GET /auth/google/callback
  // (AuthController) redirects here on failure — see `mapInviteAcceptError`
  // in that file for the exception → code mapping. Names the most likely
  // next action (open the link again and pick the right Google account —
  // the link stays valid, `acceptPersonalEmailInvite` does not consume the
  // token on a mismatch) instead of only naming the diagnosis; the account
  // chooser this relies on is forced open by `prompt=select_account`
  // (`AuthService.buildGoogleAuthUrl`, on every Google round).
  // copy round 1 (COPY-H-1): the uk original had a gender-agreement error
  // ("по ньому" — masculine/neuter — referring back to "адресі", feminine)
  // inherited from an earlier Russian draft; also shortened by ~25 chars,
  // this was the longest banner on the screen (≈7 lines at 320px). The `en`
  // "choose the account it was sent to" was also wrong — the email was sent
  // to an ADDRESS, not an account. "обліковий запис" is the one uk word for a Google account here, never "акаунт".
  invite_email_mismatch: msg`Ви увійшли в інший обліковий запис Google. Відкрийте посилання з листа ще раз і виберіть адресу, на яку прийшов лист. Якщо ця адреса не має облікового запису Google, напишіть адміністратору.`,
  invite_expired: msg`Термін дії запрошення закінчився. Попросіть адміністратора надіслати його ще раз.`,
  // COPY-M-2: `usedAt` and `canLogin=true` are set in the SAME transaction
  // (UsersService.acceptPersonalEmailInvite) — "already used" always means
  // "already works as a login method", so the next action is the ordinary
  // Google button below, not a dead end.
  invite_used: msg`Запрошення вже використано, і особистий email підтверджено. Увійдіть через Google кнопкою нижче.`,
  // COPY-M-3: the most common real path to this code is a resend, which
  // OVERWRITES the old token hash (issuePersonalEmailInviteTx) — the old
  // link the person may still have open genuinely stops matching anything,
  // and the fix is the newer email, not retrying the same link.
  invite_invalid: msg`Посилання не працює. Відкрийте посилання з останнього листа. Якщо листа немає, попросіть адміністратора надіслати запрошення ще раз.`,
  // This Google account already signs in another address. The text does not say so: it would
  // confirm that account to whoever holds the link.
  invite_account_taken: msg`Цей обліковий запис Google не підходить для запрошення. Напишіть адміністратору.`,
  // COPY-M-8: both codes below are emitted by the ORDINARY (non-invite)
  // login path (`AuthController.googleCallback`) and previously had no
  // text at all — an unrecognised `error` value crashed `validateSearch`
  // the same way `?invited=1` once did (see the module doc above).
  account_mismatch: msg`Цей обліковий запис Google не підходить для входу. Виберіть інший або напишіть адміністратору.`,
  // LOW-2 (security-review PR #623 round 4): also reachable from the
  // invite-accept branch when the target was archived AFTER the invite was
  // issued — same code, same text, same "nothing to retry" framing.
  account_disabled: NO_ACCESS,
} satisfies Record<string, MessageDescriptor>

/** Non-empty tuple `z.enum` requires — derived from `ERROR_MESSAGES`'s own
 * keys so the two can never diverge (see the doc above). */
const ERROR_CODES = Object.keys(ERROR_MESSAGES) as [
  keyof typeof ERROR_MESSAGES,
  ...(keyof typeof ERROR_MESSAGES)[],
]

// TanStack Router's default search-param parser treats a numeric-looking
// query string (`?invited=1`) as the JSON number `1`, not the string `'1'`,
// before this schema ever sees it (confirmed live: `z.enum(['1'])` threw
// `SearchParamError` and crashed the route on a real `?invited=1` redirect —
// no test caught it because nothing exercised the schema against the
// router's actual parsed shape).
export const searchSchema = z.object({
  // An unknown code (a cut link, a code this page does not know yet) is dropped, so the person can
  // still sign in. The raw code is never shown.
  error: z.enum(ERROR_CODES).optional().catch(undefined),
  // Set on success by the SAME redirect — see AuthController.googleCallback's
  // invite branch. Deliberately NOT an error: task §2 — "Токен НЕ выдаёт
  // сессию", so the person still has to click "Войти с Google" below to
  // actually sign in; this banner just confirms the accept step worked.
  // The NUMBER 1, not '1': the router's default search parser turns `?invited=1`
  // into a number before this schema runs (see the module doc comment above and
  // `login.search-schema.spec.ts`). Any other value shows no banner.
  invited: z.literal(1).optional().catch(undefined),
})

export const Route = createFileRoute('/login')({
  validateSearch: searchSchema,
  component: LoginRoot,
})

function LoginRoot() {
  // No `skip` flag — we WANT `/auth/me` to fire so the page can detect an
  // already-authenticated user and redirect them to the CRM. When the user
  // is unauthenticated, /auth/me returns 401 (handled inside fetchMe) and
  // `useAuth().user` settles to `null` after one quick request.
  return (
    <AuthProvider>
      <LoginPage />
    </AuthProvider>
  )
}

// Dev-login visibility gate: import.meta.env.PROD is a static boolean that
// Vite replaces at build time (true in prod, false in dev). Using PROD (not DEV
// or bracket-access VITE_DEV_LOGIN) guarantees Rollup dead-code-eliminates the
// entire DevLoginSection — including email literals — from production bundles.
// import.meta.env['VITE_DEV_LOGIN'] (bracket access) is NOT statically foldable
// by Vite/Rollup and keeps the component in the bundle even when the flag is unset.
const SHOW_DEV_LOGIN = !import.meta.env.PROD

// Security: DEV_USERS is defined at module scope (exported for unit tests — Fix#3).
// Rollup eliminates it from prod bundles alongside DevLoginSection because
// SHOW_DEV_LOGIN = !import.meta.env.PROD is statically false in prod builds,
// making all references inside DevLoginSection unreachable dead code.

// Dot access — hotfix (task-telemetry-env-gate): bracket access to
// `import.meta.env.VITE_*` is NOT statically foldable by Vite (same pitfall
// the `SHOW_DEV_LOGIN` comment above already flagged for VITE_DEV_LOGIN) —
// this line was silently falling back to the localhost dev URL in EVERY prod
// build, breaking the "Войти через Google" link whenever VITE_API_URL was
// actually overridden away from the relative-`/api` default.
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001/api'

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </svg>
  )
}

// DEV_USERS is exported for unit tests (Fix#3) so tests import the real constant
// instead of an inline mirror. Rollup eliminates this array from production bundles
// alongside DevLoginSection — both are only reachable when SHOW_DEV_LOGIN is true
// (!import.meta.env.PROD), which Rollup statically folds to false in prod builds,
// marking all code paths through DevLoginSection as dead code.
export const DEV_USERS = [
  { email: 'yaremenkomaksym99@gmail.com', label: 'Admin 1 — ADMIN (Maksym)' },
  { email: 'kostya@cheekycheeseit.com', label: 'Manager 1 — MANAGER (Kostya)' },
  { email: 'oleksiy.kovalenko@cheekycheese.dev', label: 'Senior 1 — SENIOR (Oleksiy)' },
  { email: 'dmytro.marchenko@cheekycheese.dev', label: 'Senior 2 — SENIOR (Dmytro)' },
  { email: 'sofia.bondarenko@cheekycheese.dev', label: 'Junior 1 — JUNIOR (Sofia)' },
  { email: 'ivan.petrenko@cheekycheese.dev', label: 'Junior 2 — JUNIOR (Ivan)' },
  { email: 'anna.lysenko@cheekycheese.dev', label: 'HR 1 — HR (Anna)' },
  { email: 'kateryna.shevchenko@cheekycheese.dev', label: 'HR 2 — HR (Kateryna)' },
  { email: 'viktor.drop@cheekycheese.dev', label: 'Drop — DROP (Viktor)' },
]

function DevLoginSection({
  devLoading,
  setDevLoading,
}: {
  devLoading: string | null
  setDevLoading: (v: string | null) => void
}) {
  // DEV_USERS is defined at module scope (exported for unit tests — Fix#3).
  // It is only used inside this component; Rollup eliminates it from prod bundles
  // together with DevLoginSection because SHOW_DEV_LOGIN = !import.meta.env.PROD
  // is statically false in production, making this component unreachable dead code.

  return (
    <div
      className="mt-6 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4"
      data-testid="dev-login-section"
    >
      <div className="mb-3 flex items-center gap-2">
        <span className="text-amber-400" aria-hidden="true">
          🔧
        </span>
        <h3 className="text-sm font-medium text-amber-400">
          <Trans>Dev Login (лише для тестування)</Trans>
        </h3>
      </div>
      <div className="flex flex-col gap-1.5">
        {DEV_USERS.map((u) => (
          <button
            key={u.email}
            type="button"
            data-testid={`dev-login-${u.email}`}
            disabled={devLoading !== null}
            onClick={async () => {
              setDevLoading(u.email)
              try {
                await api.post('/auth/dev-login', { email: u.email })
                window.location.href = '/'
              } catch {
                setDevLoading(null)
              }
            }}
            className="flex w-full items-center gap-2 rounded-md border border-amber-500/20 bg-background/60 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-foreground disabled:opacity-50"
          >
            <span className="flex-1">{u.label}</span>
            {devLoading === u.email && (
              <span
                className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent"
                aria-hidden="true"
              />
            )}
          </button>
        ))}
      </div>
    </div>
  )
}

// How long the link may stay busy while this page is still here.
const LEAVE_TIMEOUT_MS = 10_000

/**
 * The only way in, so its busy state must never lock a person out. A plain click only sets the
 * flag, the browser follows the href by itself; a click that opens a tab does not set it.
 */
function GoogleLink() {
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!busy) return
    const release = () => setBusy(false)
    // The installed app opens Google in an overlay: this page stays alive under it.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') release()
    }
    const timer = window.setTimeout(release, LEAVE_TIMEOUT_MS)
    // Back restores the page from the back/forward cache together with its state.
    window.addEventListener('pageshow', release)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pageshow', release)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [busy])

  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (busy) event.preventDefault()
    else setBusy(true)
  }

  return (
    <Button
      asChild
      variant="outline"
      className="mt-6 h-13 w-full gap-3 rounded-[14px] border-border bg-card text-base font-semibold hover:bg-accent aria-disabled:text-muted-foreground aria-disabled:hover:bg-card [&_svg]:size-5"
    >
      <a
        href={`${API_URL}/auth/google`}
        data-testid="login-google-button"
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        onClick={onClick}
      >
        {busy ? (
          <span
            className="size-5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
            aria-hidden="true"
          />
        ) : (
          <GoogleIcon />
        )}
        <Trans>Увійти через Google</Trans>
      </a>
    </Button>
  )
}

function Note({
  icon: Icon,
  className,
  iconClassName,
  children,
  ...rest
}: {
  icon: LucideIcon
  className: string
  iconClassName?: string
  children: ReactNode
  role: 'alert' | 'status'
  'data-testid': string
  'data-error-code'?: string
}) {
  return (
    <div
      className={cn(
        // Stryker disable next-line StringLiteral: presentational classes, no browser check
        'mt-6 flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm leading-5',
        className,
      )}
      {...rest}
    >
      <Icon
        // Stryker disable next-line StringLiteral: presentational classes, no browser check
        className={cn('mt-px size-[18px] shrink-0', iconClassName)}
        aria-hidden="true"
      />
      <span className="min-w-0">{children}</span>
    </div>
  )
}

function LoginPage() {
  const { user, isLoading } = useAuth()
  const navigate = useNavigate()
  const { error, invited } = Route.useSearch()
  const [devLoading, setDevLoading] = useState<string | null>(null)
  const { i18n } = useLingui()

  // Redirect if already authenticated. `replace: true` prevents the browser
  // back-button from returning to /login after a successful redirect into
  // the app — otherwise the user can land back on the login page after the
  // first navigation. AuthProvider is mounted WITHOUT `skip` here, so this
  // effect actually fires (see LoginRoot comment above).
  useEffect(() => {
    if (!isLoading && user) {
      void navigate({ to: '/', replace: true })
    }
  }, [user, isLoading, navigate])

  // No Google One Tap here: its auto-prompt floods the console with FedCM errors when the browser
  // has no signed-in Google account, and the server-side link below does not depend on it.
  return (
    <PublicColumn className="animate-in fade-in-0 slide-in-from-bottom-1.5 duration-500 ease-[ease] motion-reduce:animate-none">
      <h1 className="text-[28px] leading-[34px] font-bold tracking-[-0.02em]">
        <Trans>Вхід</Trans>
      </h1>
      <p className="mt-2 text-base leading-[22px] text-muted-foreground">
        <Trans>Увійдіть через Google. Тільки для співробітників.</Trans>
      </p>

      {error && (
        <Note
          icon={AlertCircle}
          role="alert"
          className="border-destructive/40 bg-destructive/15 text-[color-mix(in_oklch,var(--destructive)_30%,var(--foreground))]"
          data-testid="login-error-message"
          data-error-code={error}
        >
          {i18n._(ERROR_MESSAGES[error])}
        </Note>
      )}

      {/* The accepted invitation does not open a session: the person still signs in below. */}
      {invited && !error && (
        <Note
          icon={CheckCircle2}
          role="status"
          className="border-primary/30 bg-yellow-subtle"
          iconClassName="text-primary"
          data-testid="login-invite-accepted-message"
        >
          <Trans>Особистий email підтверджено. Увійдіть через Google і виберіть цю адресу.</Trans>
        </Note>
      )}

      <GoogleLink />

      {SHOW_DEV_LOGIN && (
        // DevLoginSection is rendered (and its DEV_USERS array instantiated) only
        // when SHOW_DEV_LOGIN is truthy — keeping the email literals inside this
        // branch ensures they are tree-shaken out of production builds.
        <DevLoginSection devLoading={devLoading} setDevLoading={setDevLoading} />
      )}

      <p className="mt-4 text-[13px] leading-[18px] text-muted-foreground">
        <Trans>Немає доступу? Зверніться до адміністратора.</Trans>
      </p>
    </PublicColumn>
  )
}
