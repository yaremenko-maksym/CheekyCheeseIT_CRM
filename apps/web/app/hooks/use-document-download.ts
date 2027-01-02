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
  // Stryker disable next-line ArrayDeclaration: only the id of a document is ever looked up here
  const [runningIds, setRunningIds] = useState<readonly string[]>([])
  // The state reaches the next click only after a render.
  // Stryker disable next-line ArrayDeclaration: only the id of a document is ever looked up here
  const running = useRef<readonly string[]>([])
  const setRunning = (ids: readonly string[]) => {
    running.current = ids
    setRunningIds(ids)
  }

  async function download() {
    if (!doc || running.current.includes(doc.id)) return
    setRunning([...running.current, doc.id])
    try {
      if (doc.source === 'employee_contract') {
        const { blobUrl, revoke } = await fetchContractPdfBlob(doc.ownerId)
        saveBlobUrl(blobUrl, fileName)
        // The browser needs the URL until the download has started.
        setTimeout(revoke, 1000)
      } else {
        const { queryKey, ...query } = documentUrlQuery(doc.id)
        const link = await queryClient.fetchQuery({
          ...query,
          // Its own key: it must not join the link request of the details, which waits offline.
          // Stryker disable next-line StringLiteral: any one more part keeps this key apart from the key of the details
          queryKey: [...queryKey, 'download'],
          staleTime: 0,
          // Offline it fails and says so at once; the default waits and opens the file much later.
          // Stryker disable next-line StringLiteral: any value but 'online' starts offline, and 'always' differs only between retries, which are off
          networkMode: 'always',
          // A retry waits while the tab is hidden, and the file would open when the user is back.
          retry: false,
        })
        // A preview that failed loads again with the new link.
        queryClient.setQueryData(queryKey, link)
        // A slow link outlives the click, and then the browser blocks a new tab. The result of
        // `window.open` cannot tell: with `noopener` it is null for an opened tab too. The link is an
        // attachment, so in this tab it saves the file and the page stays.
        if (navigator.userActivation?.isActive === false) saveBlobUrl(link.url, fileName)
        else window.open(link.url, '_blank', 'noopener,noreferrer')
      }
    } catch {
      toast.error(t`Файл не завантажено. Спробуйте ще раз`)
    }
    setRunning(running.current.filter((id) => id !== doc.id))
  }

  return { download, isDownloading: doc !== null && runningIds.includes(doc.id) }
}
