/**
 * TanStack Query hooks for the PHASE 6 Documents module.
 *
 * Two-tier caching strategy (lives entirely on the client — backend stays
 * stateless aside from S3 presign):
 *   - list query                 staleTime  5 min          gcTime 30 min
 *   - presigned download URL     staleTime  DYNAMIC         gcTime 24 h
 *
 * task-file-storage-hardening §7: the presigned-URL staleTime used to be a
 * flat 4h, which silently assumed every category shared the API's 24h
 * DEFAULT presign TTL. Sensitive categories (CONTRACT/RECEIPT/INVOICE/
 * RESUME/SCAN) actually presign for only 30 minutes server-side
 * (`SENSITIVE_PRESIGN_TTL_SEC` in `apps/api/src/documents/s3.service.ts`) —
 * a cached URL for one of those sat "fresh" in TanStack Query for over 3.5
 * hours PAST its real S3 expiry, and the next click just failed with "не
 * удалось загрузить" instead of transparently refetching. `presignStaleTime`
 * below derives the actual staleTime from the response's own `expiresAt`
 * field (present on every `PresignedDownload`), so it's correct for BOTH
 * the 30-min sensitive TTL and the 24h default without the client needing
 * to know the category at all.
 */
import {
  queryOptions,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import type { AxiosProgressEvent } from 'axios'
import type {
  Document,
  DocumentCategory,
  DocumentListFilters,
  PresignedDownload,
} from '@crm/shared'
import { api } from '@/lib/axios'
import { getApiErrorCode, getApiErrorMessage, hasNoAnswer } from '@/lib/axios-utils'
import { returnFocusFrom } from '@/hooks/use-return-focus'

// ---------------------------------------------------------------------------
// Caching constants — exported for tests / docs assertions
// ---------------------------------------------------------------------------

export const DOCUMENT_LIST_STALE_MS = 5 * 60 * 1000
export const DOCUMENT_LIST_GC_MS = 30 * 60 * 1000

/** Garbage-collection window for presigned-URL query cache entries — unrelated to staleTime, see `presignStaleTime`. */
export const DOCUMENT_URL_GC_MS = 24 * 60 * 60 * 1000

/**
 * Safety margin subtracted from the raw `expiresAt - now` delta — a request
 * that kicks off just before the computed staleTime flips to "stale" should
 * still have time to complete against a URL that hasn't actually 403'd yet.
 */
const PRESIGN_STALE_SAFETY_MARGIN_MS = 60 * 1000

/**
 * Dynamic `staleTime` for any query returning a `{ url, expiresAt }` shape
 * (or `null`, for the thumbnail hook's "no thumbnail" case). TanStack Query
 * v5 accepts a function `(query) => number` for `staleTime` — see
 * `resolveStaleTime` in `@tanstack/query-core`. Returns `0` (always stale →
 * refetch) when there's no cached data yet or no `expiresAt` to derive from,
 * which is always a safe default (a refetch is never wrong, just possibly
 * redundant).
 */
export function presignStaleTime<TData extends PresignedDownload | null>(
  query: Query<TData, Error, TData>,
): number {
  const data = query.state.data
  if (!data?.expiresAt) return 0
  const remaining = new Date(data.expiresAt).getTime() - Date.now() - PRESIGN_STALE_SAFETY_MARGIN_MS
  return Math.max(0, remaining)
}

/** The link can still be opened, with the same margin as `presignStaleTime`. */
export function isPresignFresh(expiresAt: string): boolean {
  return new Date(expiresAt).getTime() - Date.now() > PRESIGN_STALE_SAFETY_MARGIN_MS
}

// ---------------------------------------------------------------------------
// Query: list
// ---------------------------------------------------------------------------

/**
 * Stable query key for the documents list. Filters are spread shallowly so
 * referential equality of empty filters doesn't cause spurious refetches.
 */
export function documentsQueryKey(filters: DocumentListFilters) {
  return [
    'documents',
    {
      category: filters.category ?? null,
      ownerId: filters.ownerId ?? null,
      projectId: filters.projectId ?? null,
      includeDeleted: filters.includeDeleted ?? false,
    },
  ] as const
}

export function useDocuments(
  filters: DocumentListFilters,
  options?: { enabled?: boolean },
): UseQueryResult<Document[], Error> {
  return useQuery<Document[], Error>({
    queryKey: documentsQueryKey(filters),
    queryFn: async () => {
      const params: Record<string, string> = {}
      if (filters.category) params['category'] = filters.category
      if (filters.ownerId) params['ownerId'] = filters.ownerId
      if (filters.projectId) params['projectId'] = filters.projectId
      if (filters.includeDeleted) params['includeDeleted'] = 'true'

      const res = await api.get<Document[]>('/documents', { params })
      return res.data
    },
    staleTime: DOCUMENT_LIST_STALE_MS,
    gcTime: DOCUMENT_LIST_GC_MS,
    enabled: options?.enabled ?? true,
  })
}

// ---------------------------------------------------------------------------
// Query: presigned download URL
// ---------------------------------------------------------------------------

export function documentUrlQueryKey(docId: string) {
  return ['document-url', docId] as const
}

export function documentThumbnailUrlQueryKey(docId: string) {
  return ['document-thumb-url', docId] as const
}

export function documentUrlQuery(docId: string) {
  return queryOptions<PresignedDownload, Error>({
    queryKey: documentUrlQueryKey(docId),
    queryFn: async () => {
      const res = await api.get<PresignedDownload>(`/documents/${docId}/download`)
      return res.data
    },
    staleTime: presignStaleTime,
    gcTime: DOCUMENT_URL_GC_MS,
    retry: 1,
  })
}

export function useDocumentDownloadUrl(
  docId: string | undefined,
  options?: { enabled?: boolean },
): UseQueryResult<PresignedDownload, Error> {
  return useQuery({
    ...documentUrlQuery(docId ?? ''),
    enabled: Boolean(docId) && (options?.enabled ?? true),
  })
}

// ---------------------------------------------------------------------------
// Query: inline preview URL (Content-Disposition: inline — for <iframe> embed)
// ---------------------------------------------------------------------------

/** Stable query key for the presigned inline-preview URL. */
export function documentPreviewUrlQueryKey(docId: string) {
  return ['document-preview-url', docId] as const
}

/** For the hook below and for a caller that needs a valid link at the moment of a press. */
export function documentPreviewUrlOptions(docId: string) {
  return queryOptions<PresignedDownload, Error>({
    queryKey: documentPreviewUrlQueryKey(docId),
    queryFn: async () => {
      const res = await api.get<PresignedDownload>(`/documents/${docId}/preview`)
      return res.data
    },
    staleTime: presignStaleTime,
  })
}

/**
 * Returns a presigned URL with `Content-Disposition: inline` so the browser
 * renders the document inside an <iframe> instead of opening a Save dialog.
 * Use this hook wherever a PDF is embedded for in-app viewing (e.g. the
 * invoice detail preview panel). For the explicit "Download" button use
 * `useDocumentDownloadUrl` which returns an `attachment`-disposition URL.
 */
export function useDocumentPreviewUrl(
  docId: string | undefined,
  options?: { enabled?: boolean },
): UseQueryResult<PresignedDownload, Error> {
  return useQuery<PresignedDownload, Error>({
    // Stryker disable next-line StringLiteral: without an id the query is off, so its address is never asked
    ...documentPreviewUrlOptions(docId ?? ''),
    gcTime: DOCUMENT_URL_GC_MS,
    enabled: Boolean(docId) && (options?.enabled ?? true),
    retry: 1,
  })
}

/**
 * Presigned URL for the 256x256 JPEG thumbnail.
 *
 * Returns `null` (not undefined) when the document has no thumbnail —
 * e.g. PDFs / legacy rows — which the UI uses to fall back to a
 * category icon. Treated as a regular query (not a mutation) so
 * thumbnails benefit from the same dynamic `presignStaleTime` caching as
 * the full download URL and stay snappy across tab switches.
 */
export function useDocumentThumbnailUrl(
  docId: string | undefined,
  options?: { enabled?: boolean },
): UseQueryResult<PresignedDownload | null, Error> {
  return useQuery<PresignedDownload | null, Error>({
    queryKey: documentThumbnailUrlQueryKey(docId ?? ''),
    queryFn: async () => {
      const res = await api.get<PresignedDownload | null>(
        `/documents/${docId}/thumbnail`,
      )
      return res.data
    },
    staleTime: presignStaleTime,
    gcTime: DOCUMENT_URL_GC_MS,
    enabled: Boolean(docId) && (options?.enabled ?? true),
    retry: 1,
  })
}

// ---------------------------------------------------------------------------
// Writes without a connection
// ---------------------------------------------------------------------------

/** Pressed offline: nothing has been sent, and nothing will be by itself. */
class Offline extends Error {}

/**
 * Every write below runs with `networkMode: 'always'` and calls this first. By default the library
 * parks an offline write and sends it by itself after a reconnect, maybe much later.
 */
function useAssertOnline(): () => void {
  const { t } = useLingui()
  return () => {
    if (!navigator.onLine)
      throw new Offline(
        t`Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться`,
      )
  }
}

// ---------------------------------------------------------------------------
// Mutation: upload
// ---------------------------------------------------------------------------

export interface UploadDocumentInput {
  file: File
  category: DocumentCategory
  projectId?: string | null
  ownerId?: string | null
  /** The cash row a RECEIPT is for; a MANAGER's receipt upload is gated on it (D-RECEIPT). */
  transactionId?: string | null
  /** Optional progress callback — receives 0..100 integer. */
  onProgress?: (percent: number) => void
}

export function useUploadDocument(): UseMutationResult<
  Document,
  Error,
  UploadDocumentInput
> {
  const qc = useQueryClient()
  const { t } = useLingui()
  const assertOnline = useAssertOnline()
  return useMutation<Document, Error, UploadDocumentInput>({
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async ({ file, category, projectId, ownerId, transactionId, onProgress }) => {
      assertOnline()
      const form = new FormData()
      form.append('file', file, file.name)
      form.append('category', category)
      if (projectId) form.append('projectId', projectId)
      if (ownerId) form.append('ownerId', ownerId)
      if (transactionId) form.append('transactionId', transactionId)

      // The request starts now: 0% moves the caller off «Підготовка файлу»
      // (nothing sent yet) before the first XHR progress event, if one comes.
      onProgress?.(0)
      const res = await api.post<Document>('/documents', form, {
        // Let axios set the multipart boundary automatically.
        headers: { 'Content-Type': undefined as unknown as string },
        onUploadProgress: (event: AxiosProgressEvent) => {
          if (!event.total || !onProgress) return
          const percent = Math.min(
            100,
            Math.round((event.loaded / event.total) * 100),
          )
          onProgress(percent)
        },
      })
      return res.data
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['documents'] })
      toast.success(t`Документ завантажено`)
    },
    onError: (e: Error) => {
      toast.error(getApiErrorMessage(e, t`Не вдалося завантажити документ. Спробуйте ще раз`))
    },
  })
}

