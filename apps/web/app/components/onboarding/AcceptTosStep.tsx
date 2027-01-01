import { useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, Loader2, ScrollText } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { API_ERROR_MESSAGES, type TosVersionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { confirmOnboardingStep } from '@/context/onboarding'
import { api } from '@/lib/axios'
import { getApiErrorCode, getApiErrorMessage } from '@/lib/axios-utils'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'

/**
 * Fix-раунд 3 (task-680, SR-M-3). Тот же текст, что отдаёт сервер в 403 на
 * `POST /tos/accept` (`API_ERROR_MESSAGES.TOS_ACCEPT_IMPERSONATION`, шаблон G
 * task-i18n-stage3b) — резолвится через `i18n._()` внутри компонента.
 */
const IMPERSONATION_EXPLANATION_ID = 'accept-tos-explain-impersonating'

/** The control in use is about to leave the page: the card of the wizard takes the focus, as for a new step. */
const focusCard = (from: Element | null) => from?.closest('main')?.focus()

/** The wizard moves on by the status, see `confirmOnboardingStep`. */
export function AcceptTosStep() {
  const { t, i18n } = useLingui()
  const { user, invalidate } = useAuth()
  /**
   * The account that reads this text and ticks the box. All tabs share the cookie, so another account
   * can be signed in by the time the button is pressed: the API then refuses (PR #1730 QA-L-4).
   */
  const [openedByUserId] = useState(user?.id)
  /** The version the box was ticked for: a tick never passes on to a newer text. */
  const [acceptedId, setAcceptedId] = useState<string>()
  const queryClient = useQueryClient()
  /** Clicks faster than a render would each send the form; the answer opens it again. */
  const sent = useRef(false)
  const form = useRef<HTMLDivElement>(null)
  /** Бэклог 212 — под «войти как» принятие ToS должен сделать сам сотрудник. */
  const impersonating = Boolean(user?.impersonating)

  const {
    data: tos,
    isPending: tosPending,
    isError: tosFailed,
    refetch,
  } = useQuery<TosVersionDto>({
    queryKey: ['tos-current'],
    queryFn: async () => {
      const res = await api.get<TosVersionDto>('/tos/current')
      return res.data
    },
  })

  const acceptMutation = useMutation<void, Error, string>({
    // The version comes with the click: react-query would otherwise read it from the newest
    // render, where the tick can be gone.
    mutationFn: async (tosVersionId) => {
      await api.post('/tos/accept', { userId: openedByUserId, tosVersionId })
    },
    onSuccess: async () => {
      toast.success(t`Умови використання прийнято`)
      // New terms can be published at this moment: the status then asks again, for another text.
      void queryClient.invalidateQueries({ queryKey: ['tos-current'] })
      await confirmOnboardingStep(queryClient, openedByUserId, { requiresTos: false })
      sent.current = false
    },
    onError: (err: unknown) => {
      sent.current = false
      const code = getApiErrorCode(err)
      const accountChanged = code === 'TOS_ACCEPT_ACCOUNT_CHANGED'
      toast.error(
        getApiErrorMessage(err, t`Не вдалося прийняти Умови використання`),
        // It asks to check who is signed in: the header with that name stays in view.
        accountChanged ? { position: 'bottom-center' } : undefined,
      )
      // The page still names the old account: ask who is signed in now.
      if (accountChanged) invalidate()
      if (code === 'TOS_VERSION_CHANGED') {
        setAcceptedId(undefined)
        focusCard(form.current)
        // Reset, not invalidate: the refused text leaves the page before the newer one is there.
        void queryClient.resetQueries({ queryKey: ['tos-current'] })
      }
    },
  })

  if (tosPending) {
    return (
      <div className="flex flex-col items-center gap-4 py-12">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">
          <Trans>Завантажуємо Умови використання…</Trans>
        </p>
      </div>
    )
  }

  if (!tos && tosFailed) {
    return (
      <div className="flex flex-col items-center gap-4 py-12" role="alert">
        <AlertTriangle className="h-10 w-10 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">
          <Trans>Не вдалося завантажити Умови використання</Trans>
        </p>
        <Button
          variant="outline"
          size="sm"
          data-testid="accept-tos-retry"
          onClick={(e) => {
            focusCard(e.currentTarget)
            void refetch()
          }}
        >
          <Trans>Спробувати ще раз</Trans>
        </Button>
      </div>
    )
  }

  if (!tos) {
    return (
      <div className="flex flex-col items-center gap-4 py-12">
        <ScrollText className="h-10 w-10 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">
          <Trans>Умови використання не знайдено — зверніться до адміністратора</Trans>
        </p>
      </div>
    )
  }

  const accepted = acceptedId === tos.id

  return (
    <div ref={form} className="flex flex-col gap-6" data-testid="accept-tos-form">
      {/* Version badge */}
      <p className="text-xs text-muted-foreground">
        <Trans>Умови використання — версія {tos.version}</Trans>
      </p>

      {/* Markdown preview */}
      <div className="rounded-lg border border-border bg-muted/30">
        {/* A newer text opens at its start */}
        <ScrollArea key={tos.id} className="h-72 px-5 py-4">
          <article className="prose prose-sm dark:prose-invert max-w-none text-sm leading-relaxed">
            <ReactMarkdown>{tos.bodyMarkdown}</ReactMarkdown>
          </article>
        </ScrollArea>
      </div>

      {/* Checkbox */}
      <label
        className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3 transition-colors hover:bg-muted/40"
        data-testid="accept-tos-checkbox-label"
      >
        <input
          type="checkbox"
          data-testid="accept-tos-checkbox"
          className="mt-0.5 h-4 w-4 accent-primary"
          checked={accepted}
          onChange={(e) => setAcceptedId(e.target.checked ? tos.id : undefined)}
        />
        <span className="text-sm leading-snug">
          <Trans>Приймаю Умови використання</Trans>
        </span>
      </label>

      {/* Бэклог 212 — под «войти как» принятие недоступно; тот же текст,
          что отдаёт сервер в 403 на POST /tos/accept (шаблон G). */}
      {impersonating && (
        <div
          id={IMPERSONATION_EXPLANATION_ID}
          role="alert"
          aria-live="assertive"
          data-testid="accept-tos-impersonating-banner"
          className="rounded-md border border-amber-300/30 bg-amber-300/5 p-4 text-sm text-amber-300"
        >
          <AlertTriangle className="inline h-4 w-4 mr-2" />
          {i18n._(API_ERROR_MESSAGES.TOS_ACCEPT_IMPERSONATION)}
        </div>
      )}

      {/* Submit */}
      <Button
        data-testid="accept-tos-button"
        // Not while it sends: a disabled button loses the focus, `sent` stops the second click.
        disabled={!accepted || impersonating}
        aria-disabled={!accepted || impersonating || acceptMutation.isPending}
        aria-describedby={impersonating ? IMPERSONATION_EXPLANATION_ID : undefined}
        onClick={() => {
          if (sent.current) return
          sent.current = true
          acceptMutation.mutate(tos.id)
        }}
        className="w-full aria-disabled:pointer-events-none aria-disabled:opacity-50"
      >
        {acceptMutation.isPending ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            <Trans>Приймаємо…</Trans>
          </>
        ) : (
          <Trans>Прийняти Умови використання</Trans>
        )}
      </Button>
    </div>
  )
}
