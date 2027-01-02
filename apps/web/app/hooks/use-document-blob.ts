/**
 * useDocumentBlob: a single fetch presigned URL → Blob → blobURL.
 *
 * Loads a PDF (or any file) ONCE when the dialog opens:
 *   1. Requests a presigned URL through useDocumentDownloadUrl. The link stays fresh until 60s
 *      before it expires (`presignStaleTime`): it lives 30m for sensitive categories, 24h for others.
 *   2. Fetches presigned URL → Blob with window.fetch (CORS). The SW does not cache `no-store`
 *      responses, which sensitive documents are.
 *   3. Creates an ObjectURL and returns it.
 *   4. Revokes it when the dialog closes or the document changes (no memory leaks).
 *
 * The download button uses the same blobURL → 0 repeated requests to S3.
 *
 * In-flight sharing: blobUrl/isLoading/error are single inside the component, so
 * every consumer (preview + download button) reads the shared state.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useDocumentDownloadUrl } from './use-documents'
import { useRetryWhenOnline } from './use-retry-when-online'

export interface UseDocumentBlobResult {
  /** ObjectURL ready for <iframe src> and <a href download>. */
  blobUrl: string | null
  isLoading: boolean
  hasError: boolean
  /** File name for the download="" attribute */
  filename: string
}

/**
 * @param docId    document id (null/undefined = disabled)
 * @param open     load only while the dialog is open
 * @param originalName original file name (for the download attribute)
 */
export function useDocumentBlob(
  docId: string | undefined | null,
  open: boolean,
  originalName: string,
): UseDocumentBlobResult {
  const [loaded, setLoaded] = useState<{ id: string; url: string } | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [failedId, setFailedId] = useState<string | null>(null)

  // Keep the revoke so it can be called on a document change or on close.
  const revokeRef = useRef<(() => void) | null>(null)
  // Abort controller for the in-flight fetch: aborted if the component unmounts.
  const abortRef = useRef<AbortController | null>(null)
  // The docId whose blob is already loaded, so it is not fetched again.
  const loadedForRef = useRef<string | null>(null)

  // Presigned URL: asked for again only when less than 60s of its life is left.
  const urlQuery = useDocumentDownloadUrl(docId ?? undefined, {
    enabled: open && Boolean(docId),
  })

  const presignedUrl = urlQuery.data?.url ?? null
  const attempt = useRetryWhenOnline(failedId !== null)

  const revokeCurrent = useCallback(() => {
    revokeRef.current?.()
    revokeRef.current = null
  }, [])

  const release = useCallback(
    () => {
      abortRef.current?.abort()
      revokeCurrent()
      loadedForRef.current = null
    },
    // Stryker disable next-line ArrayDeclaration: revokeCurrent is stable, so any constant list gives the same callback
    [revokeCurrent],
  )

  const fetchBlob = useCallback(
    async (url: string, id: string) => {
      // Abort the previous in-flight fetch
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setIsLoading(true)
      setFailedId(null)
      // Revoke the previous blob before a new load
      revokeCurrent()
      loadedForRef.current = null
      setLoaded(null)

      try {
        const response = await fetch(url, {
          signal: controller.signal,
          // CORS fetch to the presigned S3 URL: the local S3 stand (dev) is fine, prod needs a CORS bucket policy.
          mode: 'cors',
        })

        if (controller.signal.aborted) return

        if (!response.ok) {
          throw new Error(`Fetch failed: ${response.status}`)
        }

        const blob = await response.blob()
        if (controller.signal.aborted) return

        const objectUrl = URL.createObjectURL(blob)
        revokeRef.current = () => URL.revokeObjectURL(objectUrl)
        loadedForRef.current = id
        setLoaded({ id, url: objectUrl })
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') return
        if (controller.signal.aborted) return
        setFailedId(id)
      } finally {
        if (!controller.signal.aborted) {
          setIsLoading(false)
        }
      }
    },
    [revokeCurrent],
  )

  useEffect(() => {
    // Do not load while the dialog is closed or there is no presigned URL
    if (!open || !presignedUrl || !docId) {
      return
    }
    // Already loaded for this docId: do not restart. loadedForRef is set only
    // after a successful load. The `release` cleanup clears it, while `loaded` is reset
    // during render. Reading the ref keeps `loaded` out of deps, which saves an extra
    // effect run after the load (code-MED).
    if (loadedForRef.current === docId) {
      return
    }
    void fetchBlob(presignedUrl, docId)
  }, [open, presignedUrl, docId, fetchBlob, attempt])

  // Closed, or another document: reset the state during render, so no frame shows a file whose
  // ObjectURL the cleanup below revokes.
  const activeId = open ? (docId ?? null) : null
  const [stateForId, setStateForId] = useState(activeId)
  if (stateForId !== activeId) {
    setStateForId(activeId)
    setLoaded(null)
    setIsLoading(false)
    setFailedId(null)
  }

  // Runs on close, on a document change and on unmount, without waiting for the next link.
  // A layout effect: a load of the old document cannot finish between the reset and this abort.
  useLayoutEffect(() => release, [activeId, release])

  return {
    // Until the file of another document has loaded, the previous one is not its file, nor is its error.
    blobUrl: loaded !== null && loaded.id === docId ? loaded.url : null,
    isLoading: isLoading || (open && Boolean(docId) && urlQuery.isLoading),
    // Not `isError`: a link that fails when it is asked for again leaves the loaded file on the screen.
    // Without a network the first request for the link only waits: say so, the preview is not empty.
    hasError:
      urlQuery.isLoadingError ||
      (urlQuery.isPending && urlQuery.isPaused) ||
      (failedId !== null && failedId === docId),
    filename: originalName,
  }
}
