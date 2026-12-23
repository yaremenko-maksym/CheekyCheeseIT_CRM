import { useQuery } from '@tanstack/react-query'
import type { DocumentCategory, SessionUser, UserProfileDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { UPLOADABLE_PER_ROLE, canSeeOwnerFilter } from '../constants'
import type { CategoryFilter } from '../types'

/** What the viewer may add here and for whom. */
export interface UploadTarget {
  categories: DocumentCategory[]
  /** The category of the active filter when it can be added, else the first one. */
  category: DocumentCategory
  /** People to choose from; absent for a role that adds only for itself. */
  owners: UserProfileDto[] | undefined
  ownerId: string
}

/** `null` hides the add button: nothing to add, nobody to add for, or a category made elsewhere. */
export function useUploadTarget(
  viewer: SessionUser,
  users: UserProfileDto[] | undefined,
  filter: CategoryFilter,
): UploadTarget | null {
  // Owner 2026-12-05: a MANAGER adds only for the people exclusively theirs. The API narrows the
  // list; the read scope (`users`) is wider and is never filtered here.
  const isManager = viewer.role === 'MANAGER'
  const { data: writable } = useQuery<UserProfileDto[]>({
    queryKey: ['users', { writable: true }],
    queryFn: async () =>
      (await api.get<UserProfileDto[]>('/users', { params: { writable: 'true' } })).data,
    enabled: isManager,
    staleTime: 5 * 60 * 1000,
  })

  const categories = UPLOADABLE_PER_ROLE[viewer.role]
  const [first] = categories
  // Stryker disable next-line ConditionalExpression: narrows the type; every role may add something
  if (!first) return null
  // Receipts and invoices come from Finance, avatars from profiles, logos from projects.
  if (filter === 'RECEIPT' || filter === 'INVOICE' || filter === 'AVATAR' || filter === 'LOGO') {
    return null
  }
  const target = {
    categories,
    category: categories.find((c) => c === filter) ?? first,
  }
  if (isManager) {
    // The API refuses a MANAGER's own files, so the first person is the default.
    const person = writable?.[0]
    return person ? { ...target, owners: writable, ownerId: person.id } : null
  }
  return {
    ...target,
    owners: canSeeOwnerFilter(viewer.role) ? users : undefined,
    ownerId: viewer.id,
  }
}
