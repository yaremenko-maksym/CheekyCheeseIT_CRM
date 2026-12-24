/** The server of the onboarding tests. No page in here: the mock of `@/lib/axios` loads it. */
import { vi } from 'vitest'
import {
  CONTRACT_TEXT_HASH_HEADER,
  type OnboardingStatusDto,
  type SessionUser,
  type TosVersionDto,
} from '@crm/shared'

export const person = (patch: Partial<SessionUser> = {}) =>
  ({
    id: 'u1',
    email: 'u1@test.com',
    displayName: 'Іван Іванов',
    legalFullName: 'Іванов Іван Іванович',
    role: 'SENIOR',
    impersonating: false,
    ...patch,
  }) as SessionUser

export const terms = (version: number): TosVersionDto => ({
  id: `00000000-0000-4000-8000-${String(version).padStart(12, '0')}`,
  version,
  bodyMarkdown: `# Terms\n\nText of version ${version}.`,
  isActive: true,
  createdByUserId: 'admin-1',
  createdAt: '2026-11-12T10:00:00.000Z',
})

/** What a refused request rejects with; no `code`: an answer the page does not know. */
export const refusal = (status: number, code?: string) => ({
  response: { status, data: { statusCode: status, code, message: 'x' } },
})
export const NO_ANSWER = new Error('Network Error')

export const api = { get: vi.fn(), post: vi.fn() }

type Read = () => unknown
/** What the server holds; a test replaces a read or `write` to make it fail or wait. */
export const server = {
  me: (() => ({ id: 'u1' })) as Read,
  status: (() => null) as Read,
  terms: (() => null) as Read,
  pdf: (() => null) as Read,
  pdfBytes: '%PDF-1.4',
  write: (() => null) as Read,
}

export const status = (patch: Partial<OnboardingStatusDto> = {}) =>
  ({
    requiresContract: true,
    requiresTos: true,
    contractReady: true,
    ...patch,
  }) as OnboardingStatusDto

export function resetServer() {
  server.me = () => ({ id: 'u1' })
  server.status = () => status()
  server.terms = () => terms(3)
  server.pdf = () => 'hash-1'
  server.pdfBytes = '%PDF-1.4'
  server.write = () => ({ contractNumber: 'CHK-1-2026' })
  api.get.mockReset().mockImplementation(async (url: string) => {
    if (url === '/auth/me') {
      const data = await server.me()
      return { status: data ? 200 : 401, data }
    }
    if (url === '/onboarding/status') return { status: 200, data: await server.status() }
    if (url === '/tos/current') return { status: 200, data: await server.terms() }
    if (url === '/onboarding/contract/pdf') {
      const hash = await server.pdf()
      return { data: new Blob([server.pdfBytes]), headers: { [CONTRACT_TEXT_HASH_HEADER]: hash } }
    }
    throw new Error(`unexpected GET ${url}`)
  })
  api.post.mockReset().mockImplementation(async (url: string) => {
    if (url !== '/contracts/sign' && url !== '/tos/accept') throw new Error(`unexpected ${url}`)
    return { data: await server.write() }
  })
  let blobs = 0
  globalThis.URL.createObjectURL = vi.fn(() => `blob:${++blobs}`)
  globalThis.URL.revokeObjectURL = vi.fn()
}

export const asked = (url: string) => api.get.mock.calls.filter(([path]) => path === url).length

/** A promise a test settles itself. */
export function later<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

export function online(value: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value)
}
