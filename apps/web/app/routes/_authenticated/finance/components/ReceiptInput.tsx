/**
 * ReceiptInput — receipt attachment for finance transactions (PHASE 6).
 *
 * Backed by the documents API (category=RECEIPT). Two mutually exclusive
 * modes (mirrors the DB-level XOR check on `transactions`):
 *   - 'file' — uploads the file via `useUploadDocument`. On success the
 *     parent receives `{ documentId, fileName, mimeType, previewUrl }`.
 *     `previewUrl` is the document download URL (presigned, 4h staleTime)
 *     so the dialog can render an inline thumbnail before submit.
 *   - 'url' — free-form external URL (etherscan, screenshot link). No
 *     upload; the parent stores it as `receiptExternalUrl`.
 *
 * Existing receipt loading:
 *   - `receiptStateFromDocument(docId)` — for edit dialogs whose tx has
 *     an uploaded receipt; the component fetches the presigned URL on
 *     mount via the same `useDocumentDownloadUrl` cache as DocumentImage.
 *   - `receiptStateFromExternalUrl(url)` — for edit dialogs with an
 *     external-URL receipt.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { m } from 'motion/react'
import { FileImage, FileText, Link as LinkIcon, Paperclip, X } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { cn } from '@/lib/utils'
import { getApiErrorMessage, translateZodMessage } from '@/lib/axios-utils'
import { txLinkError, useCheckedError } from '@/lib/tx-hash'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { UploadProgress } from '@/components/ui/upload-progress'
import { useDocumentDownloadUrl, useUploadDocument } from '@/hooks/use-documents'
import { useUploadProgressState } from '@/hooks/use-upload-progress-state'
import { useReloadGuard } from '@/hooks/use-reload-guard'
import { createImagePreviewUrl, revokeBlobUrl } from '@/lib/image-preview'

/** The preview box is `max-h-40` (160 CSS px); 1024 px covers a 3× retina screen. */
const RECEIPT_PREVIEW_MAX_EDGE = 1024

/** The ring of `Input`: the offset ring of `Button` would be cut off in the clipped File / Link row. */
const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

export type ReceiptMode = 'file' | 'url'

/**
 * Receipt state — XOR between document upload and external URL.
 *
 * Exactly one of `documentId` / `externalUrl` is populated at any time
 * (or both empty for "no receipt"). `previewUrl` is a UX-only cache of
 * the rendered preview source — for file mode it's a presigned S3 URL,
 * for url mode it mirrors `externalUrl`.
 */
export interface ReceiptState {
  mode: ReceiptMode
  documentId: string | null
  externalUrl: string
  fileName: string
  previewUrl: string | null
  mimeType: string
  /** The document taken off with its own button, as opposed to a mode switch. */
  clearedDocumentId?: string | null
  /** The link to show again when the user comes back from the file mode. */
  lastUrl?: string | undefined
  /** The file mode as it was left, to show again when the user comes back from the link mode. */
  lastFile?: ReceiptState | undefined
}

export function emptyReceiptState(): ReceiptState {
  return {
    mode: 'file',
    documentId: null,
    externalUrl: '',
    fileName: '',
    previewUrl: null,
    mimeType: '',
  }
}

/** Build initial state for an edit dialog whose tx has an external-URL receipt. */
export function receiptStateFromExternalUrl(url: string | null): ReceiptState {
  if (!url) return emptyReceiptState()
  return {
    mode: 'url',
    documentId: null,
    externalUrl: url,
    fileName: '',
    previewUrl: null,
    mimeType: '',
  }
}

/** Build initial state for an edit dialog whose tx has an uploaded-document receipt. */
export function receiptStateFromDocument(documentId: string | null): ReceiptState {
  if (!documentId) return emptyReceiptState()
  return {
    mode: 'file',
    documentId,
    externalUrl: '',
    fileName: '',
    previewUrl: null,
    mimeType: '',
  }
}

