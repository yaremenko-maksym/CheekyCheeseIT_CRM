/**
 * The decision card of Home (`wide`): one press is one request, a pending button keeps its label and
 * focus, and an answer that never came is reported as neither success nor failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'

import { api } from '@/lib/axios'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { keepClosing } from '@/test/slow-exit'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import { ProjectApprovalActions } from '../ProjectApprovalActions'

let answer: (status: number, data?: unknown) => void
let drop: () => void
let requests: string[] = []
let page: ReturnType<typeof render>
const onActed = vi.fn()

beforeEach(async () => {
  await loadCatalog('uk')
  requests = []
  for (const spy of [onActed, ...Object.values(toast)]) spy.mockReset()
  api.defaults.adapter = (config: InternalAxiosRequestConfig) =>
    new Promise((resolve, reject) => {
      requests.push(`${config.method} ${config.url} ${config.data ?? ''}`.trim())
      answer = (status, data = {}) => {
        const response = { status, data, statusText: '', headers: {}, config } as AxiosResponse
        if (status < 400) resolve(response)
        else reject(new AxiosError('x', AxiosError.ERR_BAD_REQUEST, config, null, response))
      }
      drop = () => reject(new AxiosError('Network Error', AxiosError.ERR_NETWORK, config))
    })
})

const onRejectStateChange = vi.fn()
function show(props: { labelOnly?: boolean } = {}) {
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  page = render(
    <QueryClientProvider client={client}>
      <I18nTestProvider>
        <ProjectApprovalActions
          projectId="p1"
          companyName="Альфа"
          onActed={onActed}
          onRejectStateChange={onRejectStateChange}
          {...props}
        />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  return () => invalidate.mock.calls.map(([filters]) => filters!.queryKey![0])
}
const approve = () => screen.getByTestId('project-approval-approve-p1')
const reject = () => screen.getByTestId('project-approval-reject-p1')
const spinner = () => screen.getByTestId('project-approval-approve-p1-spinner')
const submit = () => screen.getByTestId('project-approval-reject-submit')

async function sendReject() {
  await userEvent.click(reject())
  await userEvent.type(screen.getByTestId('project-approval-reject-reason'), ' дорого ')
  await userEvent.click(submit())
}

describe('a form of a refusal that is closing', () => {
  /** The form without a word in it, just closed and still on the screen. */
  async function closing() {
    keepClosing()
    show()
    await userEvent.click(reject())
    const back = screen.getByRole('button', { name: 'Скасувати' })
    fireEvent.click(back)
    return back
  }

  it('asks for no reason', async () => {
    await closing()
    fireEvent.click(submit())
    expect(screen.queryByText('Вкажіть причину відмови.')).not.toBeInTheDocument()
    expect(requests).toEqual([])
  })

  it('sends nothing and asks nothing about a late key', async () => {
    const back = await closing()
    fireEvent.change(screen.getByTestId('project-approval-reject-reason'), {
      target: { value: 'дорого' },
    })
    fireEvent.click(submit())
    expect(requests).toEqual([])
    fireEvent.click(back)
    expect(screen.queryByText('Закрити без збереження?')).not.toBeInTheDocument()
  })
})

describe('a row that stays until the list is read again', () => {
  it.each([
    ['confirmed', approve, 201, {}],
    [
      'decided before',
      approve,
      409,
      { code: 'APPROVAL_ALREADY_DECIDED', message: 'x', statusCode: 409 },
    ],
  ])('%s: sends no second answer', async (_, button, status, data) => {
    show()
    await userEvent.click(button())
    await act(async () => answer(status, data))
    await waitFor(() => expect(onActed).toHaveBeenCalledTimes(1))
    expect(approve()).toHaveAttribute('aria-disabled', 'true')
    expect(reject()).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(approve())
    expect(requests).toHaveLength(1)
  })

  it('refused: sends no second answer', async () => {
    show()
    await sendReject()
    await act(async () => answer(201))
    await waitFor(() => expect(onActed).toHaveBeenCalledTimes(1))
    await userEvent.click(approve())
    expect(requests).toHaveLength(1)
  })

  it('any other refusal leaves the buttons free', async () => {
    show()
    await userEvent.click(approve())
    await act(async () => answer(403))
    await waitFor(() => expect(approve()).not.toHaveAttribute('aria-disabled'))
  })
})

