/**
 * An approval of a share is for the proposal on the screen. The API takes no id and no percent, so
 * the proposal is read again right before the request, in every place that offers the button.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { pendingAnswer, pendingShare } from '@/test/pending-share'

const { api, toast } = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ api }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role: 'SENIOR' } }),
}))

import { SeniorShareApprovalActions } from '@/components/pending/SeniorShareApprovalActions'
import { useApproveSeniorShareChange } from '@/hooks/use-user-profile'
import { clearWrites } from '@/routes/_authenticated/projects/project-writes'
import { PendingShareApprovalBanner } from '@/routes/_authenticated/projects/ProjectApprovalBanners'

const ID = 'b0000000-0000-4000-8000-000000000001'
const FIRST = 'c0000000-0000-4000-8000-000000000001'
const SECOND = 'c0000000-0000-4000-8000-000000000002'
const CHANGED =
  'Пропозиція щодо частки змінилася. Підтвердження не надіслано. Перегляньте поточні дані.'
const UNREAD =
  'Не вдалося перевірити пропозицію. Підтвердження не надіслано. Спробуйте ще раз трохи пізніше.'

type Scope = 'user' | 'project'
const row = (scope: Scope, percent: number, approvalId = FIRST) =>
  pendingShare(scope, ID, percent, approvalId)
const proposal = (percent: number | null, effective = percent ?? 26) => ({
  percent,
  effectivePercentAfterApproval: effective,
  approverId: 'viewer-1',
  approverName: 'Anna Kit',
})
const lists = pendingAnswer
const failure = (status: number) => ({ isAxiosError: true, response: { status, data: {} } })

function Profile() {
  const approve = useApproveSeniorShareChange('user', ID, { percent: 40 })
  return <button onClick={() => approve.mutate()}>Підтвердити</button>
}

/** The same project may also wait for an answer of another kind. */
const projectApproval = {
  ...pendingShare('project', ID, 40, SECOND),
  kind: 'PROJECT_APPROVAL',
  titleKind: 'PROJECT_APPROVAL',
  actions: ['approve', 'reject', 'open'],
  viewerSharePercent: null,
  seniorName: null,
}

const inList = (scope: Scope) => ({
  screen: () => (
    <SeniorShareApprovalActions scope={scope} id={ID} approvalId={FIRST} percent={40} />
  ),
  url:
    scope === 'user' ? `/users/${ID}/senior-share/approve` : `/projects/${ID}/senior-share/approve`,
  read: '/pending',
  same: lists(
    projectApproval,
    row(scope === 'user' ? 'project' : 'user', 15, SECOND),
    row(scope, 40),
  ),
  others: [
    ['another percent', lists(row(scope, 20))],
    ['the same percent proposed anew', lists(row(scope, 40, SECOND))],
    ['no proposal any more', lists()],
    ['only the proposal of somebody else', lists(row(scope === 'user' ? 'project' : 'user', 40))],
  ],
})
const PLACES = {
  'a row of the decisions, a project': inList('project'),
  'a row of the decisions, a person': inList('user'),
  'the page of the project': {
    screen: () => (
      <PendingShareApprovalBanner projectId={ID} currentPercent={26} pending={proposal(40)} />
    ),
    url: `/projects/${ID}/senior-share/approve`,
    read: `/projects/${ID}`,
    same: { data: { id: ID, pendingSeniorShare: proposal(40) } },
    others: [
      ['another percent', { data: { id: ID, pendingSeniorShare: proposal(20) } }],
      [
        'no own share, the same number',
        { data: { id: ID, pendingSeniorShare: proposal(null, 40) } },
      ],
      [
        'another result of the same percent',
        { data: { id: ID, pendingSeniorShare: proposal(40, 35) } },
      ],
      ['no proposal any more', { data: { id: ID, pendingSeniorShare: null } }],
    ],
  },
  'the profile': {
    screen: () => <Profile />,
    url: `/users/${ID}/senior-share/approve`,
    read: '/pending',
    same: lists(row('user', 40)),
    others: [
      ['another percent', lists(row('user', 20))],
      ['the proposal of another person', lists(pendingShare('user', SECOND, 40, FIRST))],
      ['no proposal any more', lists()],
    ],
  },
} satisfies Record<
  string,
  { screen: () => React.ReactNode; url: string; read: string; same: object; others: unknown[] }
>

