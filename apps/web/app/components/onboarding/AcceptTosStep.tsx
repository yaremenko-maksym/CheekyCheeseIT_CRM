import { useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CloudAlert, FileQuestion } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { API_ERROR_MESSAGES, type SessionUser, type TosVersionDto } from '@crm/shared'
import { MarkdownText } from '@/components/markdown-text'
import { RetryAdvice } from '@/components/retry-advice'
import { LoadingSkeleton } from '@/components/ui/loading-skeleton'
import { useRoutePending } from '@/hooks/use-route-pending'
import { ONBOARDING_STATUS_TIMEOUT_MS } from '@/context/onboarding'
import { api } from '@/lib/axios'
import { Consent, RetryButton, Step, StepAlert, StepButton, StepNotice } from './step-parts'
import { useStepWrite } from './use-step-write'

const TOS_CURRENT = ['tos-current']

const fetchTerms = async () => {
  // A hung read has to end: only its failure offers another try.
  const res = await api.get<TosVersionDto | null>('/tos/current', {
    timeout: ONBOARDING_STATUS_TIMEOUT_MS,
  })
  return res.data || null
}

/** The wizard moves on by the status, see `confirmOnboardingStep`. */
export function AcceptTosStep({ user }: { user: SessionUser }) {
  const { t, i18n } = useLingui()
  const client = useQueryClient()
  // The version the box was ticked for: consent to one text is no consent to the next.
  const [tickedId, setTickedId] = useState<string | null>(null)

  const query = useQuery<TosVersionDto | null>({
    queryKey: TOS_CURRENT,
    queryFn: fetchTerms,
    // Offline a read fails at once: a parked one looks like endless loading.
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    refetchOnReconnect: true,
  })
  // The first load only: another try keeps the failure, with its button, on the screen.
  const { pending: loading, showSkeleton } = useRoutePending(
    query.isLoading && query.errorUpdateCount === 0,
  )
  const tos = query.data

  const write = useStepWrite({
    userId: user.id,
    step: 'requiresTos',
    send: async (agreed: { userId: string; tosVersionId: string }) => {
      await api.post('/tos/accept', agreed)
    },
    onDone: () => {
      toast.success(t`Умови використання прийнято`)
      // Not read now: this text would count as fresh again. The step reads when it is opened anew.
      void client.invalidateQueries({ queryKey: TOS_CURRENT, refetchType: 'none' })
    },
    onAskedAgain: () => void client.invalidateQueries({ queryKey: TOS_CURRENT }),
  })

  const accept = async (tosVersionId: string) => {
    const code = await write.press({ userId: user.id, tosVersionId })
    if (code !== 'TOS_VERSION_CHANGED') return
    setTickedId(null)
    // The button leaves the page with the text: the card takes the focus, as for a new step.
    document.querySelector('main')?.focus()
    // Reset, not invalidate: the refused text leaves the page before the newer one is there.
    void client.resetQueries({ queryKey: TOS_CURRENT })
  }

  const changed = !write.unknown && tos != null && tickedId !== null && tickedId !== tos.id
  const notice = useRef<HTMLDivElement>(null)
  // With the notice itself, not after it: a reader must not hear the title in between.
  useLayoutEffect(() => {
    if (changed) notice.current!.focus()
  }, [changed])

  const title = <Trans>Умови використання</Trans>
  if (loading) {
    return (
      <Step title={title}>
        {showSkeleton ? (
          <LoadingSkeleton data-testid="tos-step-loading" className="h-72 rounded-xl" />
        ) : (
          <div className="min-h-40" aria-busy="true" />
        )}
      </Step>
    )
  }
  if (tos === undefined) {
    return (
      // A step of its own: the terms after it take the focus of its button to their title.
      <Step key="failed" title={title}>
        <StepNotice
          testId="tos-step-failed"
          role="alert"
          icon={CloudAlert}
          iconClass="text-destructive"
          title={<Trans>Не вдалося завантажити Умови використання</Trans>}
          text={<RetryAdvice />}
        >
          <RetryButton
            testId="accept-tos-retry"
            busy={query.isFetching}
            onClick={() => void query.refetch()}
          />
        </StepNotice>
      </Step>
    )
  }
  if (tos === null) {
    return (
      <Step title={title}>
        <StepNotice
          testId="tos-step-missing"
          icon={FileQuestion}
          iconClass="text-amber-400"
          title={<Trans>Умови використання не знайдено</Trans>}
          text={<Trans>Зверніться до адміністратора.</Trans>}
        />
      </Step>
    )
  }

  const accepted = tickedId === tos.id
  return (
    <Step
      testId="accept-tos-form"
      title={title}
      lead={<Trans>Прочитайте умови, перш ніж приймати їх.</Trans>}
      action={
        write.unknown ? (
          <StepButton
            testId="check-step-button"
            busy={write.pending}
            onClick={() => void write.check()}
          >
            <Trans>Перевірити</Trans>
          </StepButton>
        ) : (
          <StepButton
            testId="accept-tos-button"
            busy={write.pending}
            blockedBy={
              user.impersonating
                ? 'accept-tos-explain-impersonating'
                : accepted
                  ? undefined
                  : 'accept-tos-consent'
            }
            onClick={() => void accept(tos.id)}
          >
            <Trans>Прийняти Умови використання</Trans>
          </StepButton>
        )
      }
    >
      {write.unknown ? (
        <StepAlert
          tone="warning"
          testId="step-unknown"
          title={<Trans>Невідомо, чи умови прийнято</Trans>}
        >
          <Trans>Сервер цього не підтвердив. Перевірте, перш ніж приймати ще раз.</Trans>
        </StepAlert>
      ) : changed ? (
        <StepAlert tone="warning" testId="tos-changed-alert" alertRef={notice}>
          <Trans>Опубліковано нову версію умов. Прочитайте її та поставте позначку ще раз.</Trans>
        </StepAlert>
      ) : write.failed ? (
        <StepAlert
          tone="error"
          testId="accept-tos-error"
          title={<Trans>Не вдалося прийняти Умови використання</Trans>}
        >
          {write.reason ?? (
            <Trans>Спробуйте ще раз. Якщо не вийде, зверніться до адміністратора.</Trans>
          )}
        </StepAlert>
      ) : null}

      <div
        // Another version starts from its top.
        key={tos.id}
        role="region"
        aria-label={t`Текст умов`}
        tabIndex={0}
        className="flex max-h-[max(16rem,calc(100dvh-22rem))] flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span className="self-start rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs text-primary tabular-nums">
          <Trans>Версія {tos.version}</Trans>
        </span>
        <MarkdownText body={tos.bodyMarkdown} testId="tos-step-text" />
      </div>

      <Consent
        id="accept-tos-consent"
        testId="accept-tos-checkbox"
        checked={accepted}
        onChange={(checked) => setTickedId(checked ? tos.id : null)}
      >
        <Trans>Приймаю Умови використання</Trans>
      </Consent>

      {user.impersonating ? (
        <StepAlert
          tone="warning"
          id="accept-tos-explain-impersonating"
          testId="accept-tos-impersonating-banner"
        >
          {i18n._(API_ERROR_MESSAGES.TOS_ACCEPT_IMPERSONATION)}
        </StepAlert>
      ) : null}
    </Step>
  )
}
