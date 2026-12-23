import type { QueryClient } from '@tanstack/react-query'
import { uploadDocument } from '@/hooks/use-documents'
import { dismissUpload, enqueueUpload } from '@/lib/upload-queue'
import { OfflineWriteError, classifyWriteError } from '../../../row-writes'
import { emptyReceiptState, type ReceiptState } from '../../ReceiptInput'

type Outcome = { documentId: string } | { error: unknown }

/**
 * What became of the upload of a file. It is read by the file, not told to a form: the form that
 * picked it may be closed by then, with the file kept in its draft.
 */
const outcomes = new WeakMap<File, Outcome>()
const requests = new WeakMap<File, AbortController>()

/** Sends the file at once, through the upload queue, and returns the receipt it is part of. */
export function startReceiptUpload(
  file: File,
  qc: QueryClient,
  transactionId?: string,
): ReceiptState {
  const request = new AbortController()
  requests.set(file, request)
  const { id } = enqueueUpload(file.name, async (onProgress) => {
    try {
      if (!navigator.onLine) throw new OfflineWriteError()
      const { signal } = request
      const doc = await uploadDocument({
        file,
        category: 'RECEIPT',
        onProgress,
        signal,
        ...(transactionId && { transactionId }),
      })
      outcomes.set(file, { documentId: doc.id })
    } catch (error) {
      outcomes.set(file, { error })
      throw error
    }
    void qc.invalidateQueries({ queryKey: ['documents'] })
  })
  return {
    ...emptyReceiptState(),
    fileName: file.name,
    mimeType: file.type,
    file,
    uploadId: id,
  }
}

/** The receipt left its form (replaced, removed, form discarded): nothing of it is sent any more. */
export function dropReceiptUpload({ file, uploadId }: ReceiptState): void {
  // Stryker disable next-line ConditionalExpression,OptionalChaining: equivalent, every file was sent from here, and no file has no request.
  if (file) requests.get(file)?.abort()
  // Stryker disable next-line ConditionalExpression: equivalent, the queue has no upload without an id.
  if (uploadId) dismissUpload(uploadId)
}

/** The receipt with the document its upload has made, once there is one. */
export function withUploadedDocument(receipt: ReceiptState): ReceiptState {
  const outcome = receipt.file && outcomes.get(receipt.file)
  return outcome && 'documentId' in outcome
    ? { ...receipt, documentId: outcome.documentId }
    : receipt
}

export type UploadFailure = { kind: 'offline' | 'unknown' } | { kind: 'refused'; error: unknown }

/** Why there is no document. Without an answer the server may have stored one: that is no refusal. */
export function uploadFailure({ file }: ReceiptState): UploadFailure {
  const outcome = file && outcomes.get(file)
  if (!outcome || !('error' in outcome)) return { kind: 'unknown' }
  const { error } = outcome
  if (error instanceof OfflineWriteError) return { kind: 'offline' }
  return classifyWriteError(error) === 'unknown' ? { kind: 'unknown' } : { kind: 'refused', error }
}
