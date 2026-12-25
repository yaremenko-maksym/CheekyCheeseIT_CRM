import { useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { vacancyApplicationResumeUrlSchema } from '@crm/shared'
import { useSameViewer } from '@/hooks/use-object-writer'
import { api } from '@/lib/axios'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { safeExternalHref } from './constants'

/**
 * Downloads a resume by its presigned address, a new one for every press (it lives 10 minutes).
 *
 * `window.location.href`, not `window.open()`: a phone blocks a new window that opens after an
 * `await`. The address answers with `Content-Disposition: attachment`, so the page stays.
 */
export function useResumeDownload(vacancyId: string, applicationId: string) {
  const { t } = useLingui()
  const sameViewer = useSameViewer()
  const [busy, setBusy] = useState(false)
  const running = useRef(false)

  const download = async () => {
    if (running.current) return
    if (!navigator.onLine) {
      toast.error(t`Немає з’єднання. Файл не завантажено.`)
      return
    }
    running.current = true
    setBusy(true)
    try {
      const { data } = await api.get<unknown>(
        `/vacancies/${vacancyId}/applications/${applicationId}/resume-url`,
      )
      if (!sameViewer()) return
      const answer = vacancyApplicationResumeUrlSchema.safeParse(data)
      const href = answer.success ? safeExternalHref(answer.data.url) : null
      if (href) window.location.href = href
      else toast.error(t`Не вдалося завантажити резюме. Спробуйте ще раз.`)
    } catch (error) {
      if (!sameViewer()) return
      toast.error(getApiErrorMessage(error, t`Не вдалося завантажити резюме. Спробуйте ще раз.`))
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return { busy, download: () => void download() }
}
