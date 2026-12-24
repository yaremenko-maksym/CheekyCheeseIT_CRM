import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import type { Document, PresignedDownload } from '@crm/shared'
import { getDocumentDisplayName } from '@/components/documents/document-display-name'
import { fetchContractPdfBlob } from '@/components/user-profile/contract/useEmployeeContract'
import { documentUrlQueryKey, presignStaleTime } from '@/hooks/use-documents'
import { api } from '@/lib/axios'
import { getApiErrorMessage } from '@/lib/axios-utils'

/** The browser reads a blob link after the click returns, so the link lives a little longer. */
const REVOKE_AFTER_MS = 60_000

/** Saves a file that is already in the page. */
export function saveFile(url: string, name: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
}

/** «Завантажити» of a document: a stored file by its signed link, a virtual contract as a blob. */
export function useDocumentDownload(): (doc: Document) => Promise<void> {
  const client = useQueryClient()
  const { t, i18n } = useLingui()
  return async (doc) => {
    try {
      if (doc.source === 'employee_contract') {
        const { blobUrl, revoke } = await fetchContractPdfBlob(doc.ownerId)
        saveFile(blobUrl, getDocumentDisplayName(i18n, doc))
        setTimeout(revoke, REVOKE_AFTER_MS)
        return
      }
      const { url } = await client.fetchQuery<PresignedDownload>({
        queryKey: documentUrlQueryKey(doc.id),
        queryFn: async () =>
          (await api.get<PresignedDownload>(`/documents/${doc.id}/download`)).data,
        staleTime: presignStaleTime,
      })
      window.open(url, '_blank', 'noopener,noreferrer')
    } catch (error) {
      const fallback = t`Не вдалося завантажити файл. Спробуйте ще раз`
      toast.error(getApiErrorMessage(error, fallback) || fallback)
    }
  }
}
