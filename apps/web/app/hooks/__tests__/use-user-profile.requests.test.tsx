/** What the hooks of a profile ask for and give back, with a faked API. */
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), patch: vi.fn() } }))
vi.mock('@/lib/axios', () => ({ api }))

import { useAdminSetNote, useMe, useUpdateMe } from '../use-user-profile'

const USER_ID = 'a0000000-0000-4000-8000-00000000c002'
const hook = <T,>(use: () => T) =>
  renderHook(use, {
    wrapper: ({ children }) => (
      <I18nTestProvider>
        <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
      </I18nTestProvider>
    ),
  }).result

beforeEach(async () => {
  await loadCatalog('uk')
  vi.resetAllMocks()
})

it('the own profile is the body of the answer', async () => {
  api.get.mockResolvedValue({ data: { user: { id: USER_ID } } })
  const me = hook(() => useMe())
  await waitFor(() => expect(me.current.data).toEqual({ user: { id: USER_ID } }))
  expect(api.get.mock.calls).toEqual([['/users/me']])
})

it.each([
  ['the own profile', useUpdateMe, { phone: '+380501112233' }, '/users/me'],
  ['the note of a person', () => useAdminSetNote(USER_ID), { note: 'x' }, `/users/${USER_ID}/note`],
])('a change of %s goes to its address and gives back the saved one', async (_, use, body, url) => {
  api.patch.mockResolvedValue({ data: { saved: true } })
  const write = hook(use as () => { mutateAsync: (body: object) => Promise<unknown> })
  await act(async () => {
    expect(await write.current.mutateAsync(body)).toEqual({ saved: true })
  })
  expect(api.patch.mock.calls).toEqual([[url, body]])
})
