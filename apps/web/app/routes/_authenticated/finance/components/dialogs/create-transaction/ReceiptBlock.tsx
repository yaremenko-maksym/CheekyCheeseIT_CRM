import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  Camera,
  FileImage,
  FileText,
  Link as LinkIcon,
  RefreshCw,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { isExplorerUrl } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { getApiErrorMessage, translateZodCode } from '@/lib/axios-utils'
import { formatBytes } from '@/lib/format-bytes'
import { useLocale } from '@/lib/i18n'
import { createImagePreviewUrl, revokeBlobUrl } from '@/lib/image-preview'
import { txLinkError, useCheckedError } from '@/lib/tx-hash'
import { useUploads } from '@/lib/upload-queue'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { emptyReceiptState, type ReceiptState } from '../../ReceiptInput'
import { dropReceiptUpload, startReceiptUpload, uploadFailure } from './receipt-upload'

/** The thumbnail is 44 CSS px; this covers a 3× screen. */
const THUMB_EDGE = 132

/**
 * One height in every state, so nothing below moves. It is taller where the hint of the empty slot
 * takes two lines: on the narrowest phones, and in a narrow form with a mouse, whose hint is longer.
 */
const SLOT =
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  'flex min-h-[60px] @max-[327px]:min-h-[76px] pointer-fine:@max-[419px]:min-h-[76px] w-full items-center rounded-2xl border border-border'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const SMALL_BUTTON = 'h-11 shrink-0 px-3 text-[13px] font-semibold lg:pointer-fine:h-8'
const ICON_BUTTON =
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  'h-11 w-11 shrink-0 text-muted-foreground lg:pointer-fine:h-8 lg:pointer-fine:w-8'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const ACTION = 'h-11 text-base font-semibold'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const TEXT_BUTTON = cn(SMALL_BUTTON, 'mr-1 text-primary hover:text-primary')
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const REMOVE_BUTTON = cn(ACTION, 'text-destructive hover:text-destructive')

/**
 * The receipt of the add-transaction sheet: an empty picker, a chosen file or a link, all in one
 * slot of one height, so the form below does not move when a file is picked or its upload ends. The rules
 * are those of `ReceiptInput`: one of a file or a link, only a link for USDT, and only a link for a
 * MANAGER while there is no row: the API scopes their upload by it.
 */
