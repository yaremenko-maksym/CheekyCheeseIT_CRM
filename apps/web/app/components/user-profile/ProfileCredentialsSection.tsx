import { useState } from 'react'
import { Check, Copy, Eye, EyeOff, ExternalLink, Loader2, Pencil } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ProjectCredential } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useRevealUserCredential, useUserCredentials } from '@/hooks/use-credentials'
import { getAxiosStatus } from '@/lib/axios-utils'
import { stripProtocol } from '@/lib/strip-protocol'
import { useAuth } from '@/context/auth'
import { CredentialEditPanel } from './CredentialEditPanel'
import { SectionFailed, StaleNotice } from './ProfileStates'
import { RecordSection } from './RecordSection'

/**
 * task-junior-ut-round2 §6 — project credentials of a JUNIOR, shown in that
 * junior's profile (OverviewTab) to ADMIN / HR only. Backend RBAC decides
 * access; a 403 makes the hook return null and the section hides itself.
 *
 * SECURITY: the list never carries plaintext — reveal is a separate manual call
 * (throttled + no-store on the server). Plaintext lives ONLY in local state,
 * never in the query cache.
 */
interface ProfileCredentialsSectionProps {
  /** UUID of the JUNIOR whose project credentials are shown. */
  userId: string
  /** The junior is archived: the passwords are only read. */
  readOnly?: boolean
}

export function ProfileCredentialsSection({
  userId,
  readOnly = false,
}: ProfileCredentialsSectionProps) {
  const query = useUserCredentials(userId)
  const { data: credentials, isLoading } = query

  // A refusal (403) is `null`: then nothing says that there are passwords here.
  if (credentials === null) return null

  return (
    <RecordSection title={<Trans>Паролі проєкту</Trans>} testId="profile-credentials-section">
      {credentials && query.isError && <StaleNotice query={query} />}
      <div className="rounded-xl border border-border bg-card px-4 sm:rounded-none sm:border-x-0 sm:border-b-0 sm:bg-transparent sm:px-0">
        {isLoading ? (
          <div className="space-y-2 py-3">
            <Skeleton className="h-12 w-full rounded-md" />
            <Skeleton className="h-12 w-full rounded-md" />
          </div>
        ) : !credentials ? (
          <SectionFailed query={query} />
        ) : credentials.length === 0 ? (
          <p className="py-3 text-[15px] leading-5 text-muted-foreground">
            <Trans>Немає збережених паролів</Trans>
          </p>
        ) : (
          <ul className="divide-y divide-border" data-testid="profile-credentials-list">
            {credentials.map((cred) => (
              <li key={cred.id}>
                <ProfileCredentialRow credential={cred} userId={userId} readOnly={readOnly} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </RecordSection>
  )
}

function ProfileCredentialRow({
  credential,
  userId,
  readOnly,
}: {
  credential: ProjectCredential
  userId: string
  readOnly: boolean
}) {
  const { t } = useLingui()
  const reveal = useRevealUserCredential(userId)
  const [plaintext, setPlaintext] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [editing, setEditing] = useState(false)
  // A MANAGER reads them, as on main.
  const { user: me } = useAuth()
  const canEdit = !readOnly && (me?.role === 'ADMIN' || me?.role === 'HR')
  const revealed = plaintext !== null

  const handleToggleReveal = async () => {
    if (revealed) {
      setPlaintext(null)
      return
    }
    setError(null)
    try {
      const password = await reveal.mutateAsync(credential.id)
      setPlaintext(password)
    } catch (err: unknown) {
      const status = getAxiosStatus(err)
      if (status === 403) setError(t`Немає доступу до цього пароля`)
      else if (status === 429)
        setError(t`Забагато запитів поспіль. Зачекайте трохи і спробуйте ще раз`)
      else setError(t`Не вдалося отримати пароль. Спробуйте ще раз трохи пізніше.`)
    }
  }

  const handleCopy = async () => {
    if (plaintext === null) return
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(plaintext)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setError(t`Не вдалося скопіювати. Скопіюйте вручну`)
    }
  }

  return (
    <div className="py-3">
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <p className="text-base leading-[22px] [overflow-wrap:anywhere] sm:text-[15px] sm:leading-5">
            {credential.label}
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[13px] leading-5 text-muted-foreground">
            {credential.login && (
              <span className="[overflow-wrap:anywhere]">{credential.login}</span>
            )}
            {credential.url && (
              <a
                href={credential.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-sm underline-offset-4 transition-colors [overflow-wrap:anywhere] hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <span>{stripProtocol(credential.url)}</span>
                <ExternalLink className="h-3 w-3 shrink-0" />
              </a>
            )}
          </div>
          {revealed ? (
            <div className="mt-0.5">
              <p
                className="text-sm font-mono break-all"
                data-testid={`profile-credentials-plaintext-${credential.id}`}
              >
                {plaintext}
              </p>
              {/* 30s auto-hide — mirrors ProjectCredentialsSection. The CSS timer
                  bar (.credentials-timer-bar, globals.css) shrinks over 30s; on
                  animation end the plaintext is cleared from local state so a
                  revealed password never lingers on screen indefinitely. */}
              <div className="mt-1.5 h-0.5 w-full bg-primary/30 rounded-full overflow-hidden">
                <div
                  className="credentials-timer-bar h-full bg-primary/60"
                  data-testid={`profile-credentials-timer-bar-${credential.id}`}
                  onAnimationEnd={() => setPlaintext(null)}
                />
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground tracking-widest font-mono mt-0.5">
              ••••••••
            </p>
          )}
          {error && (
            <p role="alert" className="mt-0.5 text-xs text-destructive">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 text-muted-foreground lg:pointer-fine:size-9 hover:text-foreground aria-disabled:pointer-events-none aria-disabled:opacity-50"
            aria-label={revealed ? t`Приховати пароль` : t`Показати пароль`}
            aria-pressed={revealed}
            // Not `disabled`: a browser drops the focus of a disabled button to <body>.
            aria-disabled={reveal.isPending || undefined}
            data-testid={`profile-credentials-reveal-btn-${credential.id}`}
            onClick={reveal.isPending ? undefined : () => void handleToggleReveal()}
          >
            {reveal.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : revealed ? (
              <EyeOff className="h-4 w-4" />
            ) : (
              <Eye className="h-4 w-4" />
            )}
          </Button>
          {revealed && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-11 text-muted-foreground lg:pointer-fine:size-9 hover:text-foreground"
              aria-label={copied ? t`Скопійовано` : t`Копіювати пароль`}
              data-testid={`profile-credentials-copy-btn-${credential.id}`}
              onClick={() => void handleCopy()}
            >
              {copied ? <Check className="h-4 w-4 text-primary" /> : <Copy className="h-4 w-4" />}
            </Button>
          )}
          {canEdit && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-11 text-muted-foreground lg:pointer-fine:size-9 hover:text-foreground"
              aria-label={t`Змінити пароль проєкту «${credential.label}»`}
              onClick={() => {
                // It may not be the password for long.
                setPlaintext(null)
                setEditing(true)
              }}
            >
              <Pencil className="h-4 w-4" />
            </Button>
          )}
          {editing && (
            <CredentialEditPanel
              userId={userId}
              credential={credential}
              onClose={() => setEditing(false)}
            />
          )}
        </div>
      </div>
    </div>
  )
}
