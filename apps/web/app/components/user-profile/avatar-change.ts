import { useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { OtherViewerError } from '@/components/users/user-dialog/useUserDialogMutations'
import { isStillSignedInAs } from '@/context/auth'
import { uploadDocument } from '@/hooks/use-documents'
import { api } from '@/lib/axios'
import { feedbackSession, snackbar } from '@/lib/undo-toast'
import { dismissFailedUploads, enqueueUpload } from '@/lib/upload-queue'

const SUBJECT = 'avatar'
/** The newest change of the own avatar: an older upload that ends later must not replace it. */
let latest = 0

/** Changes the own avatar: a picture goes through the upload queue, the default comes back at once. */
export function useAvatarChange(userId: string) {
  const qc = useQueryClient()
  const { t } = useLingui()

  const setAvatar = async (avatarDocumentId: string | null) => {
    // `me` is whoever the cookie names: another tab may have signed in someone else.
    if (!(await isStillSignedInAs(qc, userId))) throw new OtherViewerError()
    try {
      await api.patch('/users/me', { avatarDocumentId })
    } finally {
      // After a lost answer too: it may have been saved.
      void qc.invalidateQueries({ queryKey: ['user-profile', 'me'] })
      void qc.invalidateQueries({ queryKey: ['auth', 'me'] })
    }
  }

  const upload = (file: File): void => {
    const change = ++latest
    const session = feedbackSession()
    const isCurrent = () => change === latest && session === feedbackSession()
    let documentId: string | undefined
    enqueueUpload(
      t`Аватар профілю`,
      async (onProgress) => {
        if (!isCurrent()) return
        // Kept for a retry: the picture may have arrived and only the profile not.
        if (!documentId) {
          const input = { file, category: 'AVATAR' as const, ownerId: userId, onProgress }
          documentId = (await uploadDocument(input)).id
          void qc.invalidateQueries({ queryKey: ['documents'] })
        }
        if (!isCurrent()) return
        await setAvatar(documentId)
        snackbar({ message: msg`Аватар оновлено` })
      },
      SUBJECT,
    )
  }

  const reset = async (): Promise<void> => {
    latest++
    dismissFailedUploads(SUBJECT)
    await setAvatar(null)
    snackbar({ message: msg`Повернуто стандартний аватар` })
  }

  return { upload, reset }
}
