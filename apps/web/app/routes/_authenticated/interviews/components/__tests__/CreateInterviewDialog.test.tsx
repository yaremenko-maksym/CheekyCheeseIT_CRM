/**
 * Stage A L6: the create form gains «Стадія». The API creates every card in HR_SCREEN, so another
 * stage is a create followed by a move; a failed move leaves the created card in HR_SCREEN.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

function renderDialog({
  isSenior = true,
  onClose = vi.fn(),
  defaultSeniorId = 'senior-1',
  seniors = SENIORS,
} = {}) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  render(
    <QueryClientProvider client={qc}>
      <I18nTestProvider>
        <CreateInterviewDialog
          open
          onClose={onClose}
          seniors={seniors}
          defaultSeniorId={defaultSeniorId}
          isSenior={isSenior}
        />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  return { invalidate, onClose }
}

const created = { data: { id: 'iv-1', stage: 'HR_SCREEN' } }
const VACANCY = 'Посилання на вакансію (необов’язково)'
const CALL = 'Посилання на дзвінок (необов’язково)'
const LINK_ERROR = 'Введіть повне посилання, яке починається з https://'

/** The text of the element a field names through aria-describedby. */
function describedText(field: HTMLElement) {
  const id = field.getAttribute('aria-describedby')
  return id ? document.getElementById(id)?.textContent : undefined
}

async function openStagePicker() {
  await userEvent.click(screen.getByLabelText('Стадія'))
  return screen.findAllByRole('option')
}

async function fillAndSubmit(stageLabel?: string, company = 'Acme') {
  fireEvent.change(screen.getByLabelText(/Назва компанії/), { target: { value: company } })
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
    // the company is sent trimmed; the empty optional links go as null
    await fillAndSubmit(undefined, '  Acme  ')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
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

  it('is hidden when there is no senior to offer', () => {
    // catches: an empty picker the viewer can never fill, blocking every create
    renderDialog({ isSenior: false, seniors: [] })
    expect(screen.queryByLabelText('Сеньйор')).toBeNull()
  })

  it('opened from «Сеньйор: усі» without a senior, asks for one and sends nothing', async () => {
    // catches: the «усі» board filing an interview with an empty seniorId (or on a guessed board)
    const { onClose } = renderDialog({ isSenior: false, defaultSeniorId: '' })
    expect(screen.getByLabelText('Сеньйор')).toHaveTextContent('Оберіть сеньйора')
    fireEvent.change(screen.getByLabelText(/Назва компанії/), { target: { value: 'Acme' } })
    fireEvent.click(screen.getByRole('button', { name: 'Створити' }))
    expect(await screen.findByText('Оберіть сеньйора', { selector: 'p' })).toBeInTheDocument()
    expect(screen.getByLabelText('Сеньйор')).toHaveAttribute('aria-invalid', 'true')
    expect(describedText(screen.getByLabelText('Сеньйор'))).toBe('Оберіть сеньйора')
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
    // the focus stays on the button, so the error itself must announce
    expect(await screen.findByRole('alert')).toHaveTextContent('Вкажіть назву компанії')
    const company = screen.getByLabelText('Назва компанії')
    expect(company).toHaveAttribute('aria-invalid', 'true')
    expect(describedText(company)).toBe('Вкажіть назву компанії')
    expect(api.post).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('CreateInterviewDialog — pending state', () => {
  it('keeps the «Створити» label, marks it busy and blocks a second submit', async () => {
    // catches: a label swap to «Створюємо…» (spec 2.y) or a double POST on a double click
    let resolve: (v: typeof created) => void = () => {}
    vi.mocked(api.post).mockReturnValueOnce(new Promise((r) => (resolve = r)))
    const { onClose } = renderDialog()
    const button = screen.getByRole('button', { name: 'Створити' })
    // idle: not busy, no spinner, nothing announced
    expect(button).not.toHaveAttribute('aria-busy')
    expect(button).not.toHaveAttribute('aria-disabled')
    // eslint-disable-next-line testing-library/no-node-access -- the spinner is aria-hidden: no role or name to query
    expect(button.querySelector('svg')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('')
    await fillAndSubmit()
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
    expect(button).toHaveAttribute('aria-disabled', 'true')
    // eslint-disable-next-line testing-library/no-node-access -- the spinner is aria-hidden: no role or name to query
    expect(button.querySelector('svg')).not.toBeNull()
    // closing now would hide the outcome of a request that still creates the card
    expect(screen.getByRole('button', { name: 'Скасувати' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Створюємо')
    // Escape may not close it while it saves
    await userEvent.keyboard('{Escape}')
    fireEvent.click(button)
    // let a second submit reach the network if the guard failed
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    resolve(created)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('closes on Escape while idle', async () => {
    // catches: a dialog that ignores Escape when nothing is being saved
    const { onClose } = renderDialog()
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('CreateInterviewDialog — fields', () => {
  it('labels every field and types the links for URL entry', () => {
    // catches: a label not tied to its input, or a link field that autocorrects and spell-checks a URL
    renderDialog({ isSenior: false })
    expect(screen.getByLabelText('Назва компанії')).toHaveAttribute(
      'placeholder',
      'Наприклад, Northwind Pay',
    )
    const links: [string, string][] = [
      [VACANCY, 'https://'],
      [CALL, 'https://meet.google.com/...'],
    ]
    for (const [label, placeholder] of links) {
      const input = screen.getByLabelText(label)
      expect(input).toHaveAttribute('type', 'url')
      expect(input).toHaveAttribute('placeholder', placeholder)
      expect(input).toHaveAttribute('spellcheck', 'false')
      expect(input).toHaveAttribute('autocapitalize', 'off')
    }
  })

  it('marks nothing invalid before the user touches a field', () => {
    // catches: an error element (or an aria link to one) rendered for a field with no error
    renderDialog({ isSenior: false })
    for (const label of ['Назва компанії', VACANCY, CALL, 'Сеньйор']) {
      const field = screen.getByLabelText(label)
      expect(field).not.toHaveAttribute('aria-invalid')
      expect(field).not.toHaveAttribute('aria-describedby')
    }
    // an error slot rendered without an error would print String(undefined)
    expect(screen.getByRole('dialog', { name: 'Нова співбесіда' })).not.toHaveTextContent(
      'undefined',
    )
  })

  it('an invalid link marks its own field and names the error', async () => {
    // catches: an error the screen reader never reaches, or one field's error linked to another
    renderDialog()
    for (const label of [VACANCY, CALL]) {
      const input = screen.getByLabelText(label)
      fireEvent.change(input, { target: { value: 'not a link' } })
      fireEvent.blur(input)
      await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
      expect(describedText(input)).toBe(LINK_ERROR)
    }
    expect(api.post).not.toHaveBeenCalled()
  })
})
