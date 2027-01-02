import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import {
  useApplicationResumePreviewUrl,
  useVacancies,
  useVacancy,
  useVacancyApplications,
} from '@/hooks/use-vacancies'
import {
  api,
  APP_1,
  makeApplication,
  makeVacancy,
  VAC_1,
} from '@/routes/_authenticated/vacancies/__tests__/fake-api'

vi.mock('@/lib/axios', async () => ({
  api: (await import('@/routes/_authenticated/vacancies/__tests__/fake-api')).api,
}))

const read = (hook: () => { data: unknown; error: unknown; isFetched: boolean }) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(hook, { wrapper }).result
}

const preview = { url: 'https://files.example/r.pdf', expiresAt: '2026-01-01T00:10:00.000Z' }
const cases = [
  ['the list', () => useVacancies(), '/vacancies', [makeVacancy()], [makeVacancy()]],
  ['one vacancy', () => useVacancy(VAC_1), '/vacancies', [makeVacancy()], makeVacancy()],
  [
    'the applications',
    () => useVacancyApplications(VAC_1),
    `/vacancies/${VAC_1}/applications`,
    [makeApplication()],
    [makeApplication()],
  ],
  [
    'the preview address',
    () => useApplicationResumePreviewUrl(VAC_1, APP_1),
    `/vacancies/${VAC_1}/applications/${APP_1}/resume-preview-url`,
    preview,
    preview,
  ],
] as const

beforeEach(() => void api.get.mockReset())

describe('the answers go through the shared schemas', () => {
  it.each(cases)('%s: a good one is the data', async (_name, hook, url, answer, data) => {
    api.get.mockResolvedValue({ data: answer })
    const result = read(hook)
    await waitFor(() => expect(result.current.data).toEqual(data))
    expect(api.get).toHaveBeenCalledWith(url)
  })

  it.each(cases)('%s: another one is an error, not data', async (_name, hook, _url, answer) => {
    const [first] = [answer].flat()
    const { [Object.keys(first!)[0]!]: _gone, ...rest } = first as unknown as Record<string, unknown>
    api.get.mockResolvedValue({ data: Array.isArray(answer) ? [rest] : rest })
    const result = read(hook)
    await waitFor(() => expect(result.current.error).toBeInstanceOf(ZodError))
    expect(result.current.data).toBeUndefined()
  })
})
