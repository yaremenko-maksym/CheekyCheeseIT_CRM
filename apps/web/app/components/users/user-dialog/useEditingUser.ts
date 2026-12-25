import { useMemo, useState } from 'react'
import type { UserProfileDto } from '@crm/shared'
import { useUser } from '@/hooks/use-user-profile'

type UseEditingUserArgs = {
  isEdit: boolean
  open: boolean
  /** Slim list-item (`props.user` in edit mode); null/undefined otherwise. */
  listUser: UserProfileDto | null | undefined
}

/**
 * Resolves the full editing user.
 *
 * Slim list payload (GET /api/users) deliberately omits PII / finance fields
 * (bankUah*, wallet*, paymentMethod, monthlySalary, registrationAddress,
 * …). For the edit form to prefill those, fetch the full
 * single-resource profile (GET /api/users/:id → buildProfileView). The ADMIN
 * viewer sees every field unmasked there. Until it loads we fall back to the
 * list-item so identity (name/email/role) renders instantly.
 *
 * Only an answer of this opening counts. The cached profile may be older than a save the banner has
 * just reported, and a form seeded from it would show, and send back, the values before that save.
 *
 * `fullProfileLoadedId` is a marker used to re-trigger `form.reset` once the
 * full /:id profile lands: null while only the slim list-item is available,
 * then the user id.
 */
export function useEditingUser({ isEdit, open, listUser }: UseEditingUserArgs) {
  const { data, isError, isFetching, isPaused, isFetchedAfterMount, refetch } = useUser(
    listUser?.id,
    isEdit && open && !!listUser?.id,
    'always',
  )
  // Kept once there: a later refetch that fails takes nothing from the form.
  const [landed, setLanded] = useState(false)
  if (!landed && isFetchedAfterMount && !isError) setLanded(true)
  const fullProfile = landed ? data : undefined
  const editingUser: UserProfileDto | null = useMemo(() => {
    if (!isEdit || !listUser) return null
    // buildProfileView returns `{ user, permissions, data }`; `.user` is the
    // full UserProfileDto for an ADMIN viewer. Merge over the list-item so the
    // form has every requisite / salary / PII field for prefill.
    if (fullProfile?.user && fullProfile.user.id === listUser.id) {
      return { ...listUser, ...(fullProfile.user as UserProfileDto) }
    }
    return listUser
  }, [isEdit, listUser, fullProfile])

  const fullProfileLoadedId =
    fullProfile?.user && fullProfile.user.id === listUser?.id ? fullProfile.user.id : null

  return {
    editingUser,
    fullProfileLoadedId,
    // Paused = offline: the load waits for the network and goes on by itself.
    loadFailed: (isPaused || (isError && !isFetching)) && fullProfileLoadedId === null,
    retryLoad: () => void refetch(),
  }
}