type StoredReceipt = Pick<TransactionDto, 'receiptDocumentId' | 'receiptExternalUrl'>

/** The stored receipt was taken off on purpose: a file with its button, a link by emptying the field. */
export function receiptTakenOff(receipt: ReceiptState, tx: StoredReceipt | null): boolean {
  if (receipt.documentId || receipt.externalUrl || receipt.fileName) return false
  if (receipt.mode === 'url') return !!tx?.receiptExternalUrl
  return !!tx?.receiptDocumentId && receipt.clearedDocumentId === tx.receiptDocumentId
}

/**
 * What the edit dialogs refuse: a link the API does not take, and no receipt at all where the row
 * has one or a picked file is not uploaded yet. The stored link is not judged: the API keeps it as
 * it is. Only a dialog that sets `mayTakeOff` lets the stored receipt go without a replacement.
 */
export function editedReceiptError(
  receipt: ReceiptState,
  tx: StoredReceipt | null,
  { mayTakeOff = false }: { mayTakeOff?: boolean } = {},
): string | null {
  if (receipt.externalUrl) {
    return receipt.externalUrl === tx?.receiptExternalUrl ? null : txLinkError(receipt.externalUrl)
  }
  if (receipt.documentId) return null
  if (mayTakeOff && receiptTakenOff(receipt, tx)) return null
  const required = receipt.fileName || tx?.receiptDocumentId || tx?.receiptExternalUrl
  return required ? (translateZodMessage('zod.RECEIPT_REQUIRED') ?? null) : null
}

interface ReceiptInputProps {
  /**
   * Contract: pass back the exact object `onChange` gave you, unchanged. A copied
   * or derived object is read as a new state and cancels an in-flight file pick.
   */
  state: ReceiptState
  onChange: (next: ReceiptState) => void
  label?: string
  /**
   * For uploads on behalf of someone else (currently unused — receipts
   * are always owned by the current user; the field is here for future
   * ADMIN-uploads-on-behalf flows).
   */
  ownerId?: string
  /**
   * task-receipts-frontend. When true the component shows ONLY the url-mode
   * (no tab-toggle, no «Файл» option) with an explorer-specific hint below
   * the input. Used for USDT-currency transactions, which require a
   * blockchain-explorer link (not a file). If `state.mode === 'file'` at the
   * moment this flips to true, the component switches to the url mode and
   * drops the file (see the effect below) — it never leaves an invalid
   * file-chosen state hidden behind a currency switch.
   */
  explorerOnly?: boolean
  /**
   * Owner D-RECEIPT (PR 7b): the existing cash row this receipt is for. The API scopes a MANAGER's
   * RECEIPT upload by it, so a MANAGER gets the file mode only where a row id is passed.
   */
  transactionId?: string | undefined
  /**
   * task-receipts-frontend. External validation error (e.g. a non-allowlist
   * domain) — renders a red border on the field and the text under it. It
   * wins over the component's own check of a transaction link, so one message
   * is shown at a time.
   */
  error?: string | undefined
  /** The link the row already has: the API keeps it as it is, so it is not judged when typed back. */
  storedUrl?: string | null | undefined
  /** The file the row already has: it comes back when a file picked over it is discarded. */
  storedDocumentId?: string | null | undefined
  /** `false` where the stored file can only be replaced: it gets no remove button. */
  removable?: boolean
  /** A muted line in the place of the error, shown while there is no error. */
  note?: string | undefined
  /** Test id of the error text, for a form that has its own name for it. */
  errorTestId?: string
}

