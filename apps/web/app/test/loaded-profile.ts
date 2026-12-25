const answers = new Map<string, { data: { user: { id: string } } }>()

/**
 * The answer of `useUser(id)` once the full profile came, for a spec whose `user` prop already
 * carries every field: it adds nothing, but the edit form of UserDialog may save. One object per
 * id, as the query cache keeps it.
 */
export function loadedProfile(id: string | undefined) {
  if (!id) return { data: undefined }
  const known = answers.get(id) ?? { data: { user: { id } } }
  answers.set(id, known)
  return known
}
