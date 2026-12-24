/** P-M-5: what is pressed without a connection is refused at once and is not sent after it is back. */
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SeniorAvailabilitySection } from '@/components/senior-availability/SeniorAvailabilitySection'
import { useUpdateNotificationPreference } from '@/hooks/use-notification-preferences'
import {
  useApproveSeniorShareChange,
  useArchiveUser,
  useChangePersonalEmail,
  useRejectSeniorShareChange,
  useResendPersonalEmailInvite,
} from '@/hooks/use-user-profile'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { AdminNoteDialog } from '../admin-actions/AdminNoteDialog'
import {
  useMarkContractReady,
  useResetContractToTemplate,
  useRevertContract,
  useSaveContractBody,
  useSaveContractCustomValues,
} from '../contract/useEmployeeContract'

const http = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN' } }),
  isStillSignedInAs: () => Promise.resolve(true),
}))
vi.mock('@tanstack/react-router', () => ({ useBlocker: () => ({ status: 'idle' }) }))

const REFUSAL = 'Немає з’єднання, нічого не надіслано. Спробуйте ще раз, коли воно з’явиться.'

const Approve = () => {
  const { mutate } = useApproveSeniorShareChange('user', 'u1')
  return <button onClick={() => mutate()}>send</button>
}
const Reject = () => {
  const { mutate } = useRejectSeniorShareChange('project', 'p1')
  return <button onClick={() => mutate('Ні')}>send</button>
}
const Switch = () => {
  const { mutate } = useUpdateNotificationPreference()
  return (
    <button onClick={() => mutate({ type: 'TRANSACTION_ADDED', emailEnabled: false })}>send</button>
  )
}
/** A button that sends what the hook gives it. */
const send = (useSend: () => () => void) => {
  const Send = () => <button onClick={useSend()}>send</button>
  return <Send />
}
const contractWrites = [
  ['the text of a contract', () => useSaveContractBody('u1').mutate.bind(null, 'Текст')],
  ['a contract that is ready', () => useMarkContractReady('u1').mutate.bind(null, undefined)],
  ['a contract back to a draft', () => useRevertContract('u1').mutate.bind(null, 'SIGNED')],
  [
    'a contract from the template',
    () => useResetContractToTemplate('u1').mutate.bind(null, undefined),
  ],
  [
    'the values of a contract',
    () => useSaveContractCustomValues('u1').mutate.bind(null, { a: 'b' }),
  ],
] as const
const personWrites = [
  ['the archive of a profile', () => useArchiveUser('u1').mutate.bind(null, undefined)],
  [
    'an invitation sent again',
    () => useResendPersonalEmailInvite('u1').mutate.bind(null, undefined),
  ],
  ['a personal email', () => useChangePersonalEmail('u1').mutate.bind(null, null)],
] as const

let client: QueryClient
const show = (ui: React.ReactElement) =>
  render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })
const offline = () => act(() => onlineManager.setOnline(false))
/** The connection is back: whatever waited for it would go now. */
const reconnect = () =>
  act(async () => {
    onlineManager.setOnline(true)
    await client.resumePausedMutations()
  })
const nothingSent = () => {
  for (const write of [http.patch, http.post, http.put, http.delete])
    expect(write).not.toHaveBeenCalled()
}
/** Pressed offline, then back online: @returns the text of the one refusal. */
async function refusalOf(ui: React.ReactElement) {
  show(ui)
  offline()
  fireEvent.click(screen.getByText('send'))
  await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
  await reconnect()
  nothingSent()
  return vi.mocked(toast.error).mock.lastCall?.[0]
}

beforeEach(async () => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  http.get.mockReset().mockResolvedValue({ data: null })
  for (const write of [http.patch, http.post, http.put, http.delete]) {
    write.mockReset().mockResolvedValue({ data: {} })
  }
  vi.mocked(toast.error).mockReset()
  await loadCatalog('uk')
})
afterEach(() => onlineManager.setOnline(true))

it('a section save: the form says that nothing was sent, and keeps what was typed', async () => {
  show(<AdminNoteDialog userId="u1" currentNote={null} onClose={vi.fn()} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Дзвонити зранку' } })
  offline()
  fireEvent.click(screen.getByTestId('section-edit-save'))
  expect(await screen.findByTestId('section-edit-error')).toHaveTextContent(REFUSAL)
  expect(screen.getByRole('textbox')).toHaveValue('Дзвонити зранку')
  await reconnect()
  nothingSent()

  fireEvent.click(screen.getByTestId('section-edit-save'))
  await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
})

it.each([
  ['an approval of a share', <Approve key="a" />, REFUSAL],
  ['a rejection of a share', <Reject key="r" />, REFUSAL],
  ['a notification switch', <Switch key="s" />, `Не вдалося зберегти налаштування. ${REFUSAL}`],
])('%s', async (_, ui, message) => {
  expect(await refusalOf(ui)).toBe(message)
})

it.each([...contractWrites, ...personWrites])('%s', async (_, useSend) => {
  expect(await refusalOf(send(useSend))).toBe(REFUSAL)
})
it('the availability of a senior', async () => {
  show(<SeniorAvailabilitySection userId="u1" canEdit />)
  fireEvent.click(await screen.findByTestId('senior-availability-status-busy'))
  offline()
  fireEvent.click(screen.getByTestId('senior-availability-save'))
  await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(REFUSAL))
  await reconnect()
  nothingSent()
})