describe('confirm', () => {
  it('«Підтвердити» stands left of «Відхилити»', () => {
    show()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Підтвердити',
      'Відхилити',
    ])
    expect(approve()).not.toHaveAttribute('aria-disabled')
    expect(screen.queryByTestId('project-approval-approve-p1-spinner')).not.toBeInTheDocument()
  })

  it('the approval has an icon, and `labelOnly` leaves the words alone', () => {
    show()
    expect(approve().innerHTML).toContain('<svg')
    cleanup()
    show({ labelOnly: true })
    expect(approve().innerHTML).toBe('Підтвердити')
    expect(approve()).toHaveAccessibleName('Підтвердити')
  })

  it('`labelOnly`: the spinner lies in the padding, so the width stays', async () => {
    show({ labelOnly: true })
    await userEvent.click(approve())
    expect(spinner()).toHaveClass('absolute', 'motion-safe:animate-spin')
    expect(approve()).toHaveClass('relative')
    expect(approve()).toHaveTextContent(/^Підтвердити$/)
  })

  it('two presses in one moment, before the button knows of the first, are one request', async () => {
    show()
    act(() => {
      approve().click()
      approve().click()
    })
    await waitFor(() => expect(requests).toEqual(['post /projects/p1/approve']))
  })

  it('a second press sends nothing; label and focus stay, and nothing can be rejected meanwhile', async () => {
    show()
    await userEvent.click(approve())
    await userEvent.click(approve())
    await userEvent.click(reject())
    expect(requests).toEqual(['post /projects/p1/approve'])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    for (const button of [approve(), reject()]) {
      expect(button).toHaveAttribute('aria-disabled', 'true')
      expect(button).toBeEnabled()
    }
    expect(approve()).toHaveTextContent(/^Підтвердити$/)
    expect(spinner()).toHaveClass('motion-safe:animate-spin')
    expect(spinner()).not.toHaveClass('absolute')

    act(() => answer(200, { status: 'ACTIVE' }))
    await waitFor(() => expect(onActed).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledWith('Проєкт «Альфа» підтверджено')
  })

  it('no answer: neither success nor failure, and the lists are asked again', async () => {
    const asked = show()
    await userEvent.click(approve())
    act(() => drop())
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Відповіді від сервера немає. Перевіряємо, чи збережено ваше рішення.',
      ),
    )
    expect(asked()).toEqual(['projects', 'pending'])
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(onActed).not.toHaveBeenCalled()
    expect(approve()).not.toHaveAttribute('aria-disabled')
    expect(screen.queryByRole('paragraph')).not.toBeInTheDocument()
  })

  it('already decided elsewhere: the page is told, and no error is left beside the buttons', async () => {
    show()
    await userEvent.click(approve())
    act(() => answer(409, { code: 'APPROVAL_ALREADY_DECIDED', message: 'x', statusCode: 409 }))
    await waitFor(() => expect(onActed).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('paragraph')).not.toBeInTheDocument()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a refusal is an error beside the buttons, and the card stays', async () => {
    const asked = show()
    await userEvent.click(approve())
    act(() => answer(404))
    expect(await screen.findByText(/Підтвердження недоступне/)).toBeInTheDocument()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.warning).not.toHaveBeenCalled()
    expect(asked()).toEqual([])
    expect(onActed).not.toHaveBeenCalled()
  })
})

