import { useState } from 'react'
import type { UserWithPermissionsResponse } from '@crm/shared'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { Textarea } from '@/components/ui/textarea'
import { Field } from '@/components/users/section'
import { api } from '@/lib/axios'
import { SectionEditPanel } from '../SectionEditPanel'

const MAX_LENGTH = 2000

/** The admin note of a user. Mounted while it is open. */
export function AdminNoteDialog({
  userId,
  currentNote,
  onClose,
}: {
  userId: string
  currentNote: string | null
  onClose: () => void
}) {
  const { t } = useLingui()
  const [stored] = useState(currentNote || null)
  const [note, setNote] = useState(stored ?? '')
  const next = note || null
  const isStored = async () => {
    const { data } = await api.get<UserWithPermissionsResponse>(`/users/${userId}`)
    return (data.user.adminNote || null) === next
  }
  const write = (value: string | null) => api.patch(`/users/${userId}/note`, { note: value })

  return (
    <SectionEditPanel
      title={t`Нотатка`}
      name={t`Нотатка адміністратора`}
      dirty={next !== stored}
      issues={{}}
      prepare={() =>
        next === stored
          ? null
          : {
              target: `note ${userId}`,
              send: () => write(next),
              undo: { still: isStored, send: () => write(stored) },
              saved: msg`Нотатку збережено`,
              refresh: [['user-profile', userId]],
            }
      }
      onClose={onClose}
    >
      <Field label={t`Нотатка (макс. 2000 символів)`} hint={`${note.length}/${MAX_LENGTH}`}>
        {(control) => (
          <Textarea
            {...control}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={8}
            maxLength={MAX_LENGTH}
            placeholder={t`Внутрішня нотатка, видна лише адміністраторам`}
          />
        )}
      </Field>
    </SectionEditPanel>
  )
}
