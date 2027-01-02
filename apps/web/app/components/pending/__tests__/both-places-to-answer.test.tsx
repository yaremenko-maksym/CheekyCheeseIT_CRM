/** Home and `/pending` answer the same proposal: the same promises hold in both, with the real hooks. */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PendingItem, PendingItemOrUnknown } from '@crm/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { usePendingItems } from '@/hooks/use-pending-items'
import { PendingProjectApprovalsPanel } from '@/routes/_authenticated/routing/components/PendingProjectApprovalsPanel'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { pendingAnswer, pendingShare } from '@/test/pending-share'
import { PendingItemRow } from '../PendingItemRow'

const { get, post, toast } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ api: { post, get } }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

const ID = 'b0000000-0000-4000-8000-000000000001'
const APPROVAL_ID = 'c0000000-0000-4000-8000-000000000001'
const PROJECT = {
  kind: 'PROJECT_APPROVAL',
  subjectType: 'PROJECT',
  subjectId: ID,
  approvalId: APPROVAL_ID,
  titleKind: 'PROJECT_APPROVAL',
  titleParams: { projectName: 'Acme' },
  proposedBy: 'Ihor Demo',
  createdAt: '2026-12-01T10:00:00.000Z',
  actions: ['approve', 'reject', 'open'],
  link: `/projects/${ID}`,
  viewerSharePercent: 30,
  seniorName: null,
} as unknown as PendingItem

const row = (item: object) => (
  <PendingItemRow
    item={item as PendingItemOrUnknown}
    zone="mine"
    onActed={vi.fn()}
    onRejectStateChange={vi.fn()}
  />
)
const PLACES = {
  Home: (
    <PendingProjectApprovalsPanel
      items={{ mine: [PROJECT], data: {} } as unknown as ReturnType<typeof usePendingItems>}
      columns={4}
    />
  ),
  '/pending': row(PROJECT),
}
function show(ui: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  })
}

const noAnswer = () => Object.assign(new Error('Network Error'), { isAxiosError: true })
const connection = (online: boolean) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
  act(() => onlineManager.setOnline(online))
}
/** A write that waits for the connection would leave a microtask or two after it is back. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))

beforeEach(async () => {
  await loadCatalog('uk')
  vi.resetAllMocks()
  post.mockResolvedValue({ data: { status: 'ACTIVE' } })
})
afterEach(() => {
  vi.restoreAllMocks()
  act(() => onlineManager.setOnline(true))
})

describe.each(Object.entries(PLACES))('a project, answered in %s', (_place, ui) => {
  const approve = () => screen.getByTestId(`project-approval-approve-${ID}`)

  it('two presses before the next render are one request and one message', async () => {
    show(ui)
    act(() => {
      approve().click()
      approve().click()
    })
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(post.mock.calls).toEqual([[`/projects/${ID}/approve`]])
  })

  it('no answer: says so, and sends nothing by itself when the connection is back', async () => {
    post.mockRejectedValueOnce(noAnswer())
    show(ui)
    await userEvent.click(approve())
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    connection(false)
    connection(true)
    await settle()
    expect(post).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('a press without a connection is not sent later', async () => {
    show(ui)
    connection(false)
    await userEvent.click(approve())
    connection(true)
    await settle()
    expect(post).not.toHaveBeenCalled()
  })
})

/** Home asks about projects only; a share is answered on `/pending`. */
describe('a share, answered in /pending', () => {
  const SHARE = pendingShare('project', ID, 40, APPROVAL_ID)
  const approve = () => screen.getByTestId(`senior-share-approve-project-${ID}`)

  it('the proposal is read again before the one request', async () => {
    get.mockResolvedValue(pendingAnswer(SHARE))
    show(row(SHARE))
    act(() => {
      approve().click()
      approve().click()
    })
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(get.mock.calls[0]).toEqual(['/pending'])
    expect(get.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[0]!)
  })

  it('another percent by then: nothing is approved', async () => {
    get.mockResolvedValue(pendingAnswer({ ...SHARE, pendingPercent: 20 }))
    show(row(SHARE))
    await userEvent.click(approve())
    expect(
      await screen.findByText(/Пропозиція щодо частки змінилася\. Підтвердження не надіслано\./),
    ).toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()
  })

  it('Home shows no share', () => {
    show(
      <PendingProjectApprovalsPanel
        items={{ mine: [SHARE], data: {} } as unknown as ReturnType<typeof usePendingItems>}
        columns={4}
      />,
    )
    expect(screen.queryByTestId('pending-project-approvals-panel')).not.toBeInTheDocument()
  })
})
