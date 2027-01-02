/** Accepting the terms: the version on the screen, by the account that read it, once. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import { acceptTosSchema, API_ERROR_MESSAGES, type SessionUser } from '@crm/shared'
import { i18n } from '@/lib/i18n'
import { loadCatalog } from '@/test/i18n'

vi.mock('@/lib/axios', async () => ({
  api: (await import('./__tests__/onboarding-server')).api,
}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import { AcceptTosStep } from './AcceptTosStep'
import {
  byId,
  click,
  FORBIDDEN,
  otherReads,
  renderStep,
  UNTOUCHED,
  watchStatus,
} from './__tests__/onboarding-harness'
import {
  api,
  asked,
  later,
  NO_ANSWER,
  online,
  person,
  refusal,
  resetServer,
  server,
  status,
  terms,
} from './__tests__/onboarding-server'

const open = (user?: SessionUser) => renderStep((of) => <AcceptTosStep user={of} />, user)
const accept = async () => {
  fireEvent.click(await screen.findByTestId('accept-tos-checkbox'))
  click('accept-tos-button')
}

/** The schema takes real ids only. */
const READER = person({ id: '11111111-1111-4111-8111-111111111111' })
/** What the API reads out of every request: its own schema, so a body it would refuse fails here. */
const sentVersions = () =>
  api.post.mock.calls
    .filter(([url]) => url === '/tos/accept')
    .map(([, body]) => acceptTosSchema.parse(body).tosVersionId)

beforeEach(async () => {
  await loadCatalog('uk')
  resetServer()
  vi.clearAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the terms on the screen', () => {
  it('shows the version and its text, and asks for the consent', async () => {
    const { container } = open()
    const text = await screen.findByRole('region', { name: 'Текст умов' })
    expect(text).toHaveTextContent('Версія 3')
    expect(text).toHaveTextContent('Text of version 3.')
    expect(text).toHaveAttribute('tabindex', '0')
    expect(byId('onboarding-title')).toHaveTextContent('Умови використання')
    expect(byId('accept-tos-form')).toHaveTextContent('Прочитайте умови, перш ніж приймати їх.')
    expect(byId('accept-tos-checkbox-label')).toHaveTextContent(/^Приймаю Умови використання$/)
    expect(screen.queryAllByRole('alert')).toEqual([])
    expect(container.textContent).not.toMatch(FORBIDDEN)
  })

  it('speaks English with the approved consent text', async () => {
    await loadCatalog('en')
    open()
    expect(await screen.findByTestId('accept-tos-checkbox-label')).toHaveTextContent(
      /^I accept the Terms of Service$/,
    )
    expect(byId('accept-tos-form').textContent).not.toMatch(/[а-яіїєґ]/i)
  })

  it('holds the place while the terms load, without a consent to give', async () => {
    server.terms = () => later().promise
    open()
    expect(byId('onboarding-title')).toHaveTextContent('Умови використання')
    expect(await screen.findByRole('status', { name: 'Завантаження' })).toBe(
      screen.getByTestId('tos-step-loading'),
    )
    expect(screen.queryByTestId('accept-tos-button')).not.toBeInTheDocument()
  })

  it.each([
    ['the server fails', true, 'Спробуйте ще раз трохи пізніше.'],
    ['there is no connection', false, 'Перевірте з’єднання і спробуйте ще раз.'],
  ])('%s: says so and can try again', async (_name, isOnline, advice) => {
    online(isOnline)
    server.terms = () => Promise.reject(NO_ANSWER)
    open()
    expect(await screen.findByRole('alert')).toBe(byId('tos-step-failed'))
    expect(byId('tos-step-failed')).toHaveTextContent(
      `Не вдалося завантажити Умови використання${advice}`,
    )
    expect(screen.queryByTestId('accept-tos-button')).not.toBeInTheDocument()
    server.terms = () => terms(3)
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('accept-tos-button')).toBeInTheDocument()
  })

  it('another try keeps the failure and the focus; the card of the terms then takes it', async () => {
    server.terms = () => Promise.reject(NO_ANSWER)
    open()
    const retry = await screen.findByRole('button', { name: 'Повторити' })
    const answer = later<unknown>()
    server.terms = () => answer.promise
    retry.focus()
    fireEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(byId('tos-step-failed')).toBeInTheDocument()
    expect(retry).toHaveFocus()
    fireEvent.click(retry)
    expect(asked('/tos/current')).toBe(2)
    await act(async () => answer.resolve(terms(3)))
    expect(await screen.findByTestId('accept-tos-button')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus())
  })

  it.each([null, ''])('there are no terms to accept: %j', async (nothing) => {
    server.terms = () => nothing
    open()
    expect(await screen.findByTestId('tos-step-missing')).toHaveTextContent(
      'Умови використання не знайденоЗверніться до адміністратора.',
    )
    expect(screen.queryByTestId('accept-tos-button')).not.toBeInTheDocument()
  })
})