// ---------------------------------------------------------------------------
// Delete, restore, hard delete: one write at a time per document
// ---------------------------------------------------------------------------

const DOCUMENT_WRITE_KEY = ['document-write'] as const

/** Ids of the documents whose delete, restore or hard delete has no answer yet. */
export function useDocumentWrites(): string[] {
  return useMutationState({
    filters: { mutationKey: DOCUMENT_WRITE_KEY, status: 'pending' },
    select: (mutation) => mutation.state.variables as string,
  })
}

/** The same, read at the moment of a press: a second press may come before the next render. */
export function isDocumentWriting(client: QueryClient, id: string): boolean {
  return (
    client.isMutating({
      mutationKey: DOCUMENT_WRITE_KEY,
      predicate: (mutation) => mutation.state.variables === id,
    }) > 0
  )
}

/** A refusal is told as it is; a write without an answer sends the person to the list. */
function useWriteFailure(): (error: Error, refused: string) => void {
  const qc = useQueryClient()
  const { t } = useLingui()
  return (error, refused) => {
    // This 503 does answer: the API kept the document because the file storage did not respond.
    const kept = getApiErrorCode(error) === 'DOCUMENT_DELETE_STORAGE_FAILED'
    if (error instanceof Offline || kept || !hasNoAnswer(error)) {
      toast.error(getApiErrorMessage(error, refused))
      return
    }
    void qc.invalidateQueries({ queryKey: ['documents'] })
    toast.warning(t`Невідомо, чи зміну збережено. Перевірте документ у списку`)
  }
}