export function ReceiptInput({
  state,
  onChange,
  label,
  explorerOnly = false,
  transactionId,
  error,
  storedUrl,
  storedDocumentId,
  removable = true,
  note,
  errorTestId = 'receipt-input-error',
}: ReceiptInputProps) {
  const { t } = useLingui()
  const { user } = useAuth()
  // Owner D-RECEIPT (PR 7b): the API lets a MANAGER upload a RECEIPT only for a cash row in his
  // scope, so he gets the file mode where a row id is passed and the link field alone elsewhere.
  const urlOnly = explorerOnly || (user?.role === 'MANAGER' && !transactionId)
  // Default moved from the destructuring default (a module-level string
  // would freeze at import time — `t` only works inside the component body).
  const resolvedLabel = label ?? t`Чек / підтвердження`
  const labelId = useId()
  // The one line under the field: the error, or else the note.
  const messageId = useId()
  const link = useCheckedError(state.externalUrl, (value) =>
    value === storedUrl ? null : txLinkError(value, explorerOnly),
  )
  // A stored link that nobody edited is not judged: the API accepts it unchanged too.
  const typedRef = useRef<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const fileAreaRef = useRef<HTMLDivElement>(null)
  // A pick that took the focused button off the screen has ended: the focus is to come back.
  const refocusRef = useRef(false)
  const uploadMutation = useUploadDocument()
  const progress = useUploadProgressState()
  // A pick is "preparing" while its preview decodes (before the upload starts).
  // `pickRef` is a per-pick token: a pick superseded by a newer pick, an
  // explorerOnly flip, a tab switch, a clear or an unmount resolves stale —
  // it revokes its preview URL and neither calls onChange nor uploads; an
  // upload that completes after its pick went stale does not call onChange.
  const [preparing, setPreparing] = useState(false)
  const pickRef = useRef(0)
  // The receipt this component expects from the parent, during a pick and after
  // it settles: each state it emitted, from the pick on, and the state it settled
  // on (the shown upload status belongs to it), then any later emit. A parent that
  // replaces it cancels. `null` = nothing owned since mount or the last cancel.
  const ownStateRef = useRef<ReceiptState | null>(null)
  function cancelPick() {
    pickRef.current += 1
    ownStateRef.current = null
    setPreparing(false)
    progress.reset()
  }
  function emit(next: ReceiptState) {
    // Tracking an emit with nothing owned is harmless: a later replacement then
    // cancels with no pick live and an idle status, which changes nothing.
    ownStateRef.current = next
    onChange(next)
  }
  // Stryker disable next-line ArrayDeclaration: any constant deps list still runs the cleanup only on unmount
  useEffect(() => cancelPick, [])
  // A parent that replaces the receipt mid-pick (a dialog resetting its form on
  // close, while the content still animates out) cancels the pick: its late
  // preview or upload must not write into the next session of the dialog.
  // Replacing a settled receipt cancels too: the picker drops its status (#1391).
  // A layout effect: a passive one can run after the next pick took ownership and
  // would cancel that pick because of the state from before it.
  useLayoutEffect(() => {
    if (ownStateRef.current && state !== ownStateRef.current) cancelPick()
  }, [state])

  // task-receipts-frontend: when explorerOnly flips true while the user has
  // a file selected, auto-normalize to the url mode without it — a file
  // chosen under a non-USDT currency is never left silently attached once
  // the currency switches to USDT. Narrow trigger (only `explorerOnly`, not
  // the whole `state`) mirrors the existing resolvedUrl effect above.
  useEffect(() => {
    if (!urlOnly) return
    if (state.mode === 'file') switchToUrl()
    else cancelPick()
    // Trigger by urlOnly only (pattern mirrors the resolvedUrl effect below —
    // `state`/`onChange` are read but intentionally not in the dep array).
  }, [urlOnly])

  // For existing receipt docs (edit flow), fetch the presigned URL so we
  // can show the preview. Enabled only when we have a documentId but no
  // local previewUrl (i.e. not freshly uploaded — uploadResult already
  // populated the preview).
  const downloadQuery = useDocumentDownloadUrl(state.documentId ?? undefined, {
    enabled: !!state.documentId && !state.previewUrl && state.mode === 'file',
  })

  // Once the presigned URL resolves for an existing receipt, materialize
  // it into state.previewUrl so the parent can render a thumbnail. We
  // intentionally key the effect only on downloadQuery.data?.url +
  // documentId — including the full `state` would loop because onChange
  // returns a new state object each render. `onChange` and the rest of
  // `state` are read but not part of the trigger set.
  const resolvedUrl = downloadQuery.data?.url
  // A layout effect for the same reason as above: a late one would write the old receipt over a new pick.
  useLayoutEffect(() => {
    if (resolvedUrl && state.documentId && !state.previewUrl) {
      emit({ ...state, previewUrl: resolvedUrl })
    }
  }, [resolvedUrl, state.documentId])

  function switchToFile() {
    cancelPick()
    if (state.previewUrl && state.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(state.previewUrl)
    }
    onChange({ ...(state.lastFile ?? emptyReceiptState()), lastUrl: state.externalUrl })
  }

  function switchToUrl() {
    cancelPick()
    if (state.previewUrl && state.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(state.previewUrl)
    }
    onChange({
      ...emptyReceiptState(),
      mode: 'url',
      externalUrl: state.lastUrl ?? '',
      // Without the preview: its blob is revoked, and a presigned URL is fetched again. A file
      // still on its way is not kept: its upload was just cancelled.
      lastFile:
        state.documentId || state.clearedDocumentId ? { ...state, previewUrl: null } : undefined,
    })
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-selecting the same file
    if (!file) return

    progress.prepare()
    const pick = ++pickRef.current
    setPreparing(true)
    const hadFocus = fileAreaRef.current!.contains(document.activeElement)
    // The form learns of the pick at once: a save during the decode would send
    // the receipt from before it.
    const prior = state
    const picked: ReceiptState = {
      mode: 'file',
      documentId: null,
      externalUrl: '',
      fileName: file.name,
      previewUrl: null,
      mimeType: file.type,
      lastUrl: state.lastUrl,
    }
    emit(picked)
    // Local preview while the upload is in flight; a PDF has none. Images go
    // through a bounded-size copy: a full-resolution phone photo in the DOM
    // froze iPhone Safari (task-ios-file-input-freeze). An empty type (iOS
    // Files / iCloud) is a candidate image too: the worker fails fast on a
    // non-image and resolves `null`. `null` = no preview (decode failed, timed
    // out, or no usable worker — never the full-size original): the upload
    // still runs and the file name is shown.
    const localPreview =
      file.type === '' || file.type.startsWith('image/')
        ? // Stryker disable next-line ObjectLiteral,StringLiteral: equivalent — any fallback other than 'original' already resolves null
          await createImagePreviewUrl(file, RECEIPT_PREVIEW_MAX_EDGE, { fallback: 'none' })
        : null
    if (pick !== pickRef.current) {
      revokeBlobUrl(localPreview)
      return
    }
    setPreparing(false)
    emit({ ...picked, previewUrl: localPreview })

    try {
      const doc = await uploadMutation.mutateAsync({
        file,
        category: 'RECEIPT',
        transactionId: transactionId ?? null,
        // A stale upload must not bring the bar back after cancelPick() reset it.
        onProgress: (percent) => {
          if (pick === pickRef.current) progress.onProgress(percent)
        },
      })
      // Stale (explorerOnly flip / tab switch / clear / unmount mid-upload):
      // the newer state wins. The uploaded document stays an orphan.
      if (pick !== pickRef.current) {
        revokeBlobUrl(localPreview)
        return
      }
      progress.success()
      refocusRef.current = hadFocus
      // Revoke the local blob — we'll use the presigned URL going forward
      // (downloadQuery is enabled for state.documentId on next render).
      revokeBlobUrl(localPreview)
      const uploaded: ReceiptState = {
        mode: 'file',
        documentId: doc.id,
        externalUrl: '',
        fileName: doc.originalName ?? doc.name,
        previewUrl: null, // will be populated via downloadQuery → useEffect
        mimeType: doc.mimeType,
        lastUrl: picked.lastUrl,
      }
      // Settled, still owned: a parent that replaces it resets the status to idle (#1391).
      ownStateRef.current = uploaded
      onChange(uploaded)
    } catch (err) {
      // useUploadDocument shows a toast; the form gets back what it held before
      // the pick, so a failed file does not block the save. There is no file left
      // to retry IN PLACE, so no `onRetry` is wired into the progress display;
      // the 'error' phase stays visible (in the empty picker, or under the file
      // that is back) until the user picks a new file, which calls
      // `progress.prepare()` and clears it.
      // COPY-H-fin-3: never the raw `.message` of an unknown error — the
      // same status-based resolver the rest of finance uses.
      if (pick !== pickRef.current) {
        revokeBlobUrl(localPreview)
        return
      }
      refocusRef.current = hadFocus
      progress.error(getApiErrorMessage(err, t`Не вдалося завантажити чек`))
      revokeBlobUrl(localPreview)
      // Settled, still owned: the error stays until the parent replaces this state.
      emit({ ...prior })
    }
  }

  const replacesStored = !!storedDocumentId && state.documentId !== storedDocumentId

  function clearFile() {
    cancelPick()
    if (state.previewUrl && state.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(state.previewUrl)
    }
    // The pressed button goes with this render, and the focus would fall to the dialog.
    flushSync(() =>
      onChange({
        ...(replacesStored
          ? receiptStateFromDocument(storedDocumentId)
          : { ...emptyReceiptState(), clearedDocumentId: state.documentId }),
        lastUrl: state.lastUrl,
      }),
    )
    fileAreaRef.current!.querySelector('button')!.focus()
  }

  // Busy covers the preview decode too, so a second pick cannot race the first.
  const uploading = uploadMutation.isPending || preparing
  // Stryker disable next-line StringLiteral: the hold reason is only the description of a private Symbol in reload-guard.ts, never read back, so no test can observe it.
  useReloadGuard(uploading, 'upload')
  // No deps: the state of an ended pick and the end of `uploading` come in separate renders.
  useEffect(() => {
    if (uploading || !refocusRef.current) return
    refocusRef.current = false
    const area = fileAreaRef.current!
    // Lost focus is on the body or on the dialog around the field. Anything else is the user's choice.
    // Stryker disable next-line OptionalChaining: equivalent — `activeElement` is null only in a document without a body
    if (!document.activeElement?.contains(area)) return
    area.querySelector<HTMLButtonElement>('button:last-of-type')!.focus()
  })
  // A submit pressed while the file is on its way: "attach a receipt" is wrong with the name on
  // screen. Held until the upload ends, because the form drops its error when the preview arrives.
  // Stryker disable next-line BooleanLiteral: equivalent — nothing uploads at mount, so the first render sets it to false
  const [refusedWhileUploading, setRefusedWhileUploading] = useState(false)
  const refused = uploading && !!state.fileName && (!!error || refusedWhileUploading)
  if (refused !== refusedWhileUploading) setRefusedWhileUploading(refused)
  const shownError = refused
    ? t`Файл ще завантажується. Дочекайтеся завершення і спробуйте ще раз`
    : (error ?? link.error)
  const shownNote = !shownError && progress.state.phase !== 'error' ? note : undefined
  const messageRef = shownError || shownNote ? messageId : undefined
  // Read only inside the file-mode branch below.
  const hasFile = state.documentId || state.previewUrl || state.fileName
  // An untyped file (iOS Files / iCloud) may be an image; a preview the
  // browser cannot render falls back to the document block via `onError`.
  const [failedPreview, setFailedPreview] = useState<string | null>(null)
  const showImage =
    !!state.previewUrl &&
    state.previewUrl !== failedPreview &&
    (state.mimeType === '' || state.mimeType.startsWith('image/'))

  return (
    <div className="space-y-2">
      <Label id={labelId} className="text-xs text-muted-foreground">
        {resolvedLabel}
      </Label>

      {/* Tab toggle — sliding pill. Hidden entirely in explorerOnly mode: a
          single remaining tab in a 2-way toggle reads as broken, so the
          whole toggle disappears and only the url-input below renders. */}
      {!urlOnly && (
        <div
          role="group"
          aria-labelledby={labelId}
          className="relative flex rounded-md border border-border bg-muted/20 text-xs lg:h-8 p-0.5 overflow-hidden"
          data-testid="receipt-input-modes"
        >
          {/* Pill: always 50% wide, slides via x transform — no size glitch */}
          <m.div
            className="absolute top-0.5 bottom-0.5 w-[calc(50%-1px)] rounded-[5px] bg-primary/15 border border-primary/30 pointer-events-none"
            animate={{ x: state.mode === 'file' ? 0 : '100%' }}
            transition={{ type: 'spring', stiffness: 500, damping: 40, mass: 0.8 }}
          />
          {(['file', 'url'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => {
                // A press on the open tab is not a switch.
                if (mode === state.mode) return
                if (mode === 'file') switchToFile()
                else switchToUrl()
              }}
              disabled={uploading}
              aria-pressed={mode === state.mode}
              data-testid={`receipt-input-mode-${mode}`}
              className={cn(
                'relative flex-1 flex max-lg:min-h-11 items-center justify-center gap-1.5 z-10 rounded-[5px] transition-colors duration-150',
                FOCUS_RING,
                state.mode === mode
                  ? 'text-primary font-medium'
                  : 'text-muted-foreground hover:text-foreground',
                uploading && 'opacity-50 cursor-not-allowed',
              )}
            >
              {mode === 'file' ? (
                <Paperclip className="h-3 w-3" />
              ) : (
                <LinkIcon className="h-3 w-3" />
              )}
              {mode === 'file' ? t`Файл` : t`Посилання`}
            </button>
          ))}
        </div>
      )}

      {/* File mode */}
      {!urlOnly && state.mode === 'file' && (
        <div ref={fileAreaRef}>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,application/pdf"
            data-testid="receipt-input-file"
            disabled={uploading}
            className="hidden"
            onChange={(e) => {
              void handleFileChange(e)
            }}
          />
          {hasFile ? (
            // The minimum height keeps the two corner buttons apart on a low picture or a one-line file.
            <div className="relative lg:min-h-16 rounded-lg border border-border overflow-hidden bg-muted/20">
              {showImage ? (
                <img
                  src={state.previewUrl ?? undefined}
                  onError={() => setFailedPreview(state.previewUrl)}
                  alt={t`Прев’ю чека`}
                  className="w-full max-h-40 object-contain"
                />
              ) : state.mimeType === 'application/pdf' ? (
                <div className="flex items-center gap-3 px-3 py-3 lg:pr-20">
                  <FileText className="h-8 w-8 text-muted-foreground shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate">
                      {state.fileName || t`Документ`}
                    </div>
                    <div className="text-xs text-muted-foreground">{t`PDF-документ`}</div>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-3 px-3 py-3 lg:pr-20">
                  <FileImage className="h-8 w-8 text-muted-foreground shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate">
                      {state.fileName || t`Документ`}
                    </div>
                    {/* Only an uploaded document is "uploaded": a pick still in
                        flight (or one whose preview broke) shows just its name. */}
                    {state.documentId && (
                      <div className="text-xs text-muted-foreground">{t`Файл завантажено`}</div>
                    )}
                  </div>
                </div>
              )}
              {uploading && (
                <div className="absolute inset-0 bg-background/70 flex items-center justify-center">
                  <UploadProgress
                    state={progress.state}
                    size="sm"
                    testId="receipt-input-progress"
                  />
                </div>
              )}
              {!uploading && (
                <div className="max-lg:flex max-lg:justify-end max-lg:gap-2 max-lg:p-1.5">
                  {(removable || state.documentId !== storedDocumentId) && (
                    <button
                      type="button"
                      onClick={clearFile}
                      className={cn(
                        'flex size-11 items-center justify-center lg:size-6 lg:absolute lg:top-1.5 lg:right-1.5 rounded-full bg-background/80 border border-border p-0.5 text-muted-foreground hover:text-foreground transition-colors',
                        FOCUS_RING,
                      )}
                      aria-label={replacesStored ? t`Скасувати заміну файлу` : t`Видалити файл`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className={cn(
                      'min-h-11 max-lg:min-w-11 lg:min-h-6 lg:absolute lg:bottom-1.5 lg:right-1.5 rounded-md bg-background/80 border border-border px-2 py-0.5 text-[10px] max-lg:text-xs text-muted-foreground hover:text-foreground transition-colors',
                      FOCUS_RING,
                    )}
                  >
                    {t`Замінити`}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              // A button must not carry `aria-invalid`: this mark is for `focusFirstInvalid`.
              data-invalid-field={!!shownError || undefined}
              aria-describedby={messageRef}
              className={cn(
                'w-full rounded-lg border border-dashed border-border px-4 py-5 flex flex-col items-center gap-2 text-muted-foreground hover:border-primary/40 hover:bg-primary/3 transition-colors',
                FOCUS_RING,
                shownError && 'border-destructive',
                uploading && 'opacity-50 cursor-not-allowed',
              )}
            >
              {progress.state.phase === 'idle' ? (
                <div className="flex gap-2">
                  <FileImage className="h-5 w-5 opacity-60" />
                  <FileText className="h-5 w-5 opacity-60" />
                </div>
              ) : (
                <UploadProgress
                  state={progress.state}
                  size="sm"
                  testId="receipt-input-progress-idle"
                />
              )}
              {progress.state.phase === 'idle' && (
                <div className="text-center">
                  <div className="text-xs font-medium text-foreground/70">
                    {t`Натисніть, щоб вибрати файл`}
                  </div>
                  <div className="text-[10px] mt-0.5">{t`JPG, PNG, PDF — до 10 МБ`}</div>
                </div>
              )}
            </button>
          )}
          {hasFile && progress.state.phase === 'error' && (
            <UploadProgress
              state={progress.state}
              size="sm"
              testId="receipt-input-progress"
              className="mt-1.5 text-xs text-destructive"
            />
          )}
        </div>
      )}

      {/* URL mode — also the ONLY mode rendered when explorerOnly is set,
          regardless of state.mode (the effect above normalizes state.mode to
          'url' as soon as explorerOnly flips true, but we don't gate the
          render on that timing — explorerOnly alone is enough to show it). */}
      {(urlOnly || state.mode === 'url') && (
        <div>
          <Input
            type="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={state.externalUrl}
            onChange={(e) => {
              // A pasted link often has a space around it, and a url field keeps that space.
              const externalUrl = e.target.value.trim()
              typedRef.current = externalUrl
              onChange({ ...state, mode: 'url', externalUrl })
            }}
            onBlur={() => {
              if (typedRef.current === state.externalUrl) link.check()
            }}
            aria-invalid={!!shownError}
            aria-describedby={messageRef}
            placeholder={explorerOnly ? 'https://etherscan.io/tx/0x...' : 'https://...'}
            className={cn('max-lg:min-h-11 text-sm', shownError && 'border-destructive')}
            data-testid="receipt-input-url-field"
          />
          {explorerOnly && (
            <p
              className="text-[11px] text-muted-foreground mt-1"
              data-testid="receipt-input-explorer-hint"
            >
              {t`Посилання на blockchain-explorer (etherscan.io, tronscan.org, bscscan.com та ін.)`}
            </p>
          )}
        </div>
      )}
      {shownError && (
        <p
          id={messageId}
          data-receipt-error
          role="alert"
          className="scroll-my-3 text-[11px] text-destructive"
          data-testid={errorTestId}
        >
          {shownError}
        </p>
      )}
      {shownNote && (
        <p id={messageId} role="status" className="text-[11px] text-muted-foreground">
          {shownNote}
        </p>
      )}
    </div>
  )
}
