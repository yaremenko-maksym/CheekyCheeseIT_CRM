import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute } from '@tanstack/react-router'
import { isAxiosError } from 'axios'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Search, SearchX } from 'lucide-react'
import { Fragment, useState } from 'react'
import { toast } from 'sonner'
import { Trans, useLingui } from '@lingui/react/macro'
import type { UserProfileDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { hasNoAnswer } from '@/lib/axios-utils'
import { purgePersistedBeforeReload } from '@/lib/persister'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { LoadingSkeleton } from '@/components/ui/loading-skeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import { UserAvatar } from '@/components/users/UserAvatar'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { LoadFailed, StaleNotice } from './components/publish/LoadFailed'

export const Route = createFileRoute('/_authenticated/admin/login-as')({
  component: LoginAsPage,
})

async function fetchNonAdminUsers(): Promise<UserProfileDto[]> {
  const res = await api.get<UserProfileDto[]>('/users')
  // Filter out ADMINs and archived users client-side
  // (backend already returns all active users for ADMIN role)
  return res.data.filter((u) => u.role !== 'ADMIN' && !u.archivedAt)
}

function LoginAsPage() {
  const { user: me } = useAuth()

  // RBAC guard — should never render for non-ADMIN (parent route redirects),
  // but defensive null check keeps types clean.
  if (!me || me.role !== 'ADMIN') return null

  return <LoginAsPageContent meId={me.id} />
}

/** One set of tracks for the rows and their skeleton: on a phone the role stands under the email. */
const ROW =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'grid grid-cols-[36px_minmax(0,1fr)_88px] items-center gap-x-3 px-4 py-3 sm:min-h-[60px] sm:grid-cols-[36px_minmax(0,1fr)_96px_104px] sm:px-3 sm:py-2'

/** An email may break after a dot, an underscore or the @; on a phone it stays on one line. */
function Email({ value }: { value: string }) {
  return (
    <span className="block text-[13px] leading-[18px] text-muted-foreground [overflow-wrap:anywhere] max-sm:truncate">
      {value.split(/([._@])/).map((part, i) => (
        <Fragment key={i}>
          {part}
          {/* The marks stand on the odd places. */}
          {i % 2 ? <wbr /> : null}
        </Fragment>
      ))}
    </span>
  )
}

function SkeletonRow() {
  return (
    <div aria-hidden className={ROW}>
      <Skeleton className="h-9 w-9 rounded-full max-sm:row-span-2" />
      <div className="flex h-[38px] flex-col justify-around">
        <Skeleton className="h-3.5 w-32" />
        <Skeleton className="h-2.5 w-40 max-w-full" />
      </div>
      <Skeleton className="h-[22px] w-16 rounded-full max-sm:col-start-2 max-sm:mt-1" />
      <Skeleton className="h-11 rounded-lg max-sm:col-start-3 max-sm:row-span-2 max-sm:row-start-1 lg:pointer-fine:h-8" />
    </div>
  )
}

function LoginAsPageContent({ meId }: { meId: string }) {
  const queryClient = useQueryClient()
  const [searchQuery, setSearchQuery] = useState('')
  // The last one stays while the question closes: its name is in the title.
  const [chosen, setChosen] = useState<UserProfileDto | null>(null)
  const [asked, setAsked] = useState(false)
  const { t, i18n } = useLingui()

  const {
    data: users,
    isLoading,
    isFetching,
    isError,
    errorUpdateCount,
    refetch,
  } = useQuery({
    queryKey: ['login-as-users'],
    queryFn: fetchNonAdminUsers,
    placeholderData: keepPreviousData,
    // Offline a read fails at once: a parked one shows a placeholder for ever.
    networkMode: 'always',
    refetchOnReconnect: true,
  })

  const impersonating = useMutation({
    // Offline it fails at once: a parked request would change the account after the reconnect.
    // Stryker disable next-line StringLiteral: equivalent, a write has no retry, and its first try only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async (userId: string) => {
      if (!navigator.onLine)
        throw new Error(
          t`Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться`,
        )
      await api.post('/auth/impersonate', { userId })
    },
    onSuccess: async () => {
      // Hard reload to root — flushes all cached queries so the new session
      // starts fresh as the impersonated user. The admin's persisted copy goes
      // too, so the reload cannot restore it (PR #1330 SR-M-1); the purge stops every later
      // persist write before it deletes, so nothing puts it back (PR #1334 SO-4).
      queryClient.clear()
      await purgePersistedBeforeReload()
      window.location.href = '/'
    },
    onError: (err: unknown) => {
      // Offline is no lost answer: nothing was sent, and its own words say so.
      if (isAxiosError(err) && hasNoAnswer(err))
        toast.warning(
          t`Невідомо, чи вхід виконано. Оновіть сторінку, щоб побачити, під ким ви працюєте`,
        )
      else {
        const errMessage = err instanceof Error ? err.message : String(err)
        toast.error(t`Не вдалося увійти: ${errMessage}`)
      }
      setAsked(false)
    },
  })
  const impersonateMutation = useOneAtATime(impersonating)

  const { pending, showSkeleton } = useRoutePending(isLoading && errorUpdateCount === 0)
  const failed = !users && !pending
  const filtered = (users ?? []).filter((u) => {
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase()
    return (
      u.displayName.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      (u.telegram ?? '').toLowerCase().includes(q)
    )
  })

  return (
    <>
      <div className="max-w-[760px]" data-testid="login-as-page">
        <h2 className="mb-3 text-xl leading-7 font-semibold max-sm:sr-only">
          <Trans>Увійти як</Trans>
        </h2>
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            enterKeyHint="search"
            aria-label={t`Пошук користувача`}
            placeholder={t`Ім’я, email або telegram`}
            className="h-12 rounded-xl pl-10 text-base lg:pointer-fine:h-10"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            data-testid="login-as-search"
          />
        </div>
        <div className="my-3 flex h-5 items-center text-[13px] text-muted-foreground">
          {showSkeleton ? <Skeleton className="h-3 w-14" /> : null}
          {pending || !users ? null : (
            <p role="status" className="tabular-nums">
              <Trans>
                {filtered.length} із {users.length}
              </Trans>
            </p>
          )}
        </div>

        {isError && users ? (
          <div className="mb-3">
            <StaleNotice onRetry={() => void refetch()} />
          </div>
        ) : null}
        <div data-testid="login-as-list" aria-busy={pending || undefined}>
          {pending ? (
            showSkeleton ? (
              <LoadingSkeleton className="animate-none divide-y divide-border rounded-xl border border-border bg-card">
                {Array.from({ length: 5 }, (_, i) => (
                  <SkeletonRow key={i} />
                ))}
              </LoadingSkeleton>
            ) : null
          ) : failed ? (
            <LoadFailed
              title={<Trans>Не вдалося завантажити дані</Trans>}
              busy={isFetching}
              onRetry={() => void refetch()}
            />
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-4 pt-12 pb-6">
              <span className="flex h-[52px] w-[52px] items-center justify-center rounded-xl border border-border bg-muted/40">
                <SearchX aria-hidden className="h-5 w-5 text-muted-foreground" />
              </span>
              <p className="text-base font-semibold">
                <Trans>Користувачів не знайдено</Trans>
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border bg-card">
              {filtered.map((u) => (
                <li key={u.id} className={ROW} data-testid={`login-as-row-${u.id}`}>
                  <UserAvatar
                    avatarDocumentId={u.avatarDocumentId}
                    avatarUrl={u.avatarUrl}
                    displayName={u.displayName}
                    className="h-9 w-9 max-sm:row-span-2"
                  />
                  <div className="min-w-0">
                    <p className="text-[15px] leading-5 font-medium [overflow-wrap:anywhere]">
                      {u.displayName}
                    </p>
                    <Email value={u.email} />
                  </div>
                  <Badge
                    variant="outline"
                    className="h-[22px] justify-self-start rounded-full px-2 text-xs font-medium max-sm:col-start-2 max-sm:mt-1"
                  >
                    {ROLE_LABEL_MESSAGES[u.role] ? i18n._(ROLE_LABEL_MESSAGES[u.role]) : u.role}
                  </Badge>
                  <Button
                    variant="secondary"
                    className="h-11 px-0 text-[13px] font-semibold transition-colors max-sm:col-start-3 max-sm:row-span-2 max-sm:row-start-1 lg:pointer-fine:h-8"
                    aria-label={t`Увійти як ${u.displayName}`}
                    data-testid={`login-as-btn-${u.id}`}
                    disabled={u.id === meId}
                    onClick={() => {
                      setChosen(u)
                      setAsked(true)
                    }}
                  >
                    <span className="hidden sm:inline">
                      <Trans>Увійти як</Trans>
                    </span>
                    <span className="sm:hidden">
                      <Trans>Увійти</Trans>
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <Dialog
        open={asked}
        onOpenChange={(open) => {
          if (!open && !impersonateMutation.isPending) setAsked(false)
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="rounded-xl bg-card max-sm:top-auto max-sm:bottom-[var(--modal-bottom)] max-sm:translate-y-0 max-sm:rounded-b-none max-sm:p-4 sm:max-w-[440px]"
          data-testid="login-as-confirm-dialog"
          onInteractOutside={(e) => {
            if (impersonateMutation.isPending) e.preventDefault()
          }}
        >
          <DialogHeader className="text-left">
            <DialogTitle className="[overflow-wrap:anywhere]">
              <Trans>Увійти як «{chosen?.displayName}»?</Trans>
            </DialogTitle>
            <DialogDescription>
              {/* COPY-M-core-12: names the banner's own button (ImpersonationBanner.tsx). */}
              <Trans>
                Ви працюватимете від імені цього користувача. Банер нагадає про активний сеанс.
                Натисніть «Повернутися до свого профілю», щоб вийти.
              </Trans>
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="gap-2 sm:grid sm:grid-cols-2 sm:space-x-0">
            <Button
              variant="secondary"
              className="h-11 lg:pointer-fine:h-9"
              disabled={impersonateMutation.isPending}
              data-testid="login-as-confirm-cancel"
              onClick={() => setAsked(false)}
            >
              <Trans>Скасувати</Trans>
            </Button>
            <Button
              className="relative h-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-45 lg:pointer-fine:h-9"
              // Not `disabled`: the focus stays on it while the request runs.
              aria-disabled={impersonateMutation.isPending || undefined}
              aria-busy={impersonateMutation.isPending || undefined}
              data-testid="login-as-confirm-ok"
              onClick={() => {
                if (chosen && !impersonateMutation.isPending) impersonateMutation.mutate(chosen.id)
              }}
            >
              {impersonateMutation.isPending ? (
                <Loader2
                  aria-hidden
                  className="absolute left-4 h-4 w-4 animate-spin motion-reduce:animate-none"
                />
              ) : null}
              <Trans>Увійти</Trans>
            </Button>
          </DialogFooter>
          <span role="status" className="sr-only">
            {impersonateMutation.isPending ? <Trans>Входимо</Trans> : null}
          </span>
        </DialogContent>
      </Dialog>
    </>
  )
}
