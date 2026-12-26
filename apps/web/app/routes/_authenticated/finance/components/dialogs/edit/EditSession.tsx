import { useState, type ReactNode } from 'react'
import type { TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'

interface EditSessionProps {
  /** The transaction to edit; `null`: closed. */
  tx: TransactionDto | null
  /** A form that opens with this very row and keeps it, whatever the lists read meanwhile. */
  children: (tx: TransactionDto, open: boolean) => ReactNode
}

/**
 * Each opening of an edit is a form of its own: it never carries the input of another transaction,
 * of another opening, or of a person who was signed in before.
 */
export function EditSession(props: EditSessionProps) {
  const { user } = useAuth()
  // Stryker disable next-line OptionalChaining: the edits are mounted for a signed-in user only.
  return <Opening key={user?.id} {...props} />
}

function Opening({ tx, children }: EditSessionProps) {
  const [opening, setOpening] = useState<{ n: number; tx: TransactionDto; open: boolean }>()
  const wanted = tx?.id
  if (wanted !== (opening?.open ? opening.tx.id : undefined)) {
    // Stryker disable next-line ArithmeticOperator: any new number is a new key.
    if (tx) setOpening({ n: (opening?.n ?? 0) + 1, tx, open: true })
    // The closed form stays mounted for its exit animation.
    else setOpening({ ...opening!, open: false })
  }
  if (!opening) return null
  return <Keyed key={opening.n}>{children(opening.tx, opening.open)}</Keyed>
}

const Keyed = ({ children }: { children: ReactNode }): ReactNode => children
