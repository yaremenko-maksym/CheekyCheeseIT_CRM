/**
 * S4 (PR #1593 round 1): a create refused with `MANAGER_USER_NOT_EXCLUSIVE` means the board
 * selector's `canWrite` is stale, so the dialog refetches it. Any other failure leaves it alone.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { post: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { CreateInterviewDialog } from '../CreateInterviewDialog'

const refusal = (code: string) => ({
  response: { data: { statusCode: 403, code, message: 'refused' } },
})

function renderDialog(onClose = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  render(
    <QueryClientProvider client={qc}>
      <I18nTestProvider>
        <CreateInterviewDialog
          open
          onClose={onClose}
          seniors={[]}
          defaultSeniorId="senior-1"
          isSenior
        />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  return invalidate
}

async function submitRefusedWith(code: string, onClose = vi.fn()) {
  vi.mocked(api.post).mockRejectedValueOnce(refusal(code))
  const invalidate = renderDialog(onClose)
  fireEvent.change(screen.getByPlaceholderText('Наприклад, Northwind Pay'), {
    target: { value: 'Acme' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Створити' }))
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  // the mutation settles after the rejected post; wait for its onError to have run
  await waitFor(() => expect(screen.getByRole('button', { name: 'Створити' })).toBeEnabled())
  return invalidate
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.post).mockReset()
  vi.mocked(toast.error).mockClear()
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

describe('CreateInterviewDialog — a refused create tells the user', () => {
  it('shows one error and keeps the dialog and the typed company', async () => {
    const onClose = vi.fn()
    await submitRefusedWith('INTERVIEW_NOT_FOUND', onClose)
    expect(vi.mocked(toast.error).mock.calls).toEqual([
      ['Співбесіду не знайдено. Оновіть сторінку.'],
    ])
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByPlaceholderText('Наприклад, Northwind Pay')).toHaveValue('Acme')
  })
})

describe('CreateInterviewDialog — client-side checks are localized', () => {
  const blurWith = (placeholder: string, value: string) => {
    renderDialog()
    const input = screen.getByPlaceholderText(placeholder)
    fireEvent.change(input, { target: { value } })
    fireEvent.blur(input)
  }

  it.each([
    ['Наприклад, Northwind Pay', 'a'.repeat(256), 'Один із текстів задовгий — скоротіть його'],
    ['Наприклад, Northwind Pay', '  ', 'Вкажіть назву компанії'],
    ['https://', 'nope', 'Введіть повне посилання, яке починається з https://'],
    ['https://meet.google.com/...', 'nope', 'Введіть повне посилання, яке починається з https://'],
  ])('%s', (placeholder, value, text) => {
    blurWith(placeholder, value)
    expect(screen.getByText(text)).toBeInTheDocument()
  })

  it.each([
    ['Наприклад, Northwind Pay', 'Acme'],
    ['https://', ''],
    ['https://', 'https://jobs.example/1'],
  ])('%s accepts «%s»', (placeholder, value) => {
    blurWith(placeholder, value)
    expect(screen.getByPlaceholderText(placeholder)).not.toHaveClass('border-destructive')
  })
})
