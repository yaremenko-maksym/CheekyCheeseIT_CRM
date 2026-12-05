/**
 * S4 (PR #1593 round 1): a create refused with `MANAGER_USER_NOT_EXCLUSIVE` means the board
 * selector's `canWrite` is stale, so the dialog refetches it. Any other failure leaves it alone.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { post: vi.fn() } }))

import { api } from '@/lib/axios'
import { CreateInterviewDialog } from '../CreateInterviewDialog'

const refusal = (code: string) => ({
  response: { data: { statusCode: 403, code, message: 'refused' } },
})

async function submitRefusedWith(code: string) {
  vi.mocked(api.post).mockRejectedValueOnce(refusal(code))
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  render(
    <QueryClientProvider client={qc}>
      <I18nTestProvider>
        <CreateInterviewDialog
          open
          onClose={vi.fn()}
          seniors={[]}
          defaultSeniorId="senior-1"
          isSenior
        />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  fireEvent.change(screen.getByPlaceholderText('Назва компанії'), { target: { value: 'Acme' } })
  fireEvent.click(screen.getByRole('button', { name: 'Створити' }))
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  // the mutation settles after the rejected post; wait for its onError to have run
  await waitFor(() => expect(screen.getByRole('button', { name: 'Створити' })).toBeEnabled())
  return invalidate
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.post).mockReset()
})

describe('CreateInterviewDialog — a refused create', () => {
  it('MANAGER_USER_NOT_EXCLUSIVE refetches the board selector', async () => {
    const invalidate = await submitRefusedWith('MANAGER_USER_NOT_EXCLUSIVE')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['interviews', 'seniors'] })
  })

  it('another refusal does not touch the selector', async () => {
    const invalidate = await submitRefusedWith('INTERVIEW_NOT_FOUND')
    expect(invalidate).not.toHaveBeenCalled()
  })
})