export function ReceiptBlock({
  receipt,
  onChange,
  isExplorerOnly,
  finePointer,
  error,
  transactionId,
  storedUrl,
}: {
  receipt: ReceiptState
  onChange: (next: ReceiptState) => void
  isExplorerOnly: boolean
  finePointer: boolean
  error: string | undefined
  /** The row the receipt is for, once it exists: the API scopes the upload of a MANAGER by it. */
  transactionId?: string
  /** The link the row already has: the API keeps it as it is, so it is not judged when typed back. */
  storedUrl?: string | null | undefined
}) {
  const { t } = useLingui()
  const { user } = useAuth()
  const qc = useQueryClient()
  const job = useUploads().find((j) => j.id === receipt.uploadId)
  const errorId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // Each step replaces the control that was pressed; the focus goes to the main one of the next.
  const isFocusDue = useRef(false)
  useEffect(() => {
    if (!isFocusDue.current) return
    isFocusDue.current = false
    // Stryker disable next-line OptionalChaining: every step has such a control inside the mounted block.
    rootRef.current?.querySelector<HTMLElement>('[data-receipt-focus]')?.focus()
  })
  function replaceWith(next: () => ReceiptState) {
    // Before `next`: a retry sends the same file, and its new request must not be the one stopped.
    dropReceiptUpload(receipt)
    isFocusDue.current = true
    onChange(next())
  }
  const pick = (file: File | undefined) =>
    file && replaceWith(() => startReceiptUpload(file, qc, transactionId))
  // Stryker disable next-line OptionalChaining: equivalent, whoever calls it is shown together with the input.
  const choose = () => inputRef.current?.click()

  const { file } = receipt
  const isLinkOnly = isExplorerOnly || (user?.role === 'MANAGER' && !transactionId)
  const isUploaded = receipt.documentId !== null
  const isUploading = job?.state === 'uploading'
  // A file the person chose before the currency became USDT stays until they decide.
  // Stryker disable next-line ConditionalExpression: equivalent, without a file nothing below reads it.
  const isRefused = file !== undefined && isLinkOnly
  const isFailed = file !== undefined && !isRefused && !isUploaded && !isUploading
  const failure = isFailed ? uploadFailure(receipt) : null
  const shownError = isRefused
    ? translateZodCode('RECEIPT_USDT_LINK_ONLY')
    : failure === null
      ? error
      : failure.kind === 'refused'
        ? getApiErrorMessage(failure.error, t`Не вдалося завантажити чек`)
        : failure.kind === 'offline'
          ? t`Чек не завантажився: немає з’єднання`
          : t`Відповіді немає. Невідомо, чи завантажився чек.`
  const invalid = shownError
    ? { 'data-invalid': true, 'aria-describedby': errorId }
    : // Stryker disable next-line ObjectLiteral: an empty object of attributes adds none.
      {}

  const replaceButton = (
    <Button
      type="button"
      variant="secondary"
      onClick={choose}
      className={isFailed ? ACTION : SMALL_BUTTON}
      data-testid="receipt-replace"
      // Stryker disable next-line StringLiteral: equivalent, only the presence of the attribute is asked.
      {...(!isFailed && { 'data-receipt-focus': '', ...invalid })}
    >
      {isFailed && <RefreshCw aria-hidden />}
      <Trans>Замінити</Trans>
    </Button>
  )
  const errorText = <ErrorText id={errorId} text={shownError} />
  const pickerSlot = cn(
    SLOT,
    // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
    'border-dashed border-input-border',
    // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
    shownError && 'border-destructive',
  )
  const fileFrame = cn(
    // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
    'space-y-2 rounded-2xl',
    // The frame is drawn inside, so the row stays where it was.
    // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
    (isRefused || isFailed) && 'pb-2 shadow-[inset_0_0_0_1px_var(--destructive)]',
  )
  const fileSlot = cn(
    SLOT,
    // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
    'gap-2.5 px-2',
    // Stryker disable next-line BooleanLiteral,ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
    !isRefused && !isFailed && shownError && 'border-destructive',
    // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
    (isRefused || isFailed) && 'border-transparent',
  )

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={t`Чек`}
      // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, `finance-widths.spec.ts` measures it.
      className="@container"
      data-testid="receipt-block"
    >
      <p role="status" className="sr-only">
        {isUploading && <Trans>Завантаження чека</Trans>}
        {isUploaded && !isRefused && <Trans>Чек додано</Trans>}
      </p>
      {!isLinkOnly && (
        <input
          ref={inputRef}
          type="file"
          accept="image/*,application/pdf"
          className="hidden"
          data-testid="receipt-input-file"
          onChange={(e) => {
            // Stryker disable next-line ArrayDeclaration: equivalent, a file input always has a list.
            const [picked] = e.target.files ?? []
            e.target.value = '' // the same file can be chosen again
            pick(picked)
          }}
        />
      )}
      {file === undefined ? (
        isLinkOnly || receipt.mode === 'url' ? (
          <LinkSlot
            url={receipt.externalUrl}
            onChange={(externalUrl) =>
              onChange({ ...emptyReceiptState(), mode: 'url', externalUrl })
            }
            onFile={isLinkOnly ? undefined : () => replaceWith(emptyReceiptState)}
            isExplorerOnly={isExplorerOnly}
            storedUrl={storedUrl}
            error={error}
            errorId={errorId}
          />
        ) : (
          <div className="space-y-2">
            <div className={pickerSlot}>
              <button
                type="button"
                onClick={choose}
                // Without this the browser opens a dropped file in place of the form.
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  pick(e.dataTransfer.files[0])
                }}
                className="flex min-w-0 flex-1 items-center gap-3 self-stretch rounded-2xl pl-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-testid="receipt-pick"
                data-receipt-picker
                data-receipt-focus
                {...invalid}
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-muted/40">
                  <Camera className="h-5 w-5" aria-hidden />
                </span>
                <span className="min-w-0 py-2">
                  <span className="block text-[15px] font-semibold leading-5">
                    <Trans>Додати чек</Trans>
                  </span>
                  <span className="block text-[13px] leading-[18px] text-muted-foreground">
                    {finePointer ? (
                      <Trans>Перетягніть файл сюди або виберіть</Trans>
                    ) : (
                      <Trans>Камера, фото або файл</Trans>
                    )}
                  </span>
                </span>
              </button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => replaceWith(() => ({ ...emptyReceiptState(), mode: 'url' }))}
                className={TEXT_BUTTON}
                data-testid="receipt-input-mode-url"
              >
                <Trans>Посилання</Trans>
              </Button>
            </div>
            {errorText}
          </div>
        )
      ) : (
        <div className={fileFrame} data-testid="receipt-file">
          <div className={fileSlot}>
            <Thumb file={file} progress={isUploading && !isRefused ? job.progress : null} />
            <div className="min-w-0 flex-1" title={receipt.fileName}>
              {/* Two lines at most; a longer name ends in a mark, and the title has it whole. */}
              <p className="line-clamp-2 text-[15px] font-semibold leading-[18px] [overflow-wrap:anywhere]">
                {isUploaded && !isRefused ? <Trans>Чек додано</Trans> : receipt.fileName}
              </p>
              <p className="flex gap-3 text-[13px] leading-[18px] text-muted-foreground tabular-nums">
                {isRefused ? (
                  <Trans>Файл</Trans>
                ) : isUploading ? (
                  <>
                    {/* Below 360 px the button leaves room for the percent only. */}
                    <span className="max-[359px]:hidden">
                      <Trans>Завантаження</Trans>
                    </span>
                    <span data-testid="receipt-percent">{job.progress}%</span>
                  </>
                ) : (
                  failure !== null &&
                  (failure.kind === 'unknown' ? (
                    <Trans>Результат невідомий</Trans>
                  ) : (
                    <Trans>Не завантажено</Trans>
                  ))
                )}
                {(isRefused || !isUploading) && <Size bytes={file.size} />}
              </p>
            </div>
            {!isRefused && !isFailed && (
              <>
                {replaceButton}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => replaceWith(emptyReceiptState)}
                  aria-label={t`Видалити чек`}
                  className={ICON_BUTTON}
                  data-testid="receipt-remove"
                >
                  <X aria-hidden />
                </Button>
              </>
            )}
          </div>
          {(isRefused || isFailed) && (
            <div className="space-y-2 px-2.5">
              {errorText}
              <div className="flex flex-wrap gap-2 [&>*]:flex-1">
                {isFailed ? (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => pick(file)}
                      className={ACTION}
                      data-testid="receipt-retry"
                      data-receipt-focus
                      {...invalid}
                    >
                      <RotateCw aria-hidden />
                      <Trans>Повторити</Trans>
                    </Button>
                    {replaceButton}
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => replaceWith(() => ({ ...emptyReceiptState(), mode: 'url' }))}
                    className={ACTION}
                    data-testid="receipt-to-link"
                    data-receipt-focus
                    {...invalid}
                  >
                    <LinkIcon aria-hidden />
                    <Trans>Замінити посиланням</Trans>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => replaceWith(emptyReceiptState)}
                  className={REMOVE_BUTTON}
                  data-testid="receipt-remove"
                >
                  <Trash2 aria-hidden />
                  <Trans>Видалити чек</Trans>
                </Button>
              </div>
            </div>
          )}
          {!isRefused && !isFailed && errorText}
        </div>
      )}
    </div>
  )
}

