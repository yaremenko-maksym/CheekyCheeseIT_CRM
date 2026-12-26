/** The undo of a change made in an application that lies over the page, with the real messages. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UploadIndicator } from '@/components/shell/UploadIndicator'
import { clearSnackbars, FEEDBACK_TIMING, snackbar, undoToast } from '@/lib/undo-toast'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ApplicationPanel } from '../components/ApplicationPanel'
import { makeApplication } from './fake-api'

const env = vi.hoisted(() => ({ docked: false }))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<typeof import('@/hooks/use-device-class')>()),
  useDeviceClass: () => 'tablet',
  useMediaQuery: () => env.docked,
}))

const undo = vi.fn(async () => {})
const first = makeApplication()
const change = (subject = first.id) =>
  act(() => undoToast({ message: msg`Статус відгуку змінено`, subject, undo }))
const second = makeApplication({ id: '99999999-9999-4999-8999-999999999999', fullName: 'Second' })
const actions = {
  of: () => ({ state: undefined, blocked: false, check: vi.fn() }),
  statusOf: () => 'NEW' as const,
  setStatus: vi.fn(),
  remove: vi.fn(),
}

function show() {
  const client = new QueryClient()
  const ui = (open: boolean, application = first) => (
    <QueryClientProvider client={client}>
      <ApplicationPanel
        vacancyId="v"
        application={application}
        open={open}
        canDelete
        actions={actions}
        onClose={vi.fn()}
      />
      <UploadIndicator />
    </QueryClientProvider>
  )
  const { rerender } = render(ui(true), { wrapper: I18nTestProvider })
  return (open: boolean, application = first) => rerender(ui(open, application))
}
const line = () => screen.getByTestId('application-undo')
const inPanel = () => within(line()).queryByRole('button', { name: 'Скасувати' })
const corner = () => screen.getByTestId('floating-stack')

beforeEach(async () => {
  env.docked = false
  undo.mockClear()
  await loadCatalog('uk')
})
afterEach(() => {
  act(() => clearSnackbars())
  vi.useRealTimers()
})

describe('the undo in the panel', () => {
  it('stands in the panel, announced in a region that was there before it', () => {
    show()
    const region = within(line()).getByRole('status')
    expect(region).toBeEmptyDOMElement()
    expect(line()).not.toHaveAttribute('data-shown')
    change()
    expect(region).toHaveTextContent('Статус відгуку змінено')
    expect(line()).toHaveAttribute('data-shown', '')
    act(() => inPanel()!.focus())
    fireEvent.click(inPanel()!)
    expect(undo).toHaveBeenCalledTimes(1)
    expect(region).toBeEmptyDOMElement()
    expect(inPanel()).toBeNull()
    expect(corner()).not.toHaveTextContent('Статус відгуку змінено')
    // the pressed button is gone, the focus is not
    expect(screen.getByText('Відгук')).toHaveFocus()
  })

  it('a second change offers the way back of the second one', () => {
    show()
    const other = vi.fn(async () => {})
    change()
    act(() => undoToast({ message: msg`Статус відгуку змінено`, subject: first.id, undo: other }))
    fireEvent.click(inPanel()!)
    expect(other).toHaveBeenCalledTimes(1)
    expect(undo).not.toHaveBeenCalled()
  })

  it('the way back of the first change is a new button, quiet anew under the same finger', () => {
    show()
    change()
    change()
    const pressed = inPanel()!
    fireEvent.click(pressed)
    expect(pressed).not.toBeInTheDocument()
    expect(inPanel()).toBeInTheDocument()
  })

  it('a finger that came down before the button could take it does nothing, lifted late too', () => {
    show()
    change()
    fireEvent.pointerDown(document.body)
    fireEvent.click(inPanel()!, { detail: 1 })
    expect(undo).not.toHaveBeenCalled()
    fireEvent.pointerDown(inPanel()!)
    fireEvent.click(inPanel()!, { detail: 1 })
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it('so it is in the corner', () => {
    env.docked = true
    show()
    change()
    const button = within(corner()).getByRole('button', { name: 'Скасувати' })
    fireEvent.pointerDown(document.body)
    fireEvent.click(button, { detail: 1 })
    expect(undo).not.toHaveBeenCalled()
    fireEvent.pointerDown(button)
    fireEvent.click(button, { detail: 1 })
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it('unused, it goes on in the corner once the panel closes, for its whole window, once', async () => {
    vi.useFakeTimers()
    const panel = show()
    change()
    act(() => vi.advanceTimersByTime(30_000))
    expect(inPanel()).toBeInTheDocument()
    panel(false)
    // the messages hear of the closed panel
    await act(() => vi.advanceTimersByTimeAsync(0))
    act(() => vi.advanceTimersByTime(FEEDBACK_TIMING.undoWindowMs - 1))
    expect(within(corner()).getAllByText('Скасувати')).toHaveLength(1)
    act(() => vi.advanceTimersByTime(1))
    expect(within(corner()).queryByText('Скасувати')).toBeNull()
  })

  it('is not offered in the panel of another application', () => {
    const panel = show()
    change()
    panel(false)
    panel(true, second)
    expect(inPanel()).toBeNull()
    expect(corner()).toHaveTextContent('Статус відгуку змінено')
  })

  it('an answer for the first one that comes while the second is open stays out of its panel', () => {
    const panel = show()
    panel(false)
    panel(true, second)
    change(first.id)
    expect(inPanel()).toBeNull()
    expect(corner()).toHaveTextContent('Статус відгуку змінено')
    change(second.id)
    expect(inPanel()).toBeInTheDocument()
  })

  it('stands again in the panel of its own application', () => {
    const panel = show()
    change()
    panel(false)
    panel(true)
    expect(inPanel()).toBeInTheDocument()
  })

  it('a message without a way back stays in the corner', () => {
    show()
    act(() => snackbar({ message: msg`Відгук видалено` }))
    expect(line()).not.toHaveAttribute('data-shown')
  })

  it('beside the page the corner is in reach, and the panel adds nothing', () => {
    env.docked = true
    show()
    change()
    expect(screen.queryByTestId('application-undo')).toBeNull()
    expect(corner()).toHaveTextContent('Статус відгуку змінено')
  })
})
