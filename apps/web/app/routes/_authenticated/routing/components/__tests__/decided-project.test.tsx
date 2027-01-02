/** What stands in the place of a decided card, and when the cards after it take a press. */
import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PendingItem } from '@crm/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { usePendingItems } from '@/hooks/use-pending-items'
import { approveAnswer } from '@/hooks/use-project-approvals'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { PendingProjectApprovalsPanel } from '../PendingProjectApprovalsPanel'
import { DECIDED_MS, QUIET_MS } from '../use-quiet-list'

interface Options {
  onSuccess: (project: { status: string }) => void
  onError: (error: unknown) => void
}
const approve = vi.hoisted(() => vi.fn<(id: string, options: Options) => void>())
const reject = vi.hoisted(() => vi.fn<(input: unknown, options: Options) => void>())
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/hooks/use-project-approvals', async (original) => ({
  ...(await original<typeof import('@/hooks/use-project-approvals')>()),
  useApproveProjectDraft: () => ({ mutate: approve, isPending: false, isError: false }),
  useRejectProjectDraft: () => ({ mutate: reject, isPending: false, isError: false }),
}))

const item = (id: string) =>
  ({
    kind: 'PROJECT_APPROVAL',
    subjectId: id,
    titleParams: { projectName: `Project ${id}` },
    proposedBy: 'Someone',
    approvalId: `approval-${id}`,
    viewerSharePercent: 26,
    seniorName: null,
  }) as unknown as PendingItem

function show(...ids: string[]) {
  const client = new QueryClient()
  const ui = (mine: string[]) => (
    <QueryClientProvider client={client}>
      <PendingProjectApprovalsPanel
        items={{ mine: mine.map(item), data: {} } as unknown as ReturnType<typeof usePendingItems>}
        columns={4}
      />
    </QueryClientProvider>
  )
  const { rerender } = render(ui(ids), { wrapper: I18nTestProvider })
  return (...next: string[]) => rerender(ui(next))
}

const card = (id: string) => screen.getByTestId(`pending-project-approval-${id}`)
const cards = () =>
  screen
    .queryAllByTestId(/^pending-project-approval-/)
    .map((el) => el.getAttribute('data-testid')!.slice(-1))
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))
/** A press as the browser sends it: with the time on the clock of the page. */
const press = (name: 'approve' | 'reject', id: string) => {
  const button = screen.getByTestId(`project-approval-${name}-${id}`)
  for (const type of ['pointerDown', 'pointerUp', 'click'] as const) {
    const event = createEvent[type](button)
    Object.defineProperty(event, 'timeStamp', { value: performance.now() })
    fireEvent(button, event)
  }
}
const confirm = (id: string) => {
  press('approve', id)
  act(() => {
    // The hook says the answer, then the caller hears of it.
    approveAnswer(`Project ${id}`).onSuccess({ status: 'ACTIVE' })
    approve.mock.lastCall![1].onSuccess({ status: 'ACTIVE' })
  })
}
const asked = () => approve.mock.calls.map(([id]) => id)

beforeEach(async () => {
  await loadCatalog('uk')
  approve.mockReset()
  for (const spy of Object.values(toast)) spy.mockReset()
  reject.mockReset()
  vi.useFakeTimers()
  // React takes the time 0 of an event for none.
  vi.advanceTimersByTime(1)
})
afterEach(() => vi.useRealTimers())

describe('a decided project', () => {
  it('keeps its place with the result and no buttons, then goes', () => {
    show('1', '2')
    confirm('1')
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.info).not.toHaveBeenCalled()
    expect(cards()).toEqual(['1', '2'])
    expect(card('1')).toHaveTextContent('Підтверджено')
    expect(within(card('1')).queryAllByRole('button')).toEqual([])
    pass(DECIDED_MS - 1)
    expect(cards()).toEqual(['1', '2'])
    pass(1)
    expect(cards()).toEqual(['2'])
  })

  it('the cards after it take no press for a moment once they moved up, then they do', () => {
    show('1', '2')
    confirm('1')
    pass(DECIDED_MS)
    pass(QUIET_MS - 1)
    press('approve', '2')
    expect(asked()).toEqual(['1'])
    pass(1)
    press('approve', '2')
    expect(asked()).toEqual(['1', '2'])
  })

  it('while nothing has moved the next one is decided at once', () => {
    show('1', '2')
    confirm('1')
    press('approve', '2')
    expect(asked()).toEqual(['1', '2'])
  })

  it('two of them keep their places through a new list, and each goes in its own time', () => {
    const list = show('1', '2', '3')
    confirm('3')
    pass(1000)
    confirm('1')
    list('2', '4')
    expect(cards()).toEqual(['1', '2', '3', '4'])
    pass(DECIDED_MS - 1000)
    expect(cards()).toEqual(['1', '2', '4'])
    pass(1000)
    expect(cards()).toEqual(['2', '4'])
  })

  it('one that goes from above moves the place of one below', () => {
    const list = show('1', '2', '3')
    confirm('1')
    pass(1000)
    confirm('3')
    list('2', '4')
    pass(DECIDED_MS - 1000)
    expect(cards()).toEqual(['2', '3', '4'])
  })

  it('says that it was rejected', () => {
    show('1')
    press('reject', '1')
    fireEvent.change(screen.getByTestId('project-approval-reject-reason'), {
      target: { value: 'No' },
    })
    fireEvent.click(screen.getByTestId('project-approval-reject-submit'))
    act(() => reject.mock.lastCall![1].onSuccess({ status: 'DRAFT' }))
    expect(card('1')).toHaveTextContent('Відхилено')
    expect(card('1')).not.toHaveTextContent('Підтверджено')
  })

  it('says that the question had been answered before', () => {
    show('1')
    press('approve', '1')
    const data = { statusCode: 409, code: 'APPROVAL_ALREADY_DECIDED', message: 'taken' }
    const taken = { isAxiosError: true, response: { status: 409, data } }
    act(() => approve.mock.lastCall![1].onError(taken))
    expect(card('1')).toHaveTextContent('Рішення вже ухвалено')
    // for a screen reader, as the other two are
    expect(toast.info.mock.calls).toEqual([['Рішення вже ухвалено']])
  })

  it('reads in English', async () => {
    await loadCatalog('en')
    show('1')
    confirm('1')
    expect(card('1')).toHaveTextContent('Confirmed')
  })
})

describe('the quiet of the list', () => {
  it('starts when a card leaves by itself, and when the list did not move it does not', () => {
    const list = show('1', '2', '3')
    list('1', '2', '3')
    press('approve', '3')
    expect(asked()).toEqual(['3'])
    list('2', '3')
    press('approve', '2')
    expect(asked()).toEqual(['3'])
  })

  it('does not start with the first cards', () => {
    const list = show()
    list('1')
    press('approve', '1')
    expect(asked()).toEqual(['1'])
  })

  it('does not reach the form of a rejection that is open when a card leaves', () => {
    show('1', '2')
    confirm('1')
    press('reject', '2')
    fireEvent.change(screen.getByTestId('project-approval-reject-reason'), {
      target: { value: 'No' },
    })
    pass(DECIDED_MS)
    expect(cards()).toEqual(['2'])
    fireEvent.click(screen.getByTestId('project-approval-reject-submit'), { detail: 1 })
    expect(reject).toHaveBeenCalledTimes(1)
  })

  it('starts when the form of a rejection closes over the buttons', () => {
    show('1')
    press('reject', '1')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    press('approve', '1')
    expect(asked()).toEqual([])
    pass(QUIET_MS)
    press('approve', '1')
    expect(asked()).toEqual(['1'])
  })
})
