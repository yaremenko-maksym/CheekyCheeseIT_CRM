import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, FileText, Loader2 } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { API_ERROR_MESSAGES, CONTRACT_TEXT_HASH_HEADER, type SignedContractDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { confirmOnboardingStep } from '@/context/onboarding'
import { api } from '@/lib/axios'
import { getApiErrorCode, getApiErrorMessage } from '@/lib/axios-utils'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** Derives 1–2 uppercase initials from a display/legal name. */
function getInitials(name: string | null | undefined): string {
  if (!name?.trim()) return '?'
  const parts = name.trim().split(/\s+/)
  if (parts.length === 1) return (parts[0]?.[0] ?? '?').toUpperCase()
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase()
}

/**
 * Бэклог 212. Тот же текст, что отдаёт сервер в 403 на `POST
 * /contracts/sign` (`API_ERROR_MESSAGES.CONTRACT_SIGN_IMPERSONATION`,
 * шаблон G task-i18n-stage3b) — резолвится через `i18n._()` внутри
 * компонента, каталожный текст уже без завершающей точки.
 */
const IMPERSONATION_EXPLANATION_ID = 'sign-contract-explain-impersonating'

/** The wizard moves on by the status, see `confirmOnboardingStep`. */
export function SignContractStep() {
  const { t, i18n } = useLingui()
  const { user, invalidate } = useAuth()
  const [confirmed, setConfirmed] = useState(false)
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [isLoadingPdf, setIsLoadingPdf] = useState(true)
  const [pdfError, setPdfError] = useState(false)
  /** Names the text on screen: the server refuses to sign any other one. */
  const [textHash, setTextHash] = useState<string>()
  // A new object each time: its identity alone restarts the PDF effect.
  const [pdfRequest, setPdfRequest] = useState({})
  const queryClient = useQueryClient()
  /** Clicks faster than a render would each send the form; the answer opens it again. */
  const sent = useRef(false)

  const legalNameMissing = !user?.legalFullName?.trim()
  const displayName = user?.legalFullName || user?.displayName || ''
  /** Бэклог 212 — под «войти как» подпись должен поставить сам сотрудник. */
  const impersonating = Boolean(user?.impersonating)

  // Fetch the preview PDF once user is available. The endpoint is bypass-listed
  // in OnboardingGuard so it works mid-onboarding (spec §2.1).
  useEffect(() => {
    if (!user) return

    let objectUrl: string | null = null
    let cancelled = false

    setIsLoadingPdf(true)
    setPdfError(false)
    setBlobUrl(null)
    // The new PDF may hold another text: consent given to the old one does not count.
    setConfirmed(false)

    void api
      // The API refuses when another account is signed in by now: never its contract beside this name.
      .get('/onboarding/contract/pdf', { params: { userId: user.id }, responseType: 'blob' })
      .then((res) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(res.data as Blob)
        setBlobUrl(objectUrl)
        setTextHash(res.headers[CONTRACT_TEXT_HASH_HEADER] as string | undefined)
      })
      .catch(() => {
        if (cancelled) return
        setIsLoadingPdf(false)
        setPdfError(true)
        invalidate()
      })

    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [user, pdfRequest, invalidate])

  const signMutation = useMutation<SignedContractDto, Error, string>({
    mutationFn: async (userId) => {
      const res = await api.post<SignedContractDto>('/contracts/sign', { textHash, userId })
      return res.data
    },
    onSuccess: async (data, userId) => {
      toast.success(t`Контракт підписано, номер ${data.contractNumber}`)
      await confirmOnboardingStep(queryClient, userId, { requiresContract: false })
      // The status can ask for a contract again at this moment.
      setConfirmed(false)
      sent.current = false
    },
    onError: (err: unknown) => {
      sent.current = false
      // task-i18n-stage4-task3: the server's refusal now carries a stable
      // `code` (see `apps/api/src/contracts/signed-contracts.service.ts`)
      // instead of English prose to substring-match — the old
      // `message.includes('LEGAL_NAME_REQUIRED')` broke the moment that
      // prose became translatable (same class of fix as `ContractTab.tsx`'s
      // `CONTRACT_TEMPLATE_MISSING` — see its comment for why `.includes()`
      // on `err.message` cannot survive a client-side catalog translation).
      const code = getApiErrorCode(err)
      if (code === 'LEGAL_NAME_REQUIRED') {
        toast.error(getApiErrorMessage(err))
        return
      }
      if (code === 'CONTRACT_TEXT_CHANGED') {
        // The notice above the contract explains it and stays until the next attempt.
        setPdfRequest({})
        // The name in the signature block can be what changed.
        invalidate()
        return
      }
      if (code === 'CONTRACT_SIGN_ACCOUNT_CHANGED') {
        // It asks to check who is signed in: the header with that name stays in view.
        toast.error(getApiErrorMessage(err), { position: 'bottom-center' })
        // The page still names the old account: ask who is signed in now.
        invalidate()
        return
      }
      if (code === 'ADMIN_DOES_NOT_SIGN_CONTRACTS') {
        toast.info(getApiErrorMessage(err))
        return
      }
      toast.error(t`Не вдалося підписати контракт`)
    },
  })

  const textChanged = getApiErrorCode(signMutation.error) === 'CONTRACT_TEXT_CHANGED'
  const textChangedRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    textChangedRef.current?.focus()
  }, [textChanged])

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!user || sent.current) return
    sent.current = true
    signMutation.mutate(user.id)
  }

  const isSignDisabled =
    !confirmed ||
    !blobUrl ||
    pdfError ||
    legalNameMissing ||
    impersonating ||
    signMutation.isPending

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5" data-testid="sign-contract-form">
      {textChanged && (
        <div
          ref={textChangedRef}
          tabIndex={-1}
          role="alert"
          className="scroll-mt-20 rounded-md border border-amber-300/30 bg-amber-300/5 p-4 text-sm text-amber-300"
          data-testid="contract-text-changed-alert"
        >
          <AlertTriangle className="mr-2 inline h-4 w-4" aria-hidden />
          {getApiErrorMessage(signMutation.error)}
        </div>
      )}

      {/* Heading */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-muted-foreground" />
          <span className="text-sm font-medium">
            <Trans>Ваш контракт</Trans>
          </span>
        </div>
        <Badge variant="outline" className="text-[10px] text-muted-foreground">
          <Trans>Попередній перегляд</Trans>
        </Badge>
      </div>

      {/* PDF viewer region */}
      <div role="region" aria-label={t`Контракт для підписання`}>
        <div
          className="relative w-full rounded-md border border-border bg-muted/20"
          style={{ height: '480px' }}
        >
          {/* Loading overlay */}
          {isLoadingPdf && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-md bg-muted/30">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                <Trans>Завантаження контракту…</Trans>
              </p>
            </div>
          )}

          {/* PDF iframe (PD-1=B: nested <object> для iOS progressive enhancement) */}
          {blobUrl && !pdfError && (
            <iframe
              src={blobUrl}
              title={t`Попередній перегляд персонального контракту`}
              aria-label={t`Попередній перегляд персонального контракту`}
              aria-describedby="pdf-sr-note"
              tabIndex={0}
              className={cn('w-full h-full rounded-md border-0', isLoadingPdf && 'invisible')}
              onLoad={() => setIsLoadingPdf(false)}
              onError={() => {
                setIsLoadingPdf(false)
                setPdfError(true)
              }}
            >
              {/* Progressive enhancement fallback for iOS Safari */}
              <object data={blobUrl} type="application/pdf" className="w-full h-full">
                <p className="p-4 text-sm text-muted-foreground">
                  <Trans>
                    Вбудований перегляд PDF недоступний.{' '}
                    <a
                      href={blobUrl}
                      download={t`Контракт — попередній перегляд.pdf`}
                      className="underline hover:text-foreground"
                    >
                      Завантажити контракт
                    </a>
                  </Trans>
                </p>
              </object>
            </iframe>
          )}

          {/* Empty / not yet fetched placeholder */}
          {!blobUrl && !isLoadingPdf && !pdfError && (
            <div className="flex h-full items-center justify-center">
              <FileText className="h-10 w-10 text-muted-foreground" />
            </div>
          )}
        </div>

        {/* SR-only fallback note for screen-readers */}
        <p id="pdf-sr-note" className="sr-only">
          <Trans>
            PDF-документ. За потреби скористайтеся кнопкою «Завантажити для перегляду» нижче, щоб
            переглянути контракт у зовнішній програмі
          </Trans>
        </p>

        {/* Download link for a11y + edge-cases */}
        {blobUrl && !pdfError && (
          <div className="mt-1 flex justify-end">
            <a
              href={blobUrl}
              download={t`Контракт — попередній перегляд.pdf`}
              className="text-xs text-muted-foreground underline hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded"
            >
              <Trans>Завантажити для перегляду</Trans>
            </a>
          </div>
        )}
      </div>

      {/* PDF error state */}
      {pdfError && (
        <div
          className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
          data-testid="pdf-error"
        >
          <AlertTriangle className="inline h-4 w-4 mr-2" />
          <Trans>
            Не вдалося завантажити попередній перегляд контракту — зверніться до адміністратора
          </Trans>
        </div>
      )}

      {/* Info alert */}
      <p className="rounded-md border border-border bg-muted/10 px-4 py-3 text-sm text-muted-foreground">
        <Trans>
          Дані в контракті — ім’я, email і реквізити — задає адміністратор; якщо щось не так,
          напишіть йому
        </Trans>
      </p>

      {/* Checkbox — h-6 w-6 per WCAG SC 2.5.8 (24×24px target) */}
      <label
        className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3 transition-colors hover:bg-muted/40"
        data-testid="confirm-checkbox-label"
      >
        <input
          type="checkbox"
          data-testid="confirm-checkbox"
          className="mt-0.5 h-6 w-6 accent-primary"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          aria-describedby="contract-checkbox-hint"
        />
        <span id="contract-checkbox-hint" className="text-sm leading-snug">
          <Trans>Умови персонального контракту прочитано — підтверджую</Trans>
        </span>
      </label>

      {/* Missing legalFullName guard alert (PD-4=A) */}
      {legalNameMissing && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
          data-testid="legal-name-missing-alert"
        >
          <AlertTriangle className="inline h-4 w-4 mr-2" />
          <Trans>
            Юридичне ПІБ ще не заповнено — напишіть адміністратору, і підписання відкриється одразу
            після цього
          </Trans>
        </div>
      )}

      {/* Бэклог 212 — под «войти как» подпись недоступна; тот же текст,
          что отдаёт сервер в 403 на POST /contracts/sign (шаблон G). */}
      {impersonating && (
        <div
          id={IMPERSONATION_EXPLANATION_ID}
          role="alert"
          aria-live="assertive"
          data-testid="sign-contract-impersonating-banner"
          className="rounded-md border border-amber-300/30 bg-amber-300/5 p-4 text-sm text-amber-300"
        >
          <AlertTriangle className="inline h-4 w-4 mr-2" />
          {i18n._(API_ERROR_MESSAGES.CONTRACT_SIGN_IMPERSONATION)}
        </div>
      )}

      {/* Read-only signature block */}
      <div
        className="flex items-center gap-3 rounded-md border border-border bg-muted/20 px-4 py-3"
        role="group"
        aria-label={t`Підписант`}
        data-testid="signature-block"
      >
        <Avatar className="h-8 w-8 shrink-0">
          <AvatarFallback className="text-xs">{getInitials(displayName)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium leading-none">{displayName || '—'}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            <Trans>Підпис — юридичне ПІБ з профілю</Trans>
          </p>
        </div>
      </div>

      {/* Submit button */}
      <Tooltip>
        <TooltipTrigger asChild>
          {/* span wrapper allows Tooltip to target a disabled button */}
          <span className="w-full">
            <Button
              type="submit"
              data-testid="sign-button"
              disabled={isSignDisabled}
              aria-disabled={isSignDisabled}
              aria-describedby={impersonating ? IMPERSONATION_EXPLANATION_ID : undefined}
              className="w-full max-lg:min-h-11"
            >
              {signMutation.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  <Trans>Підписання…</Trans>
                </>
              ) : (
                <Trans>Підписати контракт</Trans>
              )}
            </Button>
          </span>
        </TooltipTrigger>
        {legalNameMissing && (
          <TooltipContent>
            <Trans>
              Юридичне ПІБ ще не заповнено — напишіть адміністратору, і підписання відкриється
              одразу після цього
            </Trans>
          </TooltipContent>
        )}
      </Tooltip>
    </form>
  )
}
