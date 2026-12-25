import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { useLocale } from '@/lib/i18n'
import { useUploads } from '@/lib/upload-queue'
import {
  editFormOf,
  isEdited,
  type EditForm,
  type EditKind,
  type EditRequest,
} from '../../../edit-request'
import { dropEdit, isBusyEdit, sendEdit, useEdit, useShownEdit } from '../../../edit-writes'
import { dropReceiptUpload, withUploadedDocument } from '../create-transaction/receipt-upload'
import { refreshEdited, tellGone, tellSaved } from './edit-saved'

const uploadOf = ({ receipt }: EditForm) => (receipt === 'removed' ? null : receipt)

/**
 * The state of one opened edit. It starts from the row it was opened with, or from the values of the
 * last save of this row that did not land; after a check that found another state in the row, from
 * that state.
 */
export function useEditForm({
  kind,
  tx,
  open,
  onClose,
}: {
  kind: EditKind
  tx: TransactionDto
  open: boolean
  onClose: () => void
}) {
  // The compiler would keep a receipt from before its upload ended: the document is read from a store
  // it cannot see (`withUploadedDocument`).
  'use no memo'
  const { user } = useAuth()
  const qc = useQueryClient()
  const locale = useLocale()
  const last = useEdit(tx.id)
  // One edit of a row at a time: until the last one is settled it is the one shown, whatever its kind.
  const write = last && (last.kind === kind || isBusyEdit(last)) ? last : undefined
  useShownEdit(open ? tx.id : undefined)

  const [base, setBase] = useState(write?.tx ?? tx)
  const [typed, setTyped] = useState<EditForm>(() => write?.form ?? editFormOf(tx))
  if (write?.phase === 'check' && write.now && write.now !== base) {
    setBase(write.now)
    setTyped(editFormOf(write.now))
  }
  // Renders again when an upload moves on; the document it made is read here.
  useUploads()
  const upload = uploadOf(typed)
  const form: EditForm = upload ? { ...typed, receipt: withUploadedDocument(upload) } : typed
  const isDirty = isEdited(typed, editFormOf(base))
  const isSaving = write?.phase === 'saving'
  // What was sent cannot change before its outcome is known.
  const isLocked = !!write && isBusyEdit(write)

  // A late answer closes the form that sent it, never one opened after it.
  // Stryker disable next-line BooleanLiteral: the effect below sets it before anything is sent.
  const isOnScreen = useRef(false)
  useEffect(() => {
    isOnScreen.current = open
    return () => {
      isOnScreen.current = false
    }
  }, [open])

  // The page is gone, or another person is signed in: a file no save holds is not sent any further.
  const endUnclosed = useRef(() => {})
  useEffect(() => {
    endUnclosed.current = () => {
      if (upload && !write) dropReceiptUpload(upload)
    }
  })
  // Stryker disable next-line ArrayDeclaration: any constant list runs it once.
  useEffect(() => () => endUnclosed.current(), [])

  async function send(request: EditRequest, run: () => Promise<TransactionDto>): Promise<void> {
    // Stryker disable next-line ConditionalExpression: a form is on screen for a signed-in user only.
    if (!user) return
    const userId = user.id
    const refresh = (now: TransactionDto | null) => refreshEdited(qc, kind, base.id, now)
    const result = await sendEdit(userId, {
      kind,
      tx: base,
      request,
      form,
      run,
      isFirstSend: true,
      refresh,
      onSaved: (now) =>
        tellSaved({ kind, before: base, request, now, viewer: user, refresh, locale }),
      onGone: (isRefused) => tellGone(base, isRefused, user, locale),
    })
    if ((result === 'saved' || result === 'unknown') && isOnScreen.current) onClose()
  }

  return {
    base,
    form,
    write,
    isDirty,
    isSaving,
    isLocked,
    patch: (next: Partial<EditForm>) => setTyped((prev) => ({ ...prev, ...next })),
    send,
    /** Lets go of what was typed, and of the last save that did not land. */
    discard: () => {
      if (upload) dropReceiptUpload(upload)
      dropEdit(base.id)
    },
  }
}

export type EditState = ReturnType<typeof useEditForm>
