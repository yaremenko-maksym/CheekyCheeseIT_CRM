import { useQueryClient } from '@tanstack/react-query'
import type { Vacancy, VacancyStatus } from '@crm/shared'
import { useObjectWriter } from '@/hooks/use-object-writer'
import { api } from '@/lib/axios'
import { VACANCIES_QUERY_KEY } from '@/hooks/use-vacancies'

/** In place of a vacancy id: the create form writes a vacancy that has none yet. */
// Stryker disable next-line StringLiteral: equivalent, any word that is no vacancy id marks the new form the same way
export const NEW_VACANCY = 'new'

/** Every vacancy of this viewer as the server has it now, past the cache. */
export const readVacancies = (): Promise<Vacancy[]> =>
  api.get<Vacancy[]>('/vacancies').then((r) => r.data)

/** The writer of the vacancies and the list in the cache: one answer backs the list and the page. */
export function useVacancyWrites() {
  const queryClient = useQueryClient()
  // Stryker disable next-line StringLiteral: equivalent, the scope only has to differ from the other ones, and no other one is empty
  const writer = useObjectWriter('vacancy', () => {
    void queryClient.invalidateQueries({ queryKey: VACANCIES_QUERY_KEY, exact: true })
  })

  const update = (change: (old: Vacancy[]) => Vacancy[]) =>
    queryClient.setQueryData<Vacancy[]>(VACANCIES_QUERY_KEY, (old) => old && change(old))

  return {
    ...writer,
    /** A saved answer shows at once, before the list is read again. */
    put: (saved: Vacancy) =>
      update((old) =>
        old.some((v) => v.id === saved.id)
          ? old.map((v) => (v.id === saved.id ? saved : v))
          : [saved, ...old],
      ),
    /** The status alone: a write on its way shows it before the answer, a refusal puts it back. */
    showStatus: (id: string, status: VacancyStatus) =>
      update((old) => old.map((v) => (v.id === id ? { ...v, status } : v))),
    /** A list read before a write must not land over what the write shows. */
    stopReading: () => queryClient.cancelQueries({ queryKey: VACANCIES_QUERY_KEY, exact: true }),
    drop: (id: string) => update((old) => old.filter((v) => v.id !== id)),
  }
}

export type VacancyWrites = ReturnType<typeof useVacancyWrites>
