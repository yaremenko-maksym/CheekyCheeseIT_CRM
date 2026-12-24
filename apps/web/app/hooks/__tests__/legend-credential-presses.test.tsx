/**
 * The writes of the legend and the passwords: two presses before the next render send one request (a
 * log entry cannot be deleted, so a second one would stay for good), a password asked for offline is
 * not shown later, and a legend is read again right before it is written.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Legend, UpsertLegendDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { api, toast } = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ api }))
vi.mock('sonner', () => ({ toast }))

import {
  useCreateCredential,
  useDeleteCredential,
  useRevealCredential,
  useRevealUserCredential,
  useUpdateCredential,
  useUpdateUserCredential,
} from '../use-credentials'
import { LegendChangedError, useAddLegendEntry, useUpsertLegend } from '../use-legend'

const LEGEND: Legend = {
  id: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  fullName: 'Persona Kit',
  dateOfBirth: null,
  address: 'Old street',
  presentedRole: null,
  presentedStack: null,
  backstory: null,
  hobbies: 'Chess',
  notes: null,
  entries: [],
  defaults: null,
  createdAt: '2026-02-03T10:00:00.000Z',
  updatedAt: '2026-02-03T10:00:00.000Z',
}
const CREDENTIAL = {
  id: '33333333-3333-4333-8333-333333333333',
  projectId: '22222222-2222-4222-8222-222222222222',
  label: 'Mail',
  login: 'demo',
  url: null,
  notes: null,
  createdAt: '2026-02-03T10:00:00.000Z',
  updatedAt: '2026-02-03T10:00:00.000Z',
}
const REFUSED = { response: { status: 400, data: {} } }

function use<T>(hook: () => T) {
  const client = new QueryClient()
  return renderHook(hook, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  }).result
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.resetAllMocks()
  api.get.mockResolvedValue({ data: LEGEND })
})
afterEach(() => {
  vi.restoreAllMocks()
  onlineManager.setOnline(true)
})

describe('two presses at once', () => {
  it.each([
    ['a log entry', useAddLegendEntry, { text: 'Asked about a degree' }, 'post'],
    ['the legend', useUpsertLegend, { values: { fullName: 'Persona Kit' }, from: null }, 'put'],
    ['a new password', useCreateCredential, { label: 'Mail', password: 'x' }, 'post'],
    ['a changed password', useUpdateCredential, { id: 'c-1', data: { label: 'M' } }, 'patch'],
    [
      'a changed one of a user',
      useUpdateUserCredential,
      { id: 'c-1', data: { label: 'M' } },
      'patch',
    ],
    ['a deleted password', useDeleteCredential, 'c-1', 'delete'],
    ['a shown password', useRevealCredential, 'c-1', 'get'],
    ['a shown one of a user', useRevealUserCredential, 'c-1', 'get'],
  ] as const)('%s: one request, and after a refusal the next press works', async (...row) => {
    const [, useWrite, value, method] = row
    api[method].mockRejectedValue(REFUSED)
    const result = use(() =>
      (useWrite as unknown as (id: string) => { mutateAsync: (v: unknown) => Promise<unknown> })(
        'p-1',
      ),
    )
    const press = () => result.current.mutateAsync(value).catch((error: unknown) => error)
    await act(async () => {
      expect(await Promise.all([press(), press()])).toEqual([REFUSED, REFUSED])
    })
    expect(api[method]).toHaveBeenCalledOnce()
    await act(press)
    expect(api[method]).toHaveBeenCalledTimes(2)
  })
})

it.each([
  ['of a project', useRevealCredential],
  ['of a user', useRevealUserCredential],
])(
  'a password %s asked for offline is refused, not shown on reconnect',
  async (_whose, useReveal) => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onlineManager.setOnline(false)
    const result = use(() => useReveal('p-1'))
    await act(async () => {
      await expect(result.current.mutateAsync('c-1')).rejects.toThrow()
    })
    act(() => onlineManager.setOnline(true))
    expect(api.get).not.toHaveBeenCalled()
  },
)

it('the password of a user is asked for at its own address and handed over as it is', async () => {
  api.get.mockResolvedValue({ data: { password: 'demo-word' } })
  const result = use(() => useRevealUserCredential('u-1'))
  await act(async () => {
    await expect(result.current.mutateAsync('c-1')).resolves.toBe('demo-word')
  })
  expect(api.get).toHaveBeenCalledExactlyOnceWith('/users/u-1/credentials/c-1/reveal')
})

describe('a legend is read again right before it is written', () => {
  const save = async (values: Partial<UpsertLegendDto>, from: Legend | null = LEGEND) => {
    const result = use(() => useUpsertLegend('p-1'))
    const { fullName, address, hobbies } = LEGEND
    let outcome: unknown
    await act(async () => {
      outcome = await result.current
        .mutateAsync({ values: { fullName, address, hobbies, ...values }, from })
        .catch((error: unknown) => error)
    })
    return outcome
  }
  beforeEach(() => api.put.mockResolvedValue({ data: LEGEND }))

  it('what the user left alone goes back as the server has it now', async () => {
    api.get.mockResolvedValue({ data: { ...LEGEND, address: 'New street', notes: 'Fresh' } })
    await save({ hobbies: 'Go' })
    expect(api.put).toHaveBeenCalledExactlyOnceWith('/projects/p-1/legend', {
      fullName: 'Persona Kit',
      dateOfBirth: null,
      address: 'New street',
      presentedRole: null,
      presentedStack: null,
      backstory: null,
      hobbies: 'Go',
      notes: 'Fresh',
    })
    expect(toast.success).toHaveBeenCalledWith('Легенду збережено')
  })

  it('a field changed on both sides is not written over', async () => {
    const now = { ...LEGEND, hobbies: 'Tennis' }
    api.get.mockResolvedValue({ data: now })
    const error = await save({ hobbies: 'Go', address: 'My street' })
    expect(error).toBeInstanceOf(LegendChangedError)
    expect(error).toMatchObject({ now, fields: ['hobbies'] })
    expect(api.put).not.toHaveBeenCalled()
    // The form says it, next to the fields.
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('the same change on both sides is no clash', async () => {
    api.get.mockResolvedValue({ data: { ...LEGEND, hobbies: 'Go' } })
    await save({ hobbies: 'Go' })
    expect(api.put.mock.calls[0]![1]).toMatchObject({ hobbies: 'Go' })
  })

  it('a first legend somebody else wrote meanwhile is not written over', async () => {
    expect(await save({ fullName: 'Another Name' }, null)).toMatchObject({ fields: ['fullName'] })
    expect(api.put).not.toHaveBeenCalled()
  })

  it('a first legend goes as it was typed', async () => {
    api.get.mockResolvedValue({ data: null })
    await save({ fullName: 'Another Name' }, null)
    expect(api.put.mock.calls[0]![1]).toMatchObject({ fullName: 'Another Name', hobbies: 'Chess' })
  })

  it.each([
    ['no answer', new Error('x'), 'Не вдалося звірити легенду з сервером. Нічого не надіслано.'],
    ['a refusal', REFUSED, 'Не вдалося зберегти легенду. Спробуйте ще раз'],
  ])('%s to that read: nothing is written, and the text says so', async (_what, error, text) => {
    api.get.mockRejectedValue(error)
    await save({ hobbies: 'Go' })
    expect(api.put).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(text)
  })
})

describe('another project while the first one is on its way', () => {
  it.each([
    ['a log entry', useAddLegendEntry, { text: 'Asked' }, 'post', 'legend'],
    ['the legend', useUpsertLegend, { values: { fullName: 'Kit' }, from: null }, 'put', 'legend'],
    ['a new password', useCreateCredential, { label: 'M', password: 'x' }, 'post', 'credentials'],
    [
      'a changed password',
      useUpdateCredential,
      { id: 'c-1', data: { label: 'M' } },
      'patch',
      'credentials',
    ],
    ['a deleted password', useDeleteCredential, 'c-1', 'delete', 'credentials'],
  ] as const)(
    '%s goes out for both, each with its own message',
    async (_name, hook, vars, verb, part) => {
      api.get.mockResolvedValue({ data: null })
      const answers: ((value: unknown) => void)[] = []
      api[verb].mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
      const client = new QueryClient()
      const refreshed = vi.spyOn(client, 'invalidateQueries')
      const { result, rerender } = renderHook(
        ({ projectId }) =>
          (hook as (id: string) => ReturnType<typeof useAddLegendEntry>)(projectId),
        {
          initialProps: { projectId: 'A' },
          wrapper: ({ children }) => (
            <QueryClientProvider client={client}>
              <I18nTestProvider>{children}</I18nTestProvider>
            </QueryClientProvider>
          ),
        },
      )
      act(() => result.current.mutate(vars as never))
      await waitFor(() => expect(answers).toHaveLength(1))
      rerender({ projectId: 'B' })
      // The button of B is not held by the write of A.
      expect(result.current.isPending).toBe(false)
      act(() => result.current.mutate(vars as never))
      await waitFor(() => expect(answers).toHaveLength(2))
      const urls = api[verb].mock.calls.map(([url]) => String(url))
      expect(urls[0]).toContain('/projects/A/')
      expect(urls[1]).toContain('/projects/B/')

      const told = () => refreshed.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey))
      const answer = part === 'legend' ? LEGEND : CREDENTIAL
      await act(async () => answers[0]!({ data: answer }))
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
      expect(told().every((key) => key?.includes('"A"') && !key.includes('"B"'))).toBe(true)
      await act(async () => answers[1]!({ data: answer }))
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2))
      expect(told().at(-1)).toContain('"B"')
    },
  )

  it.each([
    ['a shown password', useRevealCredential, 'c-1'],
    ['a shown one of a user', useRevealUserCredential, 'c-1'],
    ['a changed one of a user', useUpdateUserCredential, { id: 'c-1', data: { label: 'M' } }],
  ] as const)('%s does not hold the button of the next one', async (_name, hook, vars) => {
    const client = new QueryClient()
    for (const verb of ['get', 'patch'] as const) api[verb].mockReturnValue(new Promise(() => {}))
    const { result, rerender } = renderHook(
      ({ id }) => (hook as unknown as (id: string) => ReturnType<typeof useDeleteCredential>)(id),
      {
        initialProps: { id: 'A' },
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>
            <I18nTestProvider>{children}</I18nTestProvider>
          </QueryClientProvider>
        ),
      },
    )
    act(() => result.current.mutate(vars as never))
    await waitFor(() => expect(result.current.isPending).toBe(true))
    rerender({ id: 'B' })
    expect(result.current.isPending).toBe(false)
  })
})