describe('what holds the press back', () => {
  const refused = (reason: string) => {
    const button = byId('accept-tos-button')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-describedby', reason)
    // it names something that is there
    expect(button).toHaveAccessibleDescription(expect.stringMatching(/\S/))
    fireEvent.click(button)
    expect(button).not.toHaveAttribute('aria-busy')
    expect(asked('/tos/current')).toBe(1)
  }

  it('the box is not ticked, or ticked off again', async () => {
    open()
    await screen.findByTestId('accept-tos-button')
    refused('accept-tos-consent')
    click('accept-tos-checkbox')
    expect(byId('accept-tos-button')).toHaveAttribute('aria-disabled', 'false')
    expect(byId('accept-tos-button')).not.toHaveAttribute('aria-describedby')
    click('accept-tos-checkbox')
    refused('accept-tos-consent')
  })

  it('the admin looks at the page as this user', async () => {
    open(person({ impersonating: true }))
    fireEvent.click(await screen.findByTestId('accept-tos-checkbox'))
    refused('accept-tos-explain-impersonating')
    expect(byId('accept-tos-impersonating-banner')).toHaveTextContent(
      'Ви увійшли як інший співробітник. Прийняти умови використання може лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
    )
  })
})

describe('accepting', () => {
  it('names the account that read the terms, sends once and moves the status on', async () => {
    const answer = later<object>()
    server.write = () => answer.promise
    const { client } = open()
    await accept()
    // Two presses before the next render.
    act(() => {
      byId('accept-tos-button').click()
      byId('accept-tos-button').click()
    })
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(byId('accept-tos-button')).toHaveAttribute('aria-busy', 'true')
    expect(byId('accept-tos-button')).toHaveTextContent(/^Прийняти Умови використання$/)
    click('accept-tos-button')
    // no look before the send: the API compares the version itself
    expect(asked('/tos/current')).toBe(1)
    expect(api.get).toHaveBeenCalledWith('/tos/current', { timeout: 8000 })

    server.status = () => status({ requiresTos: false })
    await act(async () => answer.resolve({}))
    await waitFor(() =>
      expect(client.getQueryData(['onboarding-status'])).toEqual(status({ requiresTos: false })),
    )
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/tos/accept', {
      userId: 'u1',
      tosVersionId: terms(3).id,
    })
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Умови використання прийнято')
  })

  it('terms the status asks for once more can be accepted once more', async () => {
    const { client } = open()
    watchStatus(client)
    await accept()
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    // the page looks for a newer text
    await waitFor(() => expect(asked('/tos/current')).toBe(2))
    expect(byId('accept-tos-checkbox')).toBeChecked()
    server.status = () => status({ requiresTos: false })
    await waitFor(() => expect(byId('accept-tos-button')).not.toHaveAttribute('aria-busy'))
    click('accept-tos-button')
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
    // done: a press while the step fades out sends nothing
    await waitFor(() => expect(byId('accept-tos-button')).not.toHaveAttribute('aria-busy'))
    click('accept-tos-button')
    await act(() => new Promise((done) => setTimeout(done, 5)))
    expect(api.post).toHaveBeenCalledTimes(2)
    expect(asked('/tos/current')).toBe(2)
  })

  it('accepted, and the step is opened again within a minute: it shows the text of now', async () => {
    const { client, show } = open()
    // as the app has it: a text read less than a minute ago is not read again
    client.setDefaultOptions({ queries: { retry: false, staleTime: 60_000 } })
    server.status = () => status({ requiresTos: false })
    await accept()
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(byId('accept-tos-button')).not.toHaveAttribute('aria-busy'))
    server.terms = () => terms(4)
    await show(person({ id: 'u2' }))
    await waitFor(() => expect(screen.getByRole('region')).toHaveTextContent('Text of version 4.'))
    expect(byId('accept-tos-checkbox')).not.toBeChecked()
  })

  it('an answer that finds the status gone with the old account is no failure', async () => {
    const { client } = open()
    server.write = () => {
      client.removeQueries({ queryKey: ['onboarding-status'] })
      return {}
    }
    await accept()
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(byId('accept-tos-button')).not.toHaveAttribute('aria-busy'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(asked('/onboarding/status')).toBe(0)
  })

  it('refused for a newer version: nothing is written, the newer text is shown and has to be ticked', async () => {
    const others = otherReads(open(READER).client)
    server.write = () => Promise.reject(refusal(409, 'TOS_VERSION_CHANGED'))
    const old = await screen.findByRole('region')
    server.terms = () => terms(4)
    await accept()
    const error = await screen.findByTestId('accept-tos-error')
    expect(error).toHaveTextContent(i18n._(API_ERROR_MESSAGES.TOS_VERSION_CHANGED))
    expect(screen.getByRole('region')).toHaveTextContent('Text of version 4.')
    // A new box: the scroll position of the old one is gone with it.
    expect(old).not.toBeInTheDocument()
    expect(byId('accept-tos-checkbox')).not.toBeChecked()
    expect(byId('accept-tos-button')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getAllByRole('alert')).toEqual([error])
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus())
    expect(toast.success).not.toHaveBeenCalled()
    expect(asked('/onboarding/status')).toBe(0)
    expect(others()).toEqual(UNTOUCHED)

    server.write = () => ({})
    await accept()
    await waitFor(() => expect(sentVersions()).toEqual([terms(3).id, terms(4).id]))
  })

  it('refused, and the same text comes again: the tick is gone all the same', async () => {
    open()
    server.write = () => Promise.reject(refusal(409, 'TOS_VERSION_CHANGED'))
    await accept()
    await waitFor(() => expect(asked('/tos/current')).toBe(2))
    expect(await screen.findByTestId('accept-tos-checkbox')).not.toBeChecked()
  })

  it('refused after the page was left: the old text is not kept', async () => {
    const answer = later<object>()
    server.write = () => answer.promise
    const { client, unmount } = open()
    await accept()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    unmount()
    await act(async () => answer.reject(refusal(409, 'TOS_VERSION_CHANGED')))
    await waitFor(() => expect(client.getQueryData(['tos-current'])).toBeUndefined())
  })

  it('a text changed by a background read is sent by its own version, not by the first one', async () => {
    const { client } = open(READER)
    fireEvent.click(await screen.findByTestId('accept-tos-checkbox'))
    server.terms = () => terms(4)
    await act(() => client.refetchQueries({ queryKey: ['tos-current'] }))
    await waitFor(() => expect(screen.getByRole('region')).toHaveTextContent('Text of version 4.'))
    click('accept-tos-button')
    expect(api.post).not.toHaveBeenCalled()
    click('accept-tos-checkbox')
    click('accept-tos-button')
    await waitFor(() => expect(sentVersions()).toEqual([terms(4).id]))
  })

  it('a version that comes with a background read takes the tick away too', async () => {
    const { client } = open()
    fireEvent.click(await screen.findByTestId('accept-tos-checkbox'))
    server.terms = () => terms(4)
    await act(() => client.refetchQueries({ queryKey: ['tos-current'] }))
    expect(await screen.findByTestId('tos-changed-alert')).toBeInTheDocument()
    expect(byId('accept-tos-checkbox')).not.toBeChecked()
  })

  it('looks for a new version when the connection is back', async () => {
    open()
    await screen.findByTestId('accept-tos-checkbox')
    server.terms = () => terms(4)
    act(() => {
      onlineManager.setOnline(false)
      onlineManager.setOnline(true)
    })
    await waitFor(() => expect(screen.getByRole('region')).toHaveTextContent('Text of version 4.'))
  })

  it('another account of this browser is refused, and gets its own page', async () => {
    server.write = () => Promise.reject(refusal(409, 'TOS_ACCEPT_ACCOUNT_CHANGED'))
    const { client } = open()
    await screen.findByTestId('accept-tos-checkbox')
    server.me = () => person({ id: 'u2' })
    await accept()
    await waitFor(() => expect(client.getQueryData(['auth', 'me'])).toEqual(person({ id: 'u2' })))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      i18n._(API_ERROR_MESSAGES.TOS_ACCEPT_ACCOUNT_CHANGED),
      { position: 'bottom-center' }, // the header above names who is signed in
    )
    await waitFor(() => expect(byId('accept-tos-checkbox')).not.toBeChecked())
    expect(asked('/onboarding/status')).toBe(0)
  })

  // Main queues such a press and sends it after the reconnect. Here nobody agrees to a text later,
  // away from the screen: the press is refused, and only another one sends.
  describe('pressed offline', () => {
    const connection = (is: boolean) => {
      online(is)
      act(() => onlineManager.setOnline(is))
    }
    afterEach(() => onlineManager.setOnline(true))
    const pressOffline = async () => {
      fireEvent.click(await screen.findByTestId('accept-tos-checkbox'))
      connection(false)
      click('accept-tos-button')
      expect(await screen.findByTestId('accept-tos-error')).toHaveTextContent(
        'Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться',
      )
    }
    const reconnect = async () => {
      connection(true)
      // the reconnect reads the terms again; a queued request would leave with it
      await waitFor(() => expect(asked('/tos/current')).toBe(2))
      await act(() => new Promise((done) => setTimeout(done, 5)))
      expect(api.post).not.toHaveBeenCalled()
    }

    it('nothing is sent, then or after the reconnect; another press sends the text on the screen', async () => {
      open(READER)
      await pressOffline()
      await reconnect()
      expect(byId('accept-tos-checkbox')).toBeChecked()
      click('accept-tos-button')
      await waitFor(() => expect(sentVersions()).toEqual([terms(3).id]))
    })

    it('a newer version came meanwhile: it is shown from its start and has to be ticked itself', async () => {
      open(READER)
      const old = await screen.findByRole('region')
      await pressOffline()
      server.terms = () => terms(4)
      await reconnect()
      expect(await screen.findByTestId('tos-changed-alert')).toBeInTheDocument()
      expect(screen.getByRole('region')).toHaveTextContent('Text of version 4.')
      expect(old).not.toBeInTheDocument()
      expect(byId('accept-tos-checkbox')).not.toBeChecked()
      click('accept-tos-button')
      await act(() => new Promise((done) => setTimeout(done, 5)))
      expect(api.post).not.toHaveBeenCalled()
      await accept()
      await waitFor(() => expect(sentVersions()).toEqual([terms(4).id]))
    })
  })

  it('an answer without a known reason still says what to do', async () => {
    server.write = () => Promise.reject(refusal(400))
    open()
    await accept()
    expect(await screen.findByTestId('accept-tos-error')).toHaveTextContent(
      'Не вдалося прийняти Умови використанняСпробуйте ще раз. Якщо не вийде, зверніться до адміністратора.',
    )
    expect(asked('/onboarding/status')).toBe(0)
  })
})