function show(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const asked = vi.spyOn(client, 'invalidateQueries')
  const { unmount } = render(<QueryClientProvider client={client}>{node}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  })
  return {
    leave: unmount,
    readAnew: () => asked.mock.calls.map(([filters]) => filters!.queryKey![0]),
  }
}
const approve = () => screen.getByRole('button', { name: 'Підтвердити' })

beforeEach(async () => {
  await loadCatalog('uk')
  vi.resetAllMocks()
  clearWrites()
  api.post.mockResolvedValue({ data: {} })
})
afterEach(() => vi.restoreAllMocks())

describe.each(Object.entries(PLACES))('%s', (_name, place) => {
  it('the proposal is the one on the screen: one approval goes, after the read', async () => {
    api.get.mockResolvedValue(place.same)
    show(place.screen())
    await userEvent.click(approve())
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(api.get.mock.calls).toEqual([[place.read]])
    expect(api.post.mock.calls).toEqual([[place.url]])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each(place.others as [string, object][])(
    '%s on the server: nothing goes, the page is read anew and says to look again',
    async (_what, answer) => {
      api.get.mockResolvedValue(answer)
      const { readAnew } = show(place.screen())
      await userEvent.click(approve())
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
      expect(toast.error.mock.calls[0]![0]).toBe(CHANGED)
      expect(api.post).not.toHaveBeenCalled()
      expect(toast.success).not.toHaveBeenCalled()
      expect(readAnew()).toContain('pending')
    },
  )
})

describe.each(Object.entries(PLACES).filter(([name]) => name !== 'the profile'))(
  '%s, the read before the approval fails',
  (_name, place) => {
    it.each([
      ['no answer', new Error('Network Error')],
      ['a broken server', failure(502)],
    ])('%s: nothing goes, and «Повторити» does it all again', async (_what, error) => {
      api.get.mockRejectedValue(error)
      show(place.screen())
      await userEvent.click(approve())
      const block = await screen.findByTestId('share-approve-unread')
      expect(block).toHaveTextContent(UNREAD)
      expect(toast.error).not.toHaveBeenCalled()
      expect(api.post).not.toHaveBeenCalled()
      expect(screen.queryByTestId('project-write-unanswered')).toBeNull()

      let answer!: (value: object) => void
      api.get.mockReturnValue(new Promise((resolve) => (answer = resolve)))
      const again = within(block).getByRole('button', { name: 'Повторити' })
      expect(again).not.toHaveAttribute('aria-busy')
      await userEvent.click(again)
      // The block keeps its place and its focus until the answer is here.
      expect(again).toHaveAttribute('aria-busy', 'true')
      expect(again).toHaveFocus()
      await userEvent.click(again)
      await act(async () => answer(place.same))
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
      expect(api.post.mock.calls).toEqual([[place.url]])
      expect(screen.queryByTestId('share-approve-unread')).toBeNull()
    })

    it('a refusal to that read is a refusal, and nothing goes', async () => {
      api.get.mockRejectedValue(failure(404))
      show(place.screen())
      await userEvent.click(approve())
      await waitFor(() =>
        expect(toast.error.mock.calls.map(([text]) => text)).toEqual([
          'Пропозиція недоступна: вона застаріла або адресована не вам. Оновіть сторінку.',
        ]),
      )
      expect(api.post).not.toHaveBeenCalled()
      expect(screen.queryByTestId('share-approve-unread')).toBeNull()
    })
  },
)

describe('an approval that was not sent because the read failed', () => {
  const said = () => toast.error.mock.calls.map(([text]) => String(text).replace('\n', ' '))

  it.each(Object.entries(PLACES))(
    '%s: the person has left the page, a toast tells',
    async (_, place) => {
      let fail!: (error: Error) => void
      api.get.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))
      const { leave } = show(place.screen())
      await userEvent.click(approve())
      leave()
      await act(async () => fail(new Error('Network Error')))
      await waitFor(() => expect(said()).toEqual([UNREAD]))
      expect(api.post).not.toHaveBeenCalled()
    },
  )

  it('the profile has no block for it, so the toast tells there too, once', async () => {
    api.get.mockRejectedValue(new Error('Network Error'))
    show(PLACES['the profile'].screen())
    await userEvent.click(approve())
    await waitFor(() => expect(said()).toEqual([UNREAD]))
  })
})

it('reads as English', async () => {
  await loadCatalog('en')
  api.get.mockResolvedValue(lists())
  show(PLACES['a row of the decisions, a project'].screen())
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      'The share proposal has changed. The approval was not sent. Review the current details.',
    ),
  )
})