// ---------------------------------------------------------------------------
// Mutation: soft delete
// ---------------------------------------------------------------------------

/** `onDeleted` replaces the success toast: a caller that offers «Скасувати» says it itself. */
export function useDeleteDocument(
  onDeleted?: (id: string) => void,
): UseMutationResult<void, Error, string> {
  const qc = useQueryClient()
  const { t } = useLingui()
  const onFailure = useWriteFailure()
  const assertOnline = useAssertOnline()
  return useMutation<void, Error, string>({
    mutationKey: DOCUMENT_WRITE_KEY,
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async (id: string) => {
      assertOnline()
      await api.delete(`/documents/${id}`)
    },
    onSuccess: (_data, id) => {
      void qc.invalidateQueries({ queryKey: ['documents'] })
      if (onDeleted) onDeleted(id)
      else toast.success(t`Документ перенесено в архів`)
    },
    onError: (e: Error) => onFailure(e, t`Не вдалося видалити документ. Спробуйте ще раз`),
  })
}

// ---------------------------------------------------------------------------
// Mutation: restore
// ---------------------------------------------------------------------------

export function useRestoreDocument(): UseMutationResult<Document, Error, string, HTMLElement> {
  const qc = useQueryClient()
  const { t } = useLingui()
  const onFailure = useWriteFailure()
  const assertOnline = useAssertOnline()
  return useMutation<Document, Error, string, HTMLElement>({
    mutationKey: DOCUMENT_WRITE_KEY,
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async (id: string) => {
      assertOnline()
      const res = await api.post<Document>(`/documents/${id}/restore`)
      return res.data
    },
    // The button that was pressed: it goes away with the restore, and the focus with it.
    onMutate: () => document.activeElement as HTMLElement,
    onSuccess: (_doc, _id, opener) => {
      returnFocusFrom(opener)
      void qc.invalidateQueries({ queryKey: ['documents'] })
      toast.success(t`Документ відновлено`)
    },
    onError: (e: Error) => onFailure(e, t`Не вдалося відновити документ. Спробуйте ще раз`),
  })
}

