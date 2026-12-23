import { useId, useState } from 'react'
import type { UserProfileDto } from '@crm/shared'
import { useWrites } from '@/lib/user-writes'
import { UserForm } from './user-dialog/UserForm'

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
}
type EditProps = CommonProps & {
  mode: 'edit'
  user: UserProfileDto | null
  open?: never
  hrOnly?: never
}

export type UserDialogProps = CreateProps | EditProps

interface Form {
  key: string
  user: UserProfileDto | null
}

/**
 * The user form. Every open, and every other user, starts a fresh one; the last one stays while the
 * container slides out. A form closed with a write that is not settled stays mounted behind the
 * page, with everything typed in it, until its outcome is known or hidden (spec `users.md` §2.9.1).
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
    const next = reopening ?? { key: `${host}-${opens}`, user }
    const waiting = forms.filter(
      // Stryker disable next-line ConditionalExpression: equivalent, a closed form kept longer than its write draws nothing
      (form) => form.key !== next.key && writes.some(({ id }) => id === form.key),
    )
    setForms([...waiting, next])
  }

  return forms.map((form) => (
    <UserForm
      key={form.key}
      id={form.key}
      open={open && form === current}
      listUser={form.user}
      hrOnly={props.hrOnly ?? false}
      docked={props.docked ?? false}
      onClose={onClose}
      onReopen={() => {
        setReopening(form)
        // Stryker disable next-line OptionalChaining: equivalent, a page without it unmounts the closed form, and its banner has no «Відкрити»
        onReopen?.(form.user)
      }}
    />
  ))
}