describe('reject', () => {
  it('the submit keeps its label while it waits; a second press sends nothing', async () => {
    show()
    await sendReject()
    await userEvent.click(submit())
    expect(requests).toEqual(['post /projects/p1/reject {"reason":"дорого"}'])
    expect(submit()).toHaveTextContent(/^Відхилити$/)
    expect(submit()).toHaveAttribute('aria-disabled', 'true')
    expect(submit()).toHaveFocus()
    act(() => answer(200, {}))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(onActed).toHaveBeenCalledTimes(1)
  })

  it('no answer: the window and the typed reason stay, without an error in it', async () => {
    const asked = show()
    await sendReject()
    act(() => drop())
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('project-approval-reject-reason')).toHaveValue(' дорого ')
    expect(asked()).toEqual(['projects', 'pending'])
    expect(toast.error).not.toHaveBeenCalled()
    expect(onActed).not.toHaveBeenCalled()
    expect(submit()).not.toHaveAttribute('aria-disabled')
    expect(onRejectStateChange).toHaveBeenLastCalledWith('unanswered')
  })

  it('a refusal is no doubt: the reason is still only typed', async () => {
    show()
    await userEvent.click(reject())
    expect(onRejectStateChange).toHaveBeenLastCalledWith('typing')
    await userEvent.type(screen.getByTestId('project-approval-reject-reason'), 'дорого')
    await userEvent.click(submit())
    act(() => answer(404))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Підтвердження недоступне/)
    expect(onRejectStateChange).toHaveBeenLastCalledWith('typing')
  })
})

describe('the row has left before the answer', () => {
  const UNANSWERED = 'Відповіді від сервера немає. Перевіряємо, чи збережено ваше рішення.'
  it.each<[string, () => Promise<void>, () => void, keyof typeof toast, string]>([
    [
      'confirmed, the drop is next',
      () => userEvent.click(approve()),
      () => answer(200, { status: 'DRAFT', dropApprovalPending: true }),
      'success',
      'Ви підтвердили. Чекаємо дропа',
    ],
    [
      'confirmed, the senior is next',
      () => userEvent.click(approve()),
      () => answer(200, { status: 'DRAFT' }),
      'success',
      'Ви підтвердили. Чекаємо сеньйора',
    ],
    [
      'confirmed without an answer',
      () => userEvent.click(approve()),
      () => drop(),
      'warning',
      UNANSWERED,
    ],
    [
      'rejected',
      sendReject,
      () => answer(200, {}),
      'success',
      'Проєкт відхилено, адміністратор побачить причину',
    ],
    [
      'a rejection that is refused',
      sendReject,
      () => answer(404),
      'error',
      'Підтвердження недоступне: воно застаріло або адресоване не вам. Оновіть сторінку.',
    ],
    ['rejected without an answer', sendReject, () => drop(), 'warning', UNANSWERED],
  ])('%s: that is told all the same', async (_name, press, reply, kind, text) => {
    show()
    await press()
    page.unmount()
    act(reply)
    await waitFor(() => expect(toast[kind]).toHaveBeenCalledTimes(1))
    expect(toast[kind]).toHaveBeenCalledWith(text)
    const said = Object.values(toast).flatMap((spy) => spy.mock.calls)
    expect(said).toHaveLength(1)
  })
})

describe('offline', () => {
  const connection = (online: boolean) => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
    act(() => onlineManager.setOnline(online))
  }
  afterEach(() => {
    vi.restoreAllMocks()
    act(() => onlineManager.setOnline(true))
  })
  const NOTHING_SENT = 'Немає з’єднання. Нічого не надіслано.'

  it.each([
    ['confirm', () => userEvent.click(approve())],
    ['reject', sendReject],
  ])('%s: says that nothing was sent, and sends nothing on reconnect', async (_name, press) => {
    const asked = show()
    connection(false)
    await press()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NOTHING_SENT))
    expect(screen.getByText(NOTHING_SENT)).toBeInTheDocument()
    expect(toast.warning).not.toHaveBeenCalled()

    connection(true)
    // A paused mutation is resumed in a microtask or two after the network is back.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(requests).toEqual([])
    expect(asked()).toEqual([])
    expect(onActed).not.toHaveBeenCalled()
  })

  it('the typed reason stays, and the next press online sends it', async () => {
    show()
    connection(false)
    await sendReject()
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    connection(true)
    await userEvent.click(submit())
    expect(requests).toEqual(['post /projects/p1/reject {"reason":"дорого"}'])
  })
})
