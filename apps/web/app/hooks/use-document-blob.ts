/**
 * useDocumentBlob — единый fetch presigned URL → Blob → blobURL.
 *
 * Загружает PDF (или любой файл) ОДИН РАЗ при открытии диалога:
 *   1. Запрашивает presigned URL через useDocumentDownloadUrl (staleTime 4h).
 *   2. Fetch presigned URL → Blob через window.fetch (CORS, кешируется SW).
 *   3. Создаёт ObjectURL и возвращает его.
 *   4. Revoke при закрытии диалога / смене документа (нет утечек памяти).
 *
 * «Скачать» использует тот же blobURL → 0 повторных запросов к S3.
 *
 * Стратегия in-flight sharing: внутри компонента blobUrl/isLoading/error
 * одиночные, любой потребитель (превью + кнопка скачать) читает общий стейт.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDocumentDownloadUrl } from './use-documents'
import { useRetryWhenOnline } from './use-retry-when-online'

export interface UseDocumentBlobResult {
  /** ObjectURL готов для <iframe src> и <a href download>. */
  blobUrl: string | null
  isLoading: boolean
  hasError: boolean
  /** Имя файла для атрибута download="" */
  filename: string
}

/**
 * @param docId    — id документа (null/undefined = disabled)
 * @param open     — загружать только когда диалог открыт
 * @param originalName — оригинальное имя файла (для download-атрибута)
 */
export function useDocumentBlob(
  docId: string | undefined | null,
  open: boolean,
  originalName: string,
): UseDocumentBlobResult {
  const [loaded, setLoaded] = useState<{ id: string; url: string } | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [failedId, setFailedId] = useState<string | null>(null)

  // Храним revoke чтобы вызвать при смене дока или закрытии.
  const revokeRef = useRef<(() => void) | null>(null)
  // Abort controller для in-flight fetch — отменяем если компонент размонтируется.
  const abortRef = useRef<AbortController | null>(null)
  // Запомним для какого docId уже загружен blob — не перезапускаем повторно.
  const loadedForRef = useRef<string | null>(null)

  // Presigned URL (staleTime 4h — не делаем лишних запросов к API).
  const urlQuery = useDocumentDownloadUrl(docId ?? undefined, {
    enabled: open && Boolean(docId),
  })

  const presignedUrl = urlQuery.data?.url ?? null
  const attempt = useRetryWhenOnline(failedId !== null)

  const revokeCurrent = useCallback(() => {
    revokeRef.current?.()
    revokeRef.current = null
  }, [])

  const fetchBlob = useCallback(
    async (url: string, id: string) => {
      // Отменяем предыдущий in-flight
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setIsLoading(true)
      setFailedId(null)
      // Revoke предыдущий blob перед новой загрузкой
      revokeCurrent()
      loadedForRef.current = null
      setLoaded(null)

      try {
        const response = await fetch(url, {
          signal: controller.signal,
          // CORS fetch к presigned S3 URL — локальный S3-стенд (dev) ок, prod требует CORS bucket policy.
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
    // Не загружаем если диалог закрыт или нет presigned URL
    if (!open || !presignedUrl || !docId) {
      return
    }
    // Уже загружено для этого docId — не перезапускаем. loadedForRef
    // выставляется только после успешной загрузки и сбрасывается в reset-эффекте
    // вместе с blobUrl, поэтому проверять blobUrl !== null избыточно — и его
    // отсутствие в deps убирает лишний прогон эффекта после setBlobUrl (code-MED).
    if (loadedForRef.current === docId) {
      return
    }
    void fetchBlob(presignedUrl, docId)
  }, [open, presignedUrl, docId, fetchBlob, attempt])

  // Сброс при смене документа или закрытии
  useEffect(() => {
    if (!open || !docId) {
      abortRef.current?.abort()
      revokeCurrent()
      setLoaded(null)
      setIsLoading(false)
      setFailedId(null)
      loadedForRef.current = null
    }
  }, [open, docId, revokeCurrent])

  // Cleanup при размонтировании. abortRef/revokeRef стабильны между рендерами;
  // алиасим их в локальные const и кладём в deps, чтобы удовлетворить
  // react-hooks/exhaustive-deps БЕЗ пересоздания эффекта на каждый рендер —
  // teardown должен выполниться ровно один раз, при unmount (code-MED: readability).
  const abortRefStable = abortRef
  const revokeRefStable = revokeRef
  useEffect(() => {
    return () => {
      abortRefStable.current?.abort()
      revokeRefStable.current?.()
      revokeRefStable.current = null
    }
  }, [abortRefStable, revokeRefStable])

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
