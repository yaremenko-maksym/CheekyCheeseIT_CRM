/** H-4: who a write that follows an earlier one would be signed as. */
import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: { get } }))
vi.mock('@/lib/persister', () => ({
  PERSIST_KEY: 'k',
  purgePersistedBeforeReload: vi.fn(),
  setPersistedCacheOwner: vi.fn(),
  takeRestoredCacheOwner: vi.fn(),
}))
import { isStillSignedInAs } from '../auth'

const KEY = ['auth', 'me']
const ME = { id: 'admin-1' }
let client: QueryClient

beforeEach(() => {
  vi.resetAllMocks()
  client = new QueryClient()
  client.setQueryData(KEY, ME)
})

describe('isStillSignedInAs', () => {
  it('the same person: yes, asked with a time limit', async () => {
    get.mockResolvedValue({ status: 200, data: { ...ME, displayName: 'new' } })
    await expect(isStillSignedInAs(client, 'admin-1')).resolves.toBe(true)
    expect(get).toHaveBeenCalledExactlyOnceWith(
      '/auth/me',
      expect.objectContaining({ timeout: 3000 }),
    )
    expect(client.getQueryData(KEY)).toBe(ME)
  })

  it('another person: no, and the page learns who it is', async () => {
    get.mockResolvedValue({ status: 200, data: { id: 'admin-2' } })
    await expect(isStillSignedInAs(client, 'admin-1')).resolves.toBe(false)
    expect(client.getQueryData(KEY)).toEqual({ id: 'admin-2' })
  })

  it('an older answer still on its way does not land over it', async () => {
    let late!: (user: object) => void
    const old = client.fetchQuery({
      queryKey: KEY,
      queryFn: () => new Promise((resolve) => (late = resolve)),
    })
    old.catch(() => {})
    get.mockResolvedValue({ status: 200, data: { id: 'admin-2' } })
    const cancel = vi.spyOn(client, 'cancelQueries')
    await isStillSignedInAs(client, 'admin-1')
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ queryKey: KEY, exact: true })
    late(ME)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(client.getQueryData(KEY)).toEqual({ id: 'admin-2' })
  })

  it('nobody: no', async () => {
    get.mockResolvedValue({ status: 401, data: {} })
    await expect(isStillSignedInAs(client, 'admin-1')).resolves.toBe(false)
    expect(client.getQueryData(KEY)).toBeNull()
  })

  it('no answer: rejects, so nothing is sent', async () => {
    get.mockRejectedValue(new Error('offline'))
    await expect(isStillSignedInAs(client, 'admin-1')).rejects.toThrow('offline')
    expect(client.getQueryData(KEY)).toBe(ME)
  })
})
