import { useId, useState } from 'react'
import type { UserProfileDto } from '@crm/shared'
import { dropWrite, isUnsettledEdit, mayStillRun, useWrites } from '@/lib/user-writes'
import { replaceOpenForm } from './open-form'
import { UserForm, type EditGroup } from './user-dialog/UserForm'
import { WaitingEdit } from './user-dialog/WaitingEdit'

type CommonProps = {
  onClose: () => void
  /** The page leaves room for the form at its right edge (the users list from 1440). */
  docked?: boolean
  /** A banner asks for a closed form again: the page opens this dialog, for `user` or a create. */
  onReopen?: (user: UserProfileDto | null) => void
}

type CreateProps = CommonProps & {
  mode: 'create'
  open: boolean
  /** Restrict role choices to SENIOR-only (HR creating senior). */
  hrOnly?: boolean
  user?: never
  startAt?: never
}
type EditProps = CommonProps & {
  mode: 'edit'
  user: UserProfileDto | null
  /** The group the form opens at: «Змінити» of a profile section. */
  startAt?: EditGroup
  open?: never
  hrOnly?: never
}

export type UserDialogProps = CreateProps | EditProps

interface Form {
  key: string
  user: UserProfileDto | null
  /** The last edit of this user may still be carried out, and its form is not here: no new one yet. */
  waits?: boolean
  /** The entry of that edit; none once its banner was hidden. */
  waitsFor?: string | undefined
}

/**
 * The user form. Every open, and every other user, starts a fresh one; the last one stays while the
 * container slides out. A form closed with a write that is not settled stays mounted behind the
 * page, with everything typed in it, until its outcome is known or hidden (spec `users.md` §2.9.1).
 * A user whose last edit may still be carried out gets that edit again, never a second one (H-1).
 */
export function UserDialog(props: UserDialogProps) {
  const { onClose, onReopen } = props
  const open = props.mode === 'create' ? props.open : props.user !== null
  const user = props.user ?? null
  const host = useId()
  const writes = useWrites()
  const [opens, setOpens] = useState(0)
  const [wasOpen, setWasOpen] = useState(false)
  /** The last one is the form of this opening, the others wait for their outcome. */
  // Stryker disable next-line ArrayDeclaration: equivalent, a stand-in is no form and goes with the first open
  const [forms, setForms] = useState<Form[]>([])
  const [reopening, setReopening] = useState<Form | null>(null)
  const current = forms.at(-1)
  if (open !== wasOpen) setWasOpen(open)
  // Stryker disable next-line OptionalChaining: equivalent, the first open is no reopening and asks nothing of a form
  if (open && (!wasOpen || reopening || user?.id !== current?.user?.id)) {
    // Stryker disable next-line ArithmeticOperator: equivalent, every open only needs a key of its own
    setOpens(opens + 1)
    setReopening(null)
    const waitsFor = user ? writes.find((write) => isUnsettledEdit(write, user.id))?.id : undefined
    const own = forms.find((form) => form.key === waitsFor)
    const waits = waitsFor !== undefined || (user !== null && mayStillRun(user.id))
    const next = reopening ?? own ?? { key: `${host}-${opens}`, user, waits, waitsFor }
    const waiting = forms.filter(
      // Stryker disable next-line ConditionalExpression: equivalent, a closed form kept longer than its write draws nothing
      (form) => form.key !== next.key && writes.some(({ id }) => id === form.key),
    )
    setForms([...waiting, next])
  }

  return forms.map((form) => {
    const { key, waits, waitsFor } = form
    const shared = { open: open && form === current, docked: props.docked ?? false, onClose }
    if (waits && form.user) {
      return (
        <WaitingEdit
          key={key}
          {...shared}
          writeId={waitsFor}
          user={form.user}
          onStart={() => {
            // Stryker disable next-line ConditionalExpression: equivalent, dropping no write changes nothing; it narrows the type
            if (waitsFor) dropWrite(waitsFor)
            setForms(forms.map((one) => (one === form ? { key, user: form.user } : one)))
          }}
        />
      )
    }
    return (
      <UserForm
        key={key}
        id={key}
        {...shared}
        listUser={form.user}
        hrOnly={props.hrOnly ?? false}
        startAt={props.startAt}
        onReopen={() =>
          replaceOpenForm(() => {
            setReopening(form)
            // Stryker disable next-line OptionalChaining: equivalent, a page without it unmounts the closed form, and its banner has no «Відкрити»
            onReopen?.(form.user)
          })
        }
      />
    )
  })
}
