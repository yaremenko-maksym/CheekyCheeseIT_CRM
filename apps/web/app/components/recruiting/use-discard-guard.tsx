import { useState } from 'react'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { DiscardQuestion } from './DiscardQuestion'

/**
 * The way out of a form: it asks before unsaved text is lost, on its own close and on any way off the
 * page, and closes at once when there is none. A write on its way holds the form open.
 */
export function useDiscardGuard({
  dirty,
  busy,
  onClose,
}: {
  dirty: boolean
  busy: boolean
  onClose: () => void
}) {
  const [asking, setAsking] = useState(false)
  const leave = useLeaveGuard(dirty)

  const requestClose = () => {
    if (busy) return
    if (dirty) setAsking(true)
    else onClose()
  }
  const question = (
    <DiscardQuestion
      open={asking || leave.status === 'blocked'}
      onBack={() => {
        leave.reset?.()
        setAsking(false)
      }}
      onAct={() => {
        leave.proceed?.()
        setAsking(false)
        onClose()
      }}
    />
  )
  return { requestClose, question }
}