// ---------------------------------------------------------------------------
// Mutation: hard delete (ADMIN)
// ---------------------------------------------------------------------------

export function useHardDeleteDocument(): UseMutationResult<void, Error, string> {
  const qc = useQueryClient()
  const { t } = useLingui()
  const onFailure = useWriteFailure()
  const assertOnline = useAssertOnline()
  return useMutation<void, Error, string>({
    mutationKey: DOCUMENT_WRITE_KEY,
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async (id: string) => {
      assertOnline()
      await api.delete(`/documents/${id}/hard`)
    },
    onSuccess: (_data, id) => {
      void qc.invalidateQueries({ queryKey: ['documents'] })
      // Drop the URL caches for this id — the S3 object is gone and any
      // cached presigned URL would 404. Use removeQueries to evict instead
      // of invalidating (no need to refetch a 404).
      qc.removeQueries({ queryKey: documentUrlQueryKey(id) })
      qc.removeQueries({ queryKey: documentThumbnailUrlQueryKey(id) })
      toast.success(t`Документ видалено остаточно`)
    },
    onError: (e: Error) => {
      // A transaction took the document after the list was loaded: the fresh list has no delete button.
      if (getApiErrorCode(e) === 'DOCUMENT_OWNED_BY_TRANSACTION') {
        void qc.invalidateQueries({ queryKey: ['documents'] })
      }
      onFailure(e, t`Не вдалося видалити документ. Спробуйте ще раз`)
    },
  })
}