describe('an acceptance without an answer', () => {
  it.each([
    ['the request is lost', NO_ANSWER],
    ['the server fails', refusal(502)],
  ])('%s: the status says it is accepted', async (_name, error) => {
    server.write = () => Promise.reject(error)
    server.status = () => status({ requiresTos: false })
    const failures: string[] = []
    new MutationObserver(() => {
      if (screen.queryByTestId('accept-tos-error')) failures.push('shown')
    }).observe(document.body, { childList: true, subtree: true })
    open()
    await accept()
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith('Умови використання прийнято'),
    )
    await waitFor(() => expect(byId('accept-tos-button')).not.toHaveAttribute('aria-busy'))
    // the step stays for the time it fades out: no word of a failure in it, not for one frame
    expect(failures).toEqual([])
    click('accept-tos-button')
    expect(byId('accept-tos-button')).not.toHaveAttribute('aria-busy')
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('a new version that arrives in doubt waits until the doubt is gone', async () => {
    server.write = () => Promise.reject(NO_ANSWER)
    server.status = () => Promise.reject(NO_ANSWER)
    const { client } = open()
    await accept()
    await screen.findByTestId('step-unknown')
    server.terms = () => terms(4)
    await act(() => client.refetchQueries({ queryKey: ['tos-current'] }))
    expect(byId('step-unknown')).toBeInTheDocument()
    expect(screen.queryByTestId('tos-changed-alert')).not.toBeInTheDocument()
    server.status = () => status()
    // What has the focus at the moment the notice is on the page, before anything runs after it.
    let atOnce: boolean | undefined
    const seen = new MutationObserver(() => {
      atOnce ??= screen.queryByTestId('tos-changed-alert')?.matches(':focus')
    })
    seen.observe(document.body, { childList: true, subtree: true })
    click('check-step-button')
    expect(await screen.findByTestId('tos-changed-alert')).toHaveFocus()
    seen.disconnect()
    expect(atOnce).toBe(true)
  })

  it('a check that hears nothing about the account ends, and can be tried again', async () => {
    server.write = () => Promise.reject(NO_ANSWER)
    server.status = () => Promise.reject(NO_ANSWER)
    open()
    await accept()
    await screen.findByTestId('step-unknown')
    server.me = () => later().promise
    vi.useFakeTimers()
    click('check-step-button')
    await act(() => vi.advanceTimersByTimeAsync(7_900))
    expect(byId('check-step-button')).toHaveAttribute('aria-busy', 'true')
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(byId('check-step-button')).not.toHaveAttribute('aria-busy')
    expect(byId('step-unknown')).toBeInTheDocument()
  })

  it('the status does not answer: only a check goes on', async () => {
    server.write = () => Promise.reject(NO_ANSWER)
    server.status = () => Promise.reject(NO_ANSWER)
    open()
    await accept()
    expect(await screen.findByTestId('step-unknown')).toHaveTextContent(
      'Невідомо, чи умови прийнятоСервер цього не підтвердив. Перевірте, перш ніж приймати ще раз.',
    )
    expect(screen.queryByTestId('accept-tos-button')).not.toBeInTheDocument()
    server.status = () => status({ requiresTos: false })
    click('check-step-button')
    expect(byId('check-step-button')).toHaveAttribute('aria-busy', 'true')
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(api.post).toHaveBeenCalledTimes(1)
  })
})
