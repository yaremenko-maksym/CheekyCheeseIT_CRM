/** The two answers to a proposed share while a request runs: busy, once only, the label stays. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { PendingBaseShareBanner } from '../PendingBaseShareBanner'

const { post } = vi.hoisted(() => ({ post: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: { post } }))

beforeEach(async () => {
  post.mockReset().mockReturnValue(new Promise(() => {}))
  await loadCatalog('uk')
  render(
    <PendingBaseShareBanner
      userId="u1"
      currentPercent={26}
      pending={{
        percent: 30,
        effectivePercentAfterApproval: 30,
        approverId: 'u1',
        approverName: 'Олег Ткач',
      }}
    />,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={new QueryClient()}>
          <I18nTestProvider>{children}</I18nTestProvider>
        </QueryClientProvider>
      ),
    },
  )
})

const idle = (button: HTMLElement) => {
  expect(button).not.toHaveAttribute('aria-disabled')
  expect(button).not.toHaveAttribute('aria-busy')
  expect(button.innerHTML).not.toContain('<svg')
}
const busy = (button: HTMLElement) => {
  expect(button).toHaveAttribute('aria-disabled', 'true')
  expect(button).toHaveAttribute('aria-busy', 'true')
  expect(button.innerHTML).toContain('<svg')
}

it('approving', async () => {
  const approve = screen.getByRole('button', { name: 'Підтвердити' })
  const reject = screen.getByRole('button', { name: 'Відхилити' })
  idle(approve)
  idle(reject)
  await userEvent.click(approve)
  await waitFor(() => busy(approve))
  expect(approve).toHaveTextContent('Підтвердити')
  expect(reject).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(approve)
  fireEvent.click(reject)
  expect(post).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('rejecting needs a reason', async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Відхилити' }))
  const confirm = screen.getByTestId('pending-base-share-reject-confirm')
  expect(screen.getByLabelText('Причина відмови *')).toHaveValue('')
  expect(confirm).toBeDisabled()
  await userEvent.type(screen.getByLabelText('Причина відмови *'), 'Ні')
  idle(confirm)
  await userEvent.click(confirm)
  await waitFor(() => busy(confirm))
  fireEvent.click(confirm)
  expect(post).toHaveBeenCalledTimes(1)
})

it('a rejection on its way holds the approval too, after its dialog is closed (P-M-6)', async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Відхилити' }))
  await userEvent.type(screen.getByLabelText('Причина відмови *'), 'Ні')
  await userEvent.click(screen.getByTestId('pending-base-share-reject-confirm'))
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const approve = screen.getByRole('button', { name: 'Підтвердити' })
  expect(approve).toHaveAttribute('aria-disabled', 'true')
  expect(approve).not.toHaveAttribute('aria-busy')
  fireEvent.click(approve)
  // The answer is one for the whole app: the same banner on another mount waits as well.
  expect(post).toHaveBeenCalledTimes(1)
  expect(post.mock.calls[0]![0]).toBe('/users/u1/senior-share/reject')
})
