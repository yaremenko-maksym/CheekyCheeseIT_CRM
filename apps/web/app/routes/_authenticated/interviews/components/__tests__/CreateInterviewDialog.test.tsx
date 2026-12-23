/**
 * Stage A L6: the create form gains «Стадія». The API creates every card in HR_SCREEN, so another
 * stage is a create followed by a move; a failed move leaves the created card in HR_SCREEN.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { post: vi.fn(), patch: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
// The side-panel presentation; the not-exclusive suite runs whatever jsdom's matchMedia yields.
vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => 'desktop' }))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { CreateInterviewDialog } from '../CreateInterviewDialog'

const SENIORS = [
  { id: 'senior-1', displayName: 'Андрій Кравчук' },
  { id: 'senior-2', displayName: 'Оксана Мельник' },
]

function renderDialog({ isSenior = true, onClose = vi.fn(), defaultSeniorId = 'senior-1' } = {}) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  render(
    <QueryClientProvider client={qc}>
      <I18nTestProvider>
        <CreateInterviewDialog
          open
          onClose={onClose}
          seniors={SENIORS}
          defaultSeniorId={defaultSeniorId}
          isSenior={isSenior}
        />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  return { invalidate, onClose }
}

const created = { data: { id: 'iv-1', stage: 'HR_SCREEN' } }

async function openStagePicker() {
  await userEvent.click(screen.getByLabelText('Стадія'))
  return screen.findAllByRole('option')
}

async function fillAndSubmit(stageLabel?: string) {
  fireEvent.change(screen.getByLabelText(/Назва компанії/), { target: { value: 'Acme' } })
  if (stageLabel) {
    await openStagePicker()
    await userEvent.click(screen.getByRole('option', { name: stageLabel }))
  }
  fireEvent.click(screen.getByRole('button', { name: 'Створити' }))
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.post).mockReset()
  vi.mocked(api.patch).mockReset()
  vi.mocked(toast.error).mockClear()
})

describe('CreateInterviewDialog — initial focus', () => {
  it('opens with the focus in the first field, not on the close button', async () => {
    renderDialog()
    await waitFor(() => expect(screen.getByLabelText(/Назва компанії/)).toHaveFocus())
  })
})

describe('CreateInterviewDialog — stage field', () => {
  it('defaults to HR-скринінг: one POST, no move, closes', async () => {
    // catches: a default other than HR_SCREEN, or a needless move after a plain create
    vi.mocked(api.post).mockResolvedValueOnce(created)
    const { onClose, invalidate } = renderDialog()
    expect(screen.getByLabelText('Стадія')).toHaveTextContent('HR-скринінг')
    await fillAndSubmit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith('/interviews', {
      seniorId: 'senior-1',
      companyName: 'Acme',
      vacancyUrl: null,
      callUrl: null,
    })
    expect(api.patch).not.toHaveBeenCalled()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['interviews'] })
  })

  it('another stage: POST (without stage) then a move of the created card', async () => {
    // catches: sending `stage` in the create body, or moving to the wrong id/stage
    vi.mocked(api.post).mockResolvedValueOnce(created)
    vi.mocked(api.patch).mockResolvedValueOnce({ data: {} })
    const { onClose } = renderDialog()
    await fillAndSubmit('Технічна')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).not.toHaveProperty('stage')
    expect(api.patch).toHaveBeenCalledWith('/interviews/iv-1/move', {
      stage: 'TECH_INTERVIEW',
      position: Number.MAX_SAFE_INTEGER,
    })
  })

  it('a failed move shows the error, closes, and never creates twice', async () => {
    // catches: leaving the form open after a failed move, inviting a duplicate create
    vi.mocked(api.post).mockResolvedValueOnce(created)
    vi.mocked(api.patch).mockRejectedValueOnce({
      response: { data: { statusCode: 404, code: 'INTERVIEW_NOT_FOUND', message: 'x' } },
    })
    const { onClose, invalidate } = renderDialog()
    await fillAndSubmit('Оффер')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(vi.mocked(toast.error).mock.calls).toEqual([
      ['Співбесіду не знайдено. Оновіть сторінку.'],
    ])
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['interviews'] })
  })

  it('a failed move refused as not exclusive refetches the board selector', async () => {
    // catches: the move-failure path skipping refreshBoardSeniorsOnNotExclusive
    vi.mocked(api.post).mockResolvedValueOnce(created)
    vi.mocked(api.patch).mockRejectedValueOnce({
      response: { data: { statusCode: 403, code: 'MANAGER_USER_NOT_EXCLUSIVE', message: 'x' } },
    })
    const { onClose, invalidate } = renderDialog()
    await fillAndSubmit('Англійська')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['interviews', 'seniors'] })
  })

  it('does not offer HIRED or ARCHIVED; offers the other eight stages', async () => {
    // catches: creating straight into HIRED (skips the project flow) or ARCHIVED
    renderDialog()
    const labels = (await openStagePicker()).map((o) => o.textContent)
    expect(labels).toEqual([
      'Надіслано',
      'HR-скринінг',
      'Англійська',
      'Технічна',
      'Фінальна',
      'З клієнтом',
      'Оффер',
      'Відмова',
    ])
  })
})

describe('CreateInterviewDialog — senior field', () => {
  it('is hidden for a senior', () => {
    // catches: a senior seeing (and being able to change) the owner of their own card
    renderDialog({ isSenior: true })
    expect(screen.queryByLabelText('Сеньйор')).toBeNull()
  })

  it('is shown otherwise, defaulting to defaultSeniorId', () => {
    // catches: dropping the senior picker for HR/ADMIN in the new layout
    renderDialog({ isSenior: false })
    expect(screen.getByLabelText('Сеньйор')).toHaveTextContent('Андрій Кравчук')
  })

  it('opened from «Сеньйор: усі» without a senior, asks for one and sends nothing', async () => {
    // catches: the «усі» board filing an interview with an empty seniorId (or on a guessed board)
    const { onClose } = renderDialog({ isSenior: false, defaultSeniorId: '' })
    fireEvent.change(screen.getByLabelText(/Назва компанії/), { target: { value: 'Acme' } })
    fireEvent.click(screen.getByRole('button', { name: 'Створити' }))
    expect(await screen.findByText('Оберіть сеньйора', { selector: 'p' })).toBeInTheDocument()
    expect(screen.getByLabelText('Сеньйор')).toHaveAttribute('aria-invalid', 'true')
    expect(api.post).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('CreateInterviewDialog — a failed create', () => {
  it('keeps the form open with its values and never moves', async () => {
    // catches: a move attempted without a created card, or the typed values lost
    vi.mocked(api.post).mockRejectedValueOnce({
      response: { data: { statusCode: 404, code: 'INTERVIEW_NOT_FOUND', message: 'x' } },
    })
    const { onClose } = renderDialog()
    await fillAndSubmit('Технічна')
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(api.patch).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByLabelText(/Назва компанії/)).toHaveValue('Acme')
    expect(screen.getByLabelText('Стадія')).toHaveTextContent('Технічна')
  })
})

describe('CreateInterviewDialog — submit without a company', () => {
  it('sends nothing and shows the company error', async () => {
    // catches: the footer submit (form=) bypassing validation when the field was never blurred
    const { onClose } = renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Створити' }))
    expect(await screen.findByText('Вкажіть назву компанії')).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('CreateInterviewDialog — pending state', () => {
  it('keeps the «Створити» label, marks it busy and blocks a second submit', async () => {
    // catches: a label swap to «Створюємо…» (spec 2.y) or a double POST on a double click
    let resolve: (v: typeof created) => void = () => {}
    vi.mocked(api.post).mockReturnValueOnce(new Promise((r) => (resolve = r)))
    renderDialog()
    await fillAndSubmit()
    const button = await screen.findByRole('button', { name: 'Створити' })
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
    expect(button).toHaveAttribute('aria-disabled', 'true')
    // closing now would hide the outcome of a request that still creates the card
    expect(screen.getByRole('button', { name: 'Скасувати' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Створюємо')
    fireEvent.click(button)
    expect(api.post).toHaveBeenCalledTimes(1)
    resolve(created)
  })
})