function ErrorText({ id, text }: { id: string; text: string | null | undefined }): ReactNode {
  return text ? (
    <p
      id={id}
      role="alert"
      data-receipt-error
      data-testid="create-transaction-error-receipt"
      className="flex items-start gap-1.5 text-[13px] leading-[18px] text-destructive"
    >
      <AlertCircle className="mt-px h-4 w-4 shrink-0" aria-hidden />
      <span>{text}</span>
    </p>
  ) : null
}

function Size({ bytes }: { bytes: number }): ReactNode {
  return <span>{formatBytes(bytes, useLocale())}</span>
}

/** A small copy of the photo, or the icon of its kind; the ring shows how much has been sent. */
function Thumb({ file, progress }: { file: File; progress: number | null }) {
  const { t } = useLingui()
  const [preview, setPreview] = useState<{ file: File; url: string | null }>()
  useEffect(() => {
    // An empty type (iOS Files, iCloud) may be an image too: the worker answers null when it is not.
    if (file.type !== '' && !file.type.startsWith('image/')) return
    let made: string | null = null
    let isGone = false
    // Stryker disable next-line ObjectLiteral,StringLiteral: any fallback other than 'original' resolves null.
    void createImagePreviewUrl(file, THUMB_EDGE, { fallback: 'none' }).then((url) => {
      made = url
      if (isGone) revokeBlobUrl(url)
      else setPreview({ file, url })
    })
    return () => {
      isGone = true
      revokeBlobUrl(made)
    }
  }, [file])
  const url = preview?.file === file ? preview.url : null
  const Icon = file.type === 'application/pdf' ? FileText : FileImage
  return (
    <span className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted/40">
      {url ? (
        <img
          src={url}
          alt=""
          className="h-full w-full object-cover"
          onError={() => setPreview(undefined)}
          data-testid="receipt-thumb"
        />
      ) : (
        <Icon className="h-5 w-5 text-muted-foreground" aria-hidden />
      )}
      {progress !== null && (
        <span
          role="progressbar"
          aria-label={t`Завантаження чека`}
          aria-valuenow={progress}
          aria-valuemin={0}
          aria-valuemax={100}
          className="absolute inset-0 flex items-center justify-center bg-background/60"
        >
          <svg viewBox="0 0 28 28" className="h-7 w-7 -rotate-90" aria-hidden>
            <circle cx="14" cy="14" r="12" fill="none" strokeWidth="3" className="stroke-border" />
            <circle
              cx="14"
              cy="14"
              r="12"
              fill="none"
              strokeWidth="3"
              pathLength={100}
              strokeDasharray={`${progress} 100`}
              className="stroke-primary"
            />
          </svg>
        </span>
      )}
    </span>
  )
}

