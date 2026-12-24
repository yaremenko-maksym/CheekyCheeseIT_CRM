import { useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { Document } from '@crm/shared'
import { fetchContractPdfBlob } from '@/components/user-profile/contract/useEmployeeContract'
import { documentUrlQuery } from './use-documents'

export function saveBlobUrl(blobUrl: string, fileName: string) {
  const a = document.createElement('a')
  a.href = blobUrl
  a.download = fileName
  document.body.append(a)
  a.click()
  a.remove()
}

/**
 * The "Download" action of a document. An employee contract is listed under the contract's own id,
 * which `/documents/:id` does not know, so its PDF comes from the contract endpoint of its owner.
 * A download belongs to the document it was started for, also when the details show another one by
 * then. While `isDownloading` a call does nothing. Show it as `aria-disabled`: a browser drops the
 * focus of a `disabled` button to <body>.
 */
export function useDocumentDownload(doc: Document | null, fileName: string) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [runningId, setRunningId] = useState<string | null>(null)
  // The state reaches the next click only after a render.
  const running = useRef<string | null>(null)

  async function download() {
    if (!doc || running.current === doc.id) return
    running.current = doc.id
    setRunningId(doc.id)
    try {
      if (doc.source === 'employee_contract') {
        const { blobUrl, revoke } = await fetchContractPdfBlob(doc.ownerId)
        saveBlobUrl(blobUrl, fileName)
        // The browser needs the URL until the download has started.
        setTimeout(revoke, 1000)
      } else {
        const { url } = await queryClient.fetchQuery({ ...documentUrlQuery(doc.id), staleTime: 0 })
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    } catch {
      toast.error(t`Файл не завантажено. Спробуйте ще раз`)
    }
    if (running.current !== doc.id) return
    running.current = null
    setRunningId(null)
  }

  return { download, isDownloading: doc !== null && runningId === doc.id }
}
