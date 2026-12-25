import { lazy, Suspense, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useAuth } from '@/context/auth'

const HrCreateSeniorDialog = lazy(() =>
  import('./components/HrCreateSeniorDialog').then((mod) => ({
    default: mod.HrCreateSeniorDialog,
  })),
)
const UserDialog = lazy(() =>
  import('@/components/users/UserDialog').then((mod) => ({ default: mod.UserDialog })),
)

/**
 * The create forms of the teams: a senior for an HR, a user for a MANAGER. They stand beside the
 * list, not in it: a narrower window takes the list away, and what was typed has to stay.
 */
export function useTeamsCreate(): {
  /** The button of the list: the focus comes back to it. */
  button: RefObject<HTMLButtonElement | null>
  ask: () => void
  forms: ReactNode
} {
  const { user } = useAuth()
  const button = useRef<HTMLButtonElement>(null)
  // Loaded on the first open, then kept: unmounting it mid-save would drop its pending state.
  const [asked, setAsked] = useState(false)
  const [open, setOpen] = useState(false)
  /** The forms are opened by code, so their close gives the focus back here. */
  const close = () => {
    setOpen(false)
    requestAnimationFrame(() => {
      const team = document.querySelector<HTMLElement>('[data-testid="team-detail-page"]')
      ;(button.current ?? team)?.focus()
    })
  }
  const form =
    user?.role === 'HR' && asked ? (
      // Another account starts with a form of its own.
      <HrCreateSeniorDialog key={user.id} open={open} onClose={close} hrUserId={user.id} />
    ) : user?.role === 'MANAGER' && open ? (
      // Mounted only while open, so each open starts clean.
      <UserDialog mode="create" open onClose={close} />
    ) : null
  return {
    button,
    ask: () => {
      setAsked(true)
      setOpen(true)
    },
    forms: form && <Suspense fallback={null}>{form}</Suspense>,
  }
}