function LinkSlot({
  url,
  onChange,
  onFile,
  isExplorerOnly,
  storedUrl,
  error,
  errorId,
}: {
  url: string
  onChange: (url: string) => void
  /** Back to a file; none where only a link is taken. */
  onFile: (() => void) | undefined
  isExplorerOnly: boolean
  storedUrl: string | null | undefined
  error: string | undefined
  errorId: string
}) {
  const link = useCheckedError(url, (value) => {
    if (value === storedUrl) return null
    return isExplorerOnly && value !== '' && !isExplorerUrl(value)
      ? translateZodCode('RECEIPT_USDT_LINK_REQUIRED')
      : txLinkError(value)
  })
  const shownError = error ?? link.error
  const inputId = useId()
  const slot = cn(
    SLOT,
    // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
    'gap-2.5 border-input-border pl-3 focus-within:ring-2 focus-within:ring-ring',
    // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
    shownError && 'border-destructive',
  )
  return (
    <div className="space-y-2">
      <div className={slot}>
        <LinkIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <label htmlFor={inputId} className="block text-xs leading-4 text-muted-foreground">
            {isExplorerOnly ? (
              <Trans>Посилання на транзакцію, лише для USDT</Trans>
            ) : (
              <Trans>Посилання на чек</Trans>
            )}
          </label>
          <input
            id={inputId}
            type="url"
            enterKeyHint="done"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={url}
            onChange={(e) => onChange(e.target.value)}
            onBlur={link.check}
            placeholder={isExplorerOnly ? 'https://etherscan.io/tx/0x' : 'https://'}
            aria-invalid={!!shownError}
            aria-describedby={shownError ? errorId : undefined}
            className="block h-6 w-full bg-transparent text-base outline-none placeholder:text-muted-foreground/70"
            data-testid="receipt-input-url-field"
            data-receipt-focus
          />
        </div>
        {onFile && (
          <Button
            type="button"
            variant="ghost"
            onClick={onFile}
            className={TEXT_BUTTON}
            data-testid="receipt-input-mode-file"
          >
            <Trans>Файл</Trans>
          </Button>
        )}
      </div>
      <ErrorText id={errorId} text={shownError} />
    </div>
  )
}
