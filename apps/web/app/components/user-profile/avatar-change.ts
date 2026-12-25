import { useQueryClient } from '@tanstack/react-query'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { OtherViewerError } from '@/components/users/user-dialog/useUserDialogMutations'
import { isStillSignedInAs } from '@/context/auth'
import { uploadDocument } from '@/hooks/use-documents'
import { api } from '@/lib/axios'
import { getApiErrorMessage, isUserSavedViewUnavailable } from '@/lib/axios-utils'
import { feedbackSession, snackbar } from '@/lib/undo-toast'
import { dismissFailedUploads, enqueueUpload } from '@/lib/upload-queue'

const SUBJECT = 'avatar'
/** The newest change of the own avatar: an older upload that ends later must not replace it. */
let latest = 0

/** Changes the own avatar: a picture goes through the upload queue, the default comes back at once. */
export function useAvatarChange(userId: string) {
  const qc = useQueryClient()
  const { t } = useLingui()

  /** Is this still the newest change, by the same account? */
  const begin = () => {
    // Stryker disable next-line UpdateOperator: equivalent, only the difference from the others is read
    const change = ++latest
    const session = feedbackSession()
    return () => change === latest && session === feedbackSession()
  }

  const setAvatar = async (
    avatarDocumentId: string | null,
    isCurrent: () => boolean,
    message: MessageDescriptor,
  ) => {
    // `me` is whoever the cookie names: another tab may have signed in someone else.
    if (!(await isStillSignedInAs(qc, userId))) throw new OtherViewerError()
    // Asked last: a newer change may have been saved while the session was checked.
    if (!isCurrent()) return
    try {
      await api.patch('/users/me', { avatarDocumentId })
    } catch (error) {
      if (!isUserSavedViewUnavailable(error)) throw error
      // Saved: nothing to retry, the refetch below shows it.
      if (isCurrent()) toast.error(getApiErrorMessage(error))
      return
    } finally {
      // After a lost answer too: it may have been saved.
      void qc.invalidateQueries({ queryKey: ['user-profile', 'me'] })
      void qc.invalidateQueries({ queryKey: ['auth', 'me'] })
    }
    if (isCurrent()) snackbar({ message })
  }

  const upload = (file: File): void => {
    const isCurrent = begin()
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
        await setAvatar(documentId, isCurrent, msg`Аватар оновлено`)
      },
      SUBJECT,
    )
  }

  const reset = async (): Promise<void> => {
    const isCurrent = begin()
    dismissFailedUploads(SUBJECT)
    await setAvatar(null, isCurrent, msg`Повернуто стандартний аватар`)
  }

  return { upload, reset }
}
