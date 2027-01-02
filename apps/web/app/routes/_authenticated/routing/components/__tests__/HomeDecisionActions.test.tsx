/**
 * The decision card of Home: one press is one request, a pending button keeps its label and
 * focus, and an answer that never came is reported as neither success nor failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'

import { api } from '@/lib/axios'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import { HomeDecisionActions } from '../HomeDecisionActions'

let answer: (status: number, data?: unknown) => void
let drop: () => void
let requests: string[] = []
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

function show() {
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <I18nTestProvider>
        <HomeDecisionActions projectId="p1" companyName="Альфа" onActed={onActed} />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  return () => invalidate.mock.calls.map(([filters]) => filters!.queryKey![0])
}
const approve = () => screen.getByTestId('project-approval-approve-p1')
const reject = () => screen.getByTestId('project-approval-reject-p1')
const submit = () => screen.getByTestId('project-approval-reject-submit')

async function sendReject() {
  await userEvent.click(reject())
  await userEvent.type(screen.getByTestId('project-approval-reject-reason'), ' дорого ')
  await userEvent.click(submit())
}

describe('confirm', () => {
  it('«Відхилити» stands left of «Підтвердити»', () => {
    show()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Відхилити',
      'Підтвердити',
    ])
    for (const button of [approve(), reject()]) expect(button).not.toHaveAttribute('aria-disabled')
    expect(screen.getByTestId('project-approval-actions-p1')).toContainElement(approve())
    expect(screen.queryByTestId('project-approval-approve-p1-spinner')).not.toBeInTheDocument()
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
    expect(screen.getByTestId('project-approval-approve-p1-spinner')).toBeInTheDocument()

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

describe('two presses before the next render send one request', () => {
  it.each(['approve', 'reject'] as const)('%s twice', async (what) => {
    show()
    if (what === 'reject') {
      await userEvent.click(reject())
      await userEvent.type(screen.getByTestId('project-approval-reject-reason'), 'дорого')
    }
    const button = what === 'approve' ? approve() : submit()
    act(() => {
      button.click()
      button.click()
    })
    await waitFor(() => expect(requests).toHaveLength(1))
  })

  it.each(['approve', 'reject'] as const)('%s first: the other one is refused', async (first) => {
    show()
    const confirm = approve()
    await userEvent.click(reject())
    await userEvent.type(screen.getByTestId('project-approval-reject-reason'), 'дорого')
    const pair = [confirm, submit()]
    act(() => (first === 'approve' ? pair : pair.reverse()).forEach((button) => button.click()))
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]).toContain(`/projects/p1/${first}`)
  })
})

/** The answer is here, the next render is not: the button still looks and works as before the answer. */
describe('a press between the answer and the render that shows it', () => {
  it.each([
    ['a sent rejection', submit, 200, 'success'],
    ['a refused rejection', submit, 404, 'error'],
    ['a confirmation', approve, 200, 'success'],
    ['a refused confirmation', approve, 404, 'error'],
  ] as const)(
    '%s: sends nothing; the button works again after it',
    async (_name, button, status, message) => {
      show()
      await (button === submit ? sendReject() : userEvent.click(approve()))
      expect(requests).toHaveLength(1)
      const early = vi.fn(() => button().click())
      toast[message].mockImplementationOnce(() => queueMicrotask(early))
      answer(status, status === 200 ? { status: 'ACTIVE' } : {})
      await waitFor(() => expect(early).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(approve()).not.toHaveAttribute('aria-disabled'))
      expect(requests).toHaveLength(1)

      if (button === submit && status === 200) await sendReject()
      else await userEvent.click(button())
      expect(requests).toHaveLength(2)
    },
  )

  it('works again after every refusal, not only after the first', async () => {
    show()
    for (const sent of [1, 2, 3]) {
      await userEvent.click(approve())
      expect(requests).toHaveLength(sent)
      answer(404)
      await waitFor(() => expect(approve()).not.toHaveAttribute('aria-disabled'))
    }
  })
})
