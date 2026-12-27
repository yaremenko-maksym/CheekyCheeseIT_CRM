import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { useDeviceClass } from '@/hooks/use-device-class'
import { api } from '@/lib/axios'
import { Consent, Step, StepAlert, StepButton } from './step-parts'
import { AUTH_ME, ONBOARDING_STATUS, useStepWrite } from './use-step-write'

/** The wizard moves on by the status, see `confirmOnboardingStep`. */
export function SignContractStep({ user }: { user: SessionUser }) {
  const { t, i18n } = useLingui()
  const phone = useDeviceClass() === 'mobile'
  const client = useQueryClient()
  const [confirmed, setConfirmed] = useState(false)
  const [pdf, setPdf] = useState<{ url: string; textHash: string } | null>(null)
  const [pdfFailed, setPdfFailed] = useState(false)
  // Stryker disable next-line BooleanLiteral: equivalent, the effect of the first render sets it to true before anything can be pressed
  const [pdfLoading, setPdfLoading] = useState(true)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [seenPdf, setSeenPdf] = useState<typeof pdf>(null)
  // A new object each time: its identity alone restarts the PDF effect.
  const [pdfRequest, setPdfRequest] = useState({})

  // The user too: the name in the profile is part of the text.
  useEffect(() => {
    let url: string | null = null
    let cancelled = false
    setPdf(null)
    setPdfLoading(true)
    // The new PDF may hold another text: consent given to the old one does not count.
    setConfirmed(false)
    void api
      // The API refuses when another account is signed in by now: never its contract beside this name.
      .get('/onboarding/contract/pdf', { params: { userId: user.id }, responseType: 'blob' })
      .then((res) => {
        if (cancelled) return
        const blob = res.data as Blob
        // The hash names the text on screen: the server refuses to sign any other one.
        const textHash = res.headers[CONTRACT_TEXT_HASH_HEADER] as string | undefined
        if (blob.size === 0 || !textHash)
          // Stryker disable next-line StringLiteral: the message is for a reader of this code, the catch below drops it
          throw new Error('not a contract that can be signed')
        url = URL.createObjectURL(blob)
        setPdf({ url, textHash })
        setPdfFailed(false)
        setPdfLoading(false)
      })
      .catch(() => {
        if (cancelled) return
        setPdfFailed(true)
        setPdfLoading(false)
        // Another account can be signed in by now, or the contract is a draft again.
        void client.invalidateQueries({ queryKey: AUTH_ME })
        void client.invalidateQueries({ queryKey: ONBOARDING_STATUS })
      })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [user, pdfRequest, client])

  /** Another contract has to be opened, read and ticked: the effect above takes the old one away. */
  const readAgain = () => {
    setPdfRequest({})
    setPreviewOpen(false)
  }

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
    onAskedAgain: readAgain,
  })

  const textChanged = write.code === 'CONTRACT_TEXT_CHANGED'
  const notice = useRef<HTMLDivElement>(null)
  // With the notice itself, not after it: a reader must not hear the title in between.
  useLayoutEffect(() => {
    if (textChanged) notice.current!.focus()
  }, [textChanged])
  const sign = async () => {
    // Stryker disable next-line OptionalChaining: the button is blocked until the contract is there; the compiler reads this in render, so `?.` stays
    const code = await write.press({ userId: user.id, textHash: pdf?.textHash })
    if (code !== 'CONTRACT_TEXT_CHANGED') return
    readAgain()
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

  const shown = previewOpen && pdf !== null
  const preview = (
    <PdfPreview
      blobUrl={pdf?.url ?? null}
      isLoading={false}
      hasError={false}
      filename={file}
      label={t`Попередній перегляд персонального контракту`}
      // The sheet of a phone has its title and the button under it in the same height.
      className={
        phone
          ? // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            'h-[55dvh]'
          : // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            'h-[70vh]'
      }
      testId="onboarding-contract-pdf"
      onSeen={() => setSeenPdf(pdf)}
    />
  )
  const download = pdf ? (
    <Button
      asChild
      variant="secondary"
      className="h-11 max-sm:w-full sm:self-end lg:pointer-fine:h-9"
    >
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
  ) : null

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
            data-testid={pdfFailed ? 'pdf-error' : undefined}
            className="min-h-6 leading-6 font-medium [overflow-wrap:anywhere]"
          >
            {pdfFailed ? <Trans>Не вдалося завантажити контракт</Trans> : file}
          </p>
          {/* One button for both, busy instead of disabled: the focus on it stays. */}
          <Button
            type="button"
            variant="secondary"
            className="mt-auto h-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-45 lg:pointer-fine:h-9"
            aria-disabled={pdfLoading}
            aria-busy={pdfLoading || undefined}
            onClick={() => {
              if (pdfLoading) return
              if (pdfFailed) setPdfRequest({})
              else setPreviewOpen(true)
            }}
            data-testid="open-contract-button"
          >
            {pdfFailed ? (
              <Trans>Повторити</Trans>
            ) : (
              <>
                <Eye aria-hidden className="mr-2 h-4 w-4" />
                <Trans>Попередній перегляд</Trans>
              </>
            )}
          </Button>
        </div>
      </section>

      <div data-testid="signature-block">
        <dl className="flex flex-col text-sm">
          {name ? <SignerRow label={t`Підписант`}>{name}</SignerRow> : null}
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
        <Trans>Умови персонального контракту прочитано, погоджуюся з ними</Trans>
      </Consent>

      {name === '' ? (
        <StepAlert tone="error" id="sign-contract-no-name" testId="legal-name-missing-alert">
          <Trans>
            Юридичне ПІБ ще не заповнено. Напишіть адміністратору: підписати контракт можна буде,
            коли його заповнять.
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

      {phone ? (
        <ResponsiveSheet
          open={shown}
          onOpenChange={setPreviewOpen}
          title={<Trans>Ваш контракт</Trans>}
          description={<span className="[overflow-wrap:anywhere]">{file}</span>}
          footer={download}
        >
          <div data-testid="contract-preview-dialog">{preview}</div>
        </ResponsiveSheet>
      ) : (
        <Dialog open={shown} onOpenChange={setPreviewOpen}>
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
            {preview}
            {download}
          </DialogContent>
        </Dialog>
      )}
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
