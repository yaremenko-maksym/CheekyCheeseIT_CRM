import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Download, Eye, FileText } from 'lucide-react'
import { toast } from 'sonner'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  API_ERROR_MESSAGES,
  CONTRACT_TEXT_HASH_HEADER,
  type SessionUser,
  type SignedContractDto,
} from '@crm/shared'
import { PdfPreview } from '@/components/documents/pdf-preview'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { api } from '@/lib/axios'
import { Consent, RetryButton, Step, StepAlert, StepButton } from './step-parts'
import { AUTH_ME, useStepWrite } from './use-step-write'

/** The wizard moves on by the status, see `confirmOnboardingStep`. */
export function SignContractStep({ user }: { user: SessionUser }) {
  const { t, i18n } = useLingui()
  const client = useQueryClient()
  const [confirmed, setConfirmed] = useState(false)
  const [pdf, setPdf] = useState<{ url: string; textHash: string | undefined } | null>(null)
  const [pdfFailed, setPdfFailed] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [seenPdf, setSeenPdf] = useState<typeof pdf>(null)
  // A new object each time: its identity alone restarts the PDF effect.
  const [pdfRequest, setPdfRequest] = useState({})

  // The user too: the name in the profile is part of the text.
  useEffect(() => {
    let url: string | null = null
    let cancelled = false
    setPdf(null)
    setPdfFailed(false)
    // The new PDF may hold another text: consent given to the old one does not count.
    setConfirmed(false)
    void api
      // The API refuses when another account is signed in by now: never its contract beside this name.
      .get('/onboarding/contract/pdf', { params: { userId: user.id }, responseType: 'blob' })
      .then((res) => {
        if (cancelled) return
        url = URL.createObjectURL(res.data as Blob)
        // The hash names the text on screen: the server refuses to sign any other one.
        setPdf({ url, textHash: res.headers[CONTRACT_TEXT_HASH_HEADER] as string | undefined })
      })
      .catch(() => {
        // Stryker disable next-line ConditionalExpression: state of a page that is gone or loads again
        if (cancelled) return
        setPdfFailed(true)
        void client.invalidateQueries({ queryKey: AUTH_ME })
      })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [user, pdfRequest, client])

  const write = useStepWrite({
    userId: user.id,
    step: 'requiresContract',
    send: async (agreed: { userId: string; textHash: string | undefined }) => {
      const res = await api.post<SignedContractDto>('/contracts/sign', agreed)
      return res.data
    },
    onDone: (signed) =>
      toast.success(
        signed ? t`Контракт підписано, номер ${signed.contractNumber}` : t`Контракт підписано`,
      ),
  })

  const textChanged = write.code === 'CONTRACT_TEXT_CHANGED'
  const notice = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (textChanged) notice.current!.focus()
  }, [textChanged])
  const sign = async () => {
    const code = await write.press({ userId: user.id, textHash: pdf?.textHash })
    if (code !== 'CONTRACT_TEXT_CHANGED') return
    setPdfRequest({})
    setPreviewOpen(false)
    // The name of the signer can be what changed.
    void client.invalidateQueries({ queryKey: AUTH_ME })
  }

  const name = user.legalFullName?.trim() ?? ''
  const owner = name || user.displayName
  const file = t`Контракт, ${owner}.pdf`
  // Owner, 2026-12-24: consent only after the contract on the screen was opened. A contract that did not
  // load cannot be, and a new text or another account is another contract.
  const locked = pdf === null || seenPdf !== pdf
  const blockedBy = user.impersonating
    ? 'sign-contract-explain-impersonating'
    : name === ''
      ? 'sign-contract-no-name'
      : locked
        ? pdf === null
          ? 'sign-contract-document'
          : 'sign-contract-consent-hint'
        : confirmed
          ? undefined
          : 'sign-contract-consent'

  return (
    <Step
      testId="sign-contract-form"
      title={<Trans>Підписання контракту</Trans>}
      lead={<Trans>Прочитайте контракт перед підписанням.</Trans>}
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
            testId="sign-button"
            busy={write.pending}
            blockedBy={blockedBy}
            onClick={() => void sign()}
          >
            <Trans>Підписати контракт</Trans>
          </StepButton>
        )
      }
    >
      {write.unknown ? (
        <StepAlert
          tone="warning"
          testId="step-unknown"
          title={<Trans>Невідомо, чи контракт підписано</Trans>}
        >
          <Trans>Сервер цього не підтвердив. Перевірте, перш ніж підписувати ще раз.</Trans>
        </StepAlert>
      ) : textChanged ? (
        <StepAlert tone="warning" testId="contract-text-changed-alert" alertRef={notice}>
          {i18n._(API_ERROR_MESSAGES.CONTRACT_TEXT_CHANGED)}
        </StepAlert>
      ) : write.failed ? (
        <StepAlert
          tone="error"
          testId="sign-contract-error"
          title={<Trans>Не вдалося підписати контракт</Trans>}
        >
          {write.reason ?? (
            <Trans>Спробуйте ще раз. Якщо не вийде, зверніться до адміністратора.</Trans>
          )}
        </StepAlert>
      ) : null}

      <section
        aria-label={t`Контракт для підписання`}
        className="flex gap-3 rounded-xl border border-border bg-card p-3"
      >
        <span
          aria-hidden
          className="flex h-[92px] w-[72px] shrink-0 items-center justify-center rounded-md bg-accent max-[359px]:hidden"
        >
          <FileText className="h-7 w-7 text-muted-foreground" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
          <p className="text-[13px] leading-[18px] text-muted-foreground">
            <Trans>Ваш контракт</Trans>
          </p>
          <p
            id="sign-contract-document"
            role={pdfFailed ? 'alert' : undefined}
            className="min-h-6 leading-6 font-medium [overflow-wrap:anywhere]"
          >
            {pdfFailed ? <Trans>Не вдалося завантажити контракт</Trans> : file}
          </p>
          {pdfFailed ? (
            <span data-testid="pdf-error" className="mt-auto">
              <RetryButton onClick={() => setPdfRequest({})} />
            </span>
          ) : (
            <Button
              type="button"
              variant="secondary"
              className="mt-auto h-11 lg:pointer-fine:h-9"
              disabled={pdf === null}
              aria-busy={pdf === null || undefined}
              onClick={() => setPreviewOpen(true)}
              data-testid="open-contract-button"
            >
              <Eye aria-hidden className="mr-2 h-4 w-4" />
              <Trans>Попередній перегляд</Trans>
            </Button>
          )}
        </div>
      </section>

      <div data-testid="signature-block">
        <dl className="flex flex-col text-sm">
          <SignerRow label={t`Підписант`}>{owner}</SignerRow>
          <SignerRow label={t`Підпис`}>{t`Юридичне ПІБ з профілю`}</SignerRow>
        </dl>
        <p className="pt-2.5 text-[13px] leading-[18px] text-muted-foreground">
          <Trans>
            Ім’я, email і реквізити в контракті задає адміністратор. Якщо щось не так, напишіть
            йому.
          </Trans>
        </p>
      </div>

      <Consent
        id="sign-contract-consent"
        testId="confirm-checkbox"
        checked={confirmed}
        locked={locked}
        hint={<Trans>Спершу відкрийте контракт</Trans>}
        onChange={setConfirmed}
      >
        <Trans>Умови персонального контракту прочитано, підтверджую</Trans>
      </Consent>

      {name === '' ? (
        <StepAlert tone="error" id="sign-contract-no-name" testId="legal-name-missing-alert">
          <Trans>
            Юридичне ПІБ ще не заповнено. Напишіть адміністратору, і підписання відкриється одразу
            після цього.
          </Trans>
        </StepAlert>
      ) : null}
      {user.impersonating ? (
        <StepAlert
          tone="warning"
          id="sign-contract-explain-impersonating"
          testId="sign-contract-impersonating-banner"
        >
          {i18n._(API_ERROR_MESSAGES.CONTRACT_SIGN_IMPERSONATION)}
        </StepAlert>
      ) : null}

      <Dialog open={previewOpen && pdf !== null} onOpenChange={setPreviewOpen}>
        <DialogContent
          data-testid="contract-preview-dialog"
          className="flex max-h-[calc(var(--modal-height)-1rem)] w-full max-w-4xl flex-col"
        >
          <DialogHeader className="pr-8">
            <DialogTitle>
              <Trans>Ваш контракт</Trans>
            </DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">{file}</DialogDescription>
          </DialogHeader>
          <PdfPreview
            blobUrl={pdf?.url ?? null}
            isLoading={false}
            hasError={false}
            filename={file}
            label={t`Попередній перегляд персонального контракту`}
            className="h-[70vh]"
            testId="onboarding-contract-pdf"
            onSeen={() => setSeenPdf(pdf)}
          />
          {pdf ? (
            <Button asChild variant="secondary" className="h-11 self-end lg:pointer-fine:h-9">
              <a
                href={pdf.url}
                download={file}
                data-testid="contract-download"
                onClick={() => setSeenPdf(pdf)}
              >
                <Download aria-hidden className="mr-2 h-4 w-4" />
                <Trans>Завантажити PDF</Trans>
              </a>
            </Button>
          ) : null}
        </DialogContent>
      </Dialog>
    </Step>
  )
}

function SignerRow({ label, children }: { label: string; children: string }) {
  return (
    <div className="grid grid-cols-[minmax(96px,30%)_minmax(0,1fr)] gap-3 border-b border-border/60 py-2.5 leading-5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}
