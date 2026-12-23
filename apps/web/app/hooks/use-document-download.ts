import { useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { Document } from '@crm/shared'
import { fetchContractPdfBlob } from '@/components/user-profile/contract/useEmployeeContract'
import { useDocumentDownloadUrl } from './use-documents'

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
 * While `isDownloading` a call does nothing. Show it as `aria-disabled`: a browser drops the focus
 * of a `disabled` button to <body>.
 */
export function useDocumentDownload(doc: Document | null, fileName: string) {
  const { t } = useLingui()
  const isContract = doc?.source === 'employee_contract'
  const urlQuery = useDocumentDownloadUrl(isContract ? undefined : doc?.id, { enabled: false })
  const [isFetchingContract, setIsFetchingContract] = useState(false)

  const isDownloading = isFetchingContract || urlQuery.isFetching

  async function download() {
    if (!doc || isDownloading) return
    try {
      if (isContract) {
        setIsFetchingContract(true)
        const { blobUrl, revoke } = await fetchContractPdfBlob(doc.ownerId)
        saveBlobUrl(blobUrl, fileName)
        // The browser needs the URL until the download has started.
        setTimeout(revoke, 1000)
      } else {
        const result = await urlQuery.refetch()
        if (!result.isSuccess) throw result.error
        window.open(result.data.url, '_blank', 'noopener,noreferrer')
      }
    } catch {
      toast.error(t`Файл не завантажено. Спробуйте ще раз`)
    }
    setIsFetchingContract(false)
  }

  return { download, isDownloading }
}
