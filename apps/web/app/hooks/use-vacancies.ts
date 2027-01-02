/**
 * TanStack Query hooks for task-crm-vacancies-ui — admin (ADMIN | HR) CRUD
 * surface over `/api/vacancies/**`. Public landing endpoints (`/api/public/
 * vacancies/**`) are a SEPARATE surface (apps/landing) and have no hooks here.
 *
 * There is no `GET /vacancies/:id` admin endpoint (see vacancies.controller.ts
 * — only `list()`/`create()`/`update()`/`remove()` + applications sub-routes).
 * `useVacancy()` therefore derives a single vacancy from the SAME list query
 * (shared `queryKey`/`queryFn` with `useVacancies()`) via `select` — one
 * network fetch backs both the list page and the detail page.
 *
 * PII: vacancy applications carry candidate email/telegram/links — NEVER
 * added to the persist-query allow-list (`PERSISTED_KEY_PREFIXES` in `__root.tsx`).
 */
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { Vacancy, VacancyApplication, VacancyApplicationResumeUrl } from '@crm/shared'
import {
  vacancyApplicationResumeUrlSchema,
  vacancyApplicationSchema,
  vacancySchema,
} from '@crm/shared'
import { api } from '@/lib/axios'

// ---------------------------------------------------------------------------
// Query: list (admin) — also backs useVacancy() below
// ---------------------------------------------------------------------------

export const VACANCIES_QUERY_KEY = ['vacancies'] as const

export async function fetchVacancies(): Promise<Vacancy[]> {
  const res = await api.get<unknown>('/vacancies')
  return vacancySchema.array().parse(res.data)
}

export function useVacancies(): UseQueryResult<Vacancy[], Error> {
  return useQuery<Vacancy[], Error>({
    queryKey: VACANCIES_QUERY_KEY,
    queryFn: fetchVacancies,
  })
}

/**
 * Single vacancy, derived from the list cache. `data` is `undefined` while
 * loading and `null` once loaded if no vacancy with this id exists (deleted
 * concurrently / bad deep link) — callers render a "not found" state for the
 * latter, a skeleton for the former.
 */
export function useVacancy(vacancyId: string): UseQueryResult<Vacancy | null, Error> {
  return useQuery<Vacancy[], Error, Vacancy | null>({
    queryKey: VACANCIES_QUERY_KEY,
    queryFn: fetchVacancies,
    select: (vacancies) => vacancies.find((v) => v.id === vacancyId) ?? null,
  })
}

// ---------------------------------------------------------------------------
// Query: applications (admin, per vacancy)
// ---------------------------------------------------------------------------

export function applicationsQueryKey(vacancyId: string) {
  return ['vacancies', vacancyId, 'applications'] as const
}

export async function fetchApplications(vacancyId: string): Promise<VacancyApplication[]> {
  const res = await api.get<unknown>(`/vacancies/${vacancyId}/applications`)
  return vacancyApplicationSchema.array().parse(res.data)
}

export function useVacancyApplications(
  vacancyId: string,
): UseQueryResult<VacancyApplication[], Error> {
  return useQuery<VacancyApplication[], Error>({
    queryKey: applicationsQueryKey(vacancyId),
    queryFn: () => fetchApplications(vacancyId),
    enabled: Boolean(vacancyId),
  })
}

/**
 * task-candidate-card-resume (AC2) — presigned URL for the in-CRM resume
 * preview dialog (attachment disposition, same as the download address —
 * the dialog always fetches this programmatically and builds a Blob, which
 * never looks at Content-Disposition, so there is no reason to serve
 * candidate-submitted bytes inline on a shared R2 origin). `staleTime: 0`
 * (deliberately — every open re-fetches a fresh URL, so
 * the client-side query cache can never outlive the server's presign TTL;
 * see the task's "клиентский кеш не должен переживать подпись" AC).
 */
export function useApplicationResumePreviewUrl(
  vacancyId: string,
  appId: string | undefined,
  options?: { enabled?: boolean },
): UseQueryResult<VacancyApplicationResumeUrl, Error> {
  return useQuery<VacancyApplicationResumeUrl, Error>({
    queryKey: ['vacancies', vacancyId, 'applications', appId, 'resume-preview-url'],
    queryFn: async () => {
      const res = await api.get<unknown>(
        `/vacancies/${vacancyId}/applications/${appId}/resume-preview-url`,
      )
      return vacancyApplicationResumeUrlSchema.parse(res.data)
    },
    enabled: Boolean(appId) && (options?.enabled ?? true),
    staleTime: 0,
    retry: 1,
  })
}
