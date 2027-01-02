/** The terms of use pages with the real router and query client, and a server in memory. */
import { vi } from 'vitest'
import type { TosVersionDto } from '@crm/shared'

export const terms = (patch: Partial<TosVersionDto> = {}): TosVersionDto => ({
  id: 'tos-3',
  version: 3,
  bodyMarkdown: '# Terms\n\nText of version 3.\n',
  isActive: true,
  createdByUserId: 'admin-1',
  createdAt: '2026-11-12T10:00:00.000Z',
  ...patch,
})

/** What the server holds and has been asked; a test replaces `answer` to make a publish fail. */
export const server = {
  versions: [] as TosVersionDto[],
  posts: [] as unknown[],
  answer: (sent: { bodyMarkdown: string }) => Promise.resolve(accept(sent)),
}

export const active = () => server.versions.find((version) => version.isActive) ?? null

export function accept(sent: { bodyMarkdown: string }): TosVersionDto {
  const version = Math.max(0, ...server.versions.map((old) => old.version)) + 1
  const row = terms({ id: `tos-${version}`, version, ...sent })
  server.versions = [row, ...server.versions.map((old) => ({ ...old, isActive: false }))]
  return row
}

export const api = { get: vi.fn(), post: vi.fn() }

export const asked = (url: string) => api.get.mock.calls.filter(([path]) => path === url).length

export function resetServer(): void {
  server.versions = [
    terms(),
    terms({
      id: 'tos-2',
      version: 2,
      isActive: false,
      bodyMarkdown: 'Text of version 2.',
      createdAt: '2026-08-04T10:00:00.000Z',
    }),
    terms({
      id: 'tos-1',
      version: 1,
      isActive: false,
      bodyMarkdown: 'Text of version 1.',
      createdAt: '2026-05-20T10:00:00.000Z',
    }),
  ]
  server.posts = []
  server.answer = (sent) => Promise.resolve(accept(sent))
  api.get.mockReset().mockImplementation((url: string) => {
    if (url === '/tos/versions') return Promise.resolve({ data: server.versions })
    if (url === '/tos/current') return Promise.resolve({ data: active() })
    return Promise.reject(new Error(`unexpected GET ${url}`))
  })
  api.post.mockReset().mockImplementation(async (url: string, body: { bodyMarkdown: string }) => {
    if (url === '/tos/preview-pdf') return { data: new Blob(['%PDF-1.4']) }
    if (url !== '/tos') throw new Error(`unexpected POST ${url}`)
    server.posts.push(body)
    return { data: await server.answer(body) }
  })
}
