/** Signing the personal contract: what is shown, what holds the signature back, what is sent. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import {
  API_ERROR_MESSAGES,
  contractPreviewQuerySchema,
  type SessionUser,
  signContractSchema,
} from '@crm/shared'
import { i18n } from '@/lib/i18n'
import { loadCatalog } from '@/test/i18n'
import { setViewport } from '@/components/shell/__tests__/shell-test-utils'

vi.mock('@/lib/axios', async () => ({
  api: (await import('./__tests__/onboarding-server')).api,
}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import { SignContractStep } from './SignContractStep'
import {
  byId,
  click,
  FORBIDDEN,
  otherReads,
  renderStep,
  readContract,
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
} from './__tests__/onboarding-server'

const open = (user?: SessionUser) => renderStep((of) => <SignContractStep user={of} />, user)
const ready = async () => {
  await readContract()
  click('confirm-checkbox')
  expect(byId('sign-button')).toHaveAttribute('aria-disabled', 'false')
}
const sign = async () => {
  await ready()
  click('sign-button')
}
const settled = () => waitFor(() => expect(byId('sign-button')).not.toHaveAttribute('aria-busy'))

beforeEach(async () => {
  await loadCatalog('uk')
  resetServer()
  vi.clearAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('what is shown', () => {
  it('the contract of this user, the signer and the consent, without dashes or enum names', async () => {
    const { container } = open()
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    expect(api.get).toHaveBeenCalledExactlyOnceWith('/onboarding/contract/pdf', {
      // the API refuses when another account is signed in by now
      params: { userId: 'u1' },
      responseType: 'blob',
    })
    expect(byId('onboarding-title')).toHaveTextContent('Підписання контракту')
    expect(byId('sign-contract-form')).toHaveTextContent('Прочитайте контракт перед підписанням.')
    expect(screen.getByRole('region', { name: 'Контракт для підписання' })).toHaveTextContent(
      'Контракт, Іванов Іван Іванович.pdf',
    )
    expect(byId('signature-block')).toHaveTextContent('ПідписантІванов Іван Іванович')
    expect(byId('signature-block')).toHaveTextContent('ПідписЮридичне ПІБ з профілю')
    expect(byId('confirm-checkbox-label')).toHaveTextContent(
      /^Умови персонального контракту прочитано, погоджуюся з ними$/,
    )
    expect(byId('consent-hint')).toHaveTextContent('Спершу відкрийте контракт')
    expect(screen.queryAllByRole('alert')).toEqual([])
    expect(container.textContent).not.toMatch(FORBIDDEN)
  })

  it('the sign button is a full touch target below 1024 px', () => {
    open()
    // 48 px; only a wide screen with a mouse makes it lower.
    expect(byId('sign-button')).toHaveClass('h-12', 'lg:pointer-fine:h-10')
  })

  it('speaks English with the approved consent text', async () => {
    await loadCatalog('en')
    const { container } = open()
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    expect(byId('confirm-checkbox-label')).toHaveTextContent(
      /^I have read the terms of my personal contract and confirm them$/,
    )
    expect(byId('confirm-checkbox-label').textContent).not.toMatch(/[а-яіїєґ]/i)
    expect(container.textContent).not.toMatch(FORBIDDEN)
    expect(byId('sign-button')).toHaveTextContent('Sign the contract')
    expect(byId('consent-hint')).toHaveTextContent('Open the contract first')
  })

  it('opens the contract over the page, with its download', async () => {
    open()
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    expect(screen.queryByTestId('contract-preview-dialog')).not.toBeInTheDocument()
    click('open-contract-button')
    const dialog = within(byId('contract-preview-dialog'))
    expect(dialog.getByRole('heading', { name: 'Ваш контракт' })).toBeInTheDocument()
    expect(dialog.getByTitle('Попередній перегляд персонального контракту')).toHaveAttribute(
      'src',
      expect.stringContaining('blob:1'),
    )
    fireEvent.load(dialog.getByTitle('Попередній перегляд персонального контракту'))
    expect(dialog.queryByText(/Завантаження PDF/)).not.toBeInTheDocument()
    expect(byId('contract-download')).toHaveAttribute('href', 'blob:1')
    expect(byId('contract-download')).toHaveAttribute(
      'download',
      'Контракт, Іванов Іван Іванович.pdf',
    )
    fireEvent.click(dialog.getByRole('button', { name: 'Закрити' }))
    await waitFor(() =>
      expect(screen.queryByTestId('contract-preview-dialog')).not.toBeInTheDocument(),
    )
  })

  it('on a phone the contract is a sheet that unlocks the consent and gives the focus back', async () => {
    open()
    act(() => setViewport(375))
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    act(() => byId('open-contract-button').focus())
    click('open-contract-button')
    const sheet = screen.getByRole('dialog', { name: 'Ваш контракт' })
    expect(sheet).toHaveAttribute('data-presentation', 'bottom')
    expect(within(sheet).getByTestId('contract-download')).toHaveAttribute('href', 'blob:1')
    fireEvent.load(within(sheet).getByTitle('Попередній перегляд персонального контракту'))
    fireEvent.keyDown(byId('contract-preview-dialog'), { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByTestId('contract-preview-dialog')).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(byId('open-contract-button')).toHaveFocus())
    expect(byId('confirm-checkbox')).toHaveAttribute('aria-disabled', 'false')
  })
})

describe('what holds the signature back', () => {
  const expectRefused = (reason: string) => {
    const button = byId('sign-button')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-describedby', reason)
    // it names something that is there
    expect(button).toHaveAccessibleDescription(expect.stringMatching(/\S/))
    fireEvent.click(button)
    expect(button).not.toHaveAttribute('aria-busy')
    expect(api.post).not.toHaveBeenCalled()
  }

  it('the box is not ticked, or ticked off again', async () => {
    open()
    await readContract()
    expectRefused('sign-contract-consent')
    click('confirm-checkbox')
    expect(byId('sign-button')).toHaveAttribute('aria-disabled', 'false')
    expect(byId('sign-button')).not.toHaveAttribute('aria-describedby')
    click('confirm-checkbox')
    expectRefused('sign-contract-consent')
  })

  it('the contract is still on its way', () => {
    server.pdf = () => later().promise
    open()
    click('confirm-checkbox')
    click('open-contract-button')
    expect(screen.queryByTestId('contract-preview-dialog')).not.toBeInTheDocument()
    expect(byId('open-contract-button')).toHaveAttribute('aria-busy', 'true')
    // on its way is no failure
    expect(screen.queryByTestId('pdf-error')).not.toBeInTheDocument()
    expect(byId('open-contract-button')).toHaveTextContent('Попередній перегляд')
    expectRefused('sign-contract-document')
  })

  it('the contract did not load; the retry brings it and asks for the consent again', async () => {
    server.pdf = () => Promise.reject(NO_ANSWER)
    open()
    click('confirm-checkbox')
    await screen.findByTestId('pdf-error')
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося завантажити контракт')
    expectRefused('sign-contract-document')
    const answer = later<string>()
    server.pdf = () => answer.promise
    const retry = screen.getByRole('button', { name: 'Повторити' })
    retry.focus()
    fireEvent.click(retry)
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(retry).toHaveAccessibleName('Повторити')
    fireEvent.click(retry)
    expect(asked('/onboarding/contract/pdf')).toBe(2)
    await act(async () => answer.resolve('hash-2'))
    // the same button, so the focus is still on it
    expect(byId('open-contract-button')).toHaveFocus()
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    expect(screen.queryByTestId('pdf-error')).not.toBeInTheDocument()
    expect(byId('confirm-checkbox')).not.toBeChecked()
  })

  it.each([
    ['an empty file', () => 'hash-1', ''],
    ['a text without its hash', () => undefined, '%PDF-1.4'],
  ])('%s is a contract that did not load', async (_name, hash, bytes) => {
    server.pdf = hash
    server.pdfBytes = bytes
    open()
    await screen.findByTestId('pdf-error')
    expectRefused('sign-contract-document')
  })

  it('an old request that fails after the new one has arrived changes nothing', async () => {
    const old = later<string>()
    server.pdf = () => old.promise
    const { show } = open()
    server.pdf = () => 'hash-2'
    await show(person({ legalFullName: 'Іванов Іван' }))
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    await act(async () => old.reject(NO_ANSWER))
    expect(screen.queryByTestId('pdf-error')).not.toBeInTheDocument()
    expect(byId('open-contract-button')).toHaveTextContent('Попередній перегляд')
  })

  it('a contract taken back to draft: the account and the status are read again', async () => {
    server.pdf = () => Promise.reject(refusal(409, 'CONTRACT_NOT_READY'))
    const { client } = open()
    const others = otherReads(client)
    await screen.findByTestId('pdf-error')
    expect(client.getQueryState(['onboarding-status'])?.isInvalidated).toBe(true)
    await waitFor(() => expect(asked('/auth/me')).toBe(1))
    expect(others()).toEqual(UNTOUCHED)
  })

  it.each([null, '  '])('there is no legal name in the profile: %j', async (legalFullName) => {
    open(person({ legalFullName }))
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    click('confirm-checkbox')
    expectRefused('sign-contract-no-name')
    expect(byId('legal-name-missing-alert')).toHaveTextContent(
      'Юридичне ПІБ ще не заповнено. Напишіть адміністратору: підписати контракт можна буде, коли його заповнять.',
    )
    // Another name in its place would look like the one that signs.
    expect(byId('signature-block')).not.toHaveTextContent('Підписант')
    expect(byId('signature-block')).not.toHaveTextContent('Іван Іванов')
  })

  it('the admin looks at the page as this user', async () => {
    open(person({ impersonating: true, legalFullName: null }))
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    click('confirm-checkbox')
    expectRefused('sign-contract-explain-impersonating')
    expect(byId('sign-contract-impersonating-banner')).toHaveTextContent(
      'Ви увійшли як інший співробітник. Підписати його контракт може лише він сам. Щоб діяти від свого імені, натисніть «Повернутися до свого профілю»',
    )
  })

  it('a contract with other data of the user has to be agreed to again', async () => {
    const { show, unmount } = open()
    await ready()
    await show(person({ legalFullName: 'Петренко Іван Іванович' }))
    expect(byId('confirm-checkbox')).not.toBeChecked()
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    expect(asked('/onboarding/contract/pdf')).toBe(2)
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:1')
    unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:2')
  })

  it('the open contract goes away with the data it was made for', async () => {
    const { show } = open()
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    click('open-contract-button')
    expect(byId('contract-preview-dialog')).toBeInTheDocument()
    server.pdf = () => later().promise
    await show(person({ legalFullName: 'Петренко Іван Іванович' }))
    await waitFor(() =>
      expect(screen.queryByTestId('contract-preview-dialog')).not.toBeInTheDocument(),
    )
  })

  it('a page left before the contract came has nothing to give back', () => {
    server.pdf = () => later().promise
    open().unmount()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('an answer for the old data never replaces the new contract', async () => {
    const old = later<string>()
    server.pdf = () => old.promise
    const { show } = open()
    server.pdf = () => 'hash-new'
    await show(person({ legalFullName: 'Петренко Іван Іванович' }))
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    await act(async () => old.resolve('hash-old'))
    await sign()
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledExactlyOnceWith('/contracts/sign', {
        textHash: 'hash-new',
        userId: 'u1',
      }),
    )
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
  })
})

describe('the consent waits until the contract has been opened (owner, 2026-12-24)', () => {
  const HINT = 'Спершу відкрийте контракт'
  const expectLocked = () => {
    const box = byId('confirm-checkbox')
    expect(box).toHaveAttribute('aria-disabled', 'true')
    expect(box).toHaveAccessibleDescription(HINT)
    expect(byId('consent-hint')).not.toHaveClass('invisible')
    fireEvent.click(box)
    expect(box).not.toBeChecked()
    expect(byId('sign-button')).toHaveAttribute('aria-disabled', 'true')
  }
  const expectUnlocked = () => {
    const box = byId('confirm-checkbox')
    expect(box).toHaveAttribute('aria-disabled', 'false')
    expect(box).not.toHaveAttribute('aria-describedby')
    // its line stays, so nothing moves
    expect(byId('consent-hint')).toHaveClass('invisible')
    fireEvent.click(box)
    expect(box).toBeChecked()
  }
  const openPreview = async () => {
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    click('open-contract-button')
  }
  const frame = () => screen.getByTitle('Попередній перегляд персонального контракту')

  it('is locked at the start, can take the focus and says why', async () => {
    open()
    expectLocked()
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    expectLocked()
    byId('confirm-checkbox').focus()
    expect(byId('confirm-checkbox')).toHaveFocus()
    expect(byId('sign-button')).toHaveAccessibleDescription(HINT)
  })

  it('opens once the preview has shown the contract, and stays open when it is closed', async () => {
    open()
    await openPreview()
    expectLocked() // the window is open, the document is not there yet
    fireEvent.load(frame())
    fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    expectUnlocked()
  })

  it('a preview that fails opens nothing, the download of the same document does', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    open()
    await openPreview()
    act(() => vi.advanceTimersByTime(3000))
    vi.useRealTimers()
    expect(screen.getByText('Браузер заблокував вбудований перегляд PDF')).toBeInTheDocument()
    expectLocked()
    click('contract-download')
    expectUnlocked()
  })

  it('a browser without a PDF viewer opens nothing until the link is used', async () => {
    vi.stubGlobal('navigator', {
      onLine: true,
      userAgent: 'x',
      platform: 'x',
      maxTouchPoints: 0,
      pdfViewerEnabled: false,
    })
    open()
    await openPreview()
    expect(screen.queryByTitle('Попередній перегляд персонального контракту')).toBeNull()
    expectLocked()
    // one way to save it, not two
    expect(screen.getAllByRole('link')).toEqual([byId('contract-download')])
    click('contract-download')
    expectUnlocked()
  })

  it('a contract that did not load opens nothing', async () => {
    server.pdf = () => Promise.reject(NO_ANSWER)
    open()
    await screen.findByTestId('pdf-error')
    expectLocked()
  })

  it('another text has to be opened again', async () => {
    server.write = () => Promise.reject(refusal(409, 'CONTRACT_TEXT_CHANGED'))
    open()
    await sign()
    await waitFor(() => expect(asked('/onboarding/contract/pdf')).toBe(2))
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    expectLocked()
    await readContract()
    expectUnlocked()
  })

  it('so does the contract of another account', async () => {
    const { show } = open()
    await ready()
    await show(person({ id: 'u2' }))
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    expectLocked()
  })
})

describe('signing', () => {
  it('signs the text on the screen once, and keeps the button as it is meanwhile', async () => {
    const answer = later<object>()
    server.write = () => answer.promise
    const { client } = open()
    await sign()
    // Two presses before the next render.
    act(() => {
      byId('sign-button').click()
      byId('sign-button').click()
    })
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    const button = byId('sign-button')
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveTextContent(/^Підписати контракт$/)
    fireEvent.click(button)

    server.status = () => status({ requiresContract: false })
    await act(async () => answer.resolve({ contractNumber: 'CHK-1-2026' }))
    await waitFor(() =>
      expect(client.getQueryData(['onboarding-status'])).toEqual(
        status({ requiresContract: false }),
      ),
    )
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/contracts/sign', {
      textHash: 'hash-1',
      userId: 'u1',
    })
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Контракт підписано, номер CHK-1-2026')
    // the step fades out and can still be clicked
    await settled()
    click('sign-button')
    await settled()
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('sign-contract-error')).not.toBeInTheDocument()
  })

  it('every request names the account the step was opened for, in the shape the API demands', async () => {
    const id = '3f0c1f0e-6f0b-4b63-9d3a-5a1f2f1d7c11'
    const previews = () =>
      api.get.mock.calls
        .filter(([url]) => url === '/onboarding/contract/pdf')
        .map(([, config]) => (config as { params: unknown }).params)
    server.pdf = () => Promise.reject(NO_ANSWER)
    open(person({ id }))
    // the first read fails, the retry brings the contract
    expect(await screen.findByTestId('pdf-error')).toBeInTheDocument()
    const hash = 'a'.repeat(64)
    server.pdf = () => hash
    click('open-contract-button')
    // refused for another text: the contract is read again and signed
    server.write = () => Promise.reject(refusal(409, 'CONTRACT_TEXT_CHANGED'))
    await waitFor(() => expect(screen.queryByTestId('pdf-error')).not.toBeInTheDocument())
    await sign()
    await waitFor(() => expect(previews()).toHaveLength(3))
    server.write = () => ({ contractNumber: 'CHK-1-2026' })
    // the file is opened and downloaded from memory, with no request of its own
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    click('open-contract-button')
    expect(byId('contract-download')).toHaveAttribute('href', 'blob:2')
    fireEvent.click(byId('contract-download'))
    expect(previews()).toHaveLength(3)
    fireEvent.keyDown(byId('contract-preview-dialog'), { key: 'Escape' })
    await sign()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))

    for (const params of previews())
      expect(contractPreviewQuerySchema.parse(params)).toEqual({ userId: id })
    for (const [url, body] of api.post.mock.calls) {
      expect(url).toBe('/contracts/sign')
      expect(signContractSchema.parse(body)).toEqual({ userId: id, textHash: hash })
    }
  })

  it('a contract the status asks for once more is locked until it is opened, then signed', async () => {
    const { client } = open()
    watchStatus(client)
    server.pdf = () => 'hash-2'
    await sign()
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(asked('/onboarding/contract/pdf')).toBe(2))
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    expect(byId('confirm-checkbox')).not.toBeChecked()
    expect(byId('confirm-checkbox')).toHaveAttribute('aria-disabled', 'true')
    click('confirm-checkbox')
    click('sign-button')
    expect(byId('confirm-checkbox')).not.toBeChecked()
    expect(api.post).toHaveBeenCalledTimes(1)

    server.status = () => status({ requiresContract: false })
    await sign()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
    expect(api.post).toHaveBeenLastCalledWith('/contracts/sign', {
      textHash: 'hash-2',
      userId: 'u1',
    })
    // done: a press while the step fades out sends nothing, and no other contract is read
    await settled()
    click('sign-button')
    await act(() => new Promise((done) => setTimeout(done, 5)))
    expect(api.post).toHaveBeenCalledTimes(2)
    expect(asked('/onboarding/contract/pdf')).toBe(2)
  })

  it('another account of this browser is refused, and gets its own page', async () => {
    server.write = () => Promise.reject(refusal(409, 'CONTRACT_SIGN_ACCOUNT_CHANGED'))
    const others = otherReads(open().client)
    await ready()
    server.me = () => person({ id: 'u2', legalFullName: 'Борис Другий' })
    click('sign-button')
    await waitFor(() => expect(byId('signature-block')).toHaveTextContent('Борис Другий'))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      i18n._(API_ERROR_MESSAGES.CONTRACT_SIGN_ACCOUNT_CHANGED),
      { position: 'bottom-center' }, // the header above names who is signed in
    )
    expect(byId('confirm-checkbox')).not.toBeChecked()
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/contracts/sign', {
      textHash: 'hash-1',
      userId: 'u1',
    })
    expect(asked('/onboarding/status')).toBe(0)
    expect(others()).toEqual(UNTOUCHED)
  })

  it('refuses offline at the press and sends nothing by itself later', async () => {
    open()
    await ready()
    online(false)
    click('sign-button')
    expect(await screen.findByTestId('sign-contract-error')).toHaveTextContent(
      'Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться',
    )
    expect(api.post).not.toHaveBeenCalled()
    online(true)
    fireEvent(window, new Event('online'))
    await settled()
    expect(api.post).not.toHaveBeenCalled()
    expect(byId('confirm-checkbox')).toBeChecked()
    click('sign-button')
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  })

  it('a changed contract is shown, read and ticked again, and only then signed', async () => {
    server.write = () => Promise.reject(refusal(409, 'CONTRACT_TEXT_CHANGED'))
    const others = otherReads(open().client)
    await ready()
    server.pdf = () => 'hash-2'
    click('sign-button')
    const notice = await screen.findByTestId('contract-text-changed-alert')
    expect(notice).toHaveTextContent(i18n._(API_ERROR_MESSAGES.CONTRACT_TEXT_CHANGED))
    expect(notice).toHaveFocus()
    expect(screen.queryByTestId('sign-contract-error')).not.toBeInTheDocument()
    await waitFor(() => expect(asked('/onboarding/contract/pdf')).toBe(2))
    expect(byId('confirm-checkbox')).not.toBeChecked()
    // the changed text can carry another legal name
    expect(asked('/auth/me')).toBe(1)
    expect(others()).toEqual(UNTOUCHED)

    server.write = () => ({ contractNumber: 'CHK-1-2026' })
    await sign()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
    expect(api.post).toHaveBeenLastCalledWith('/contracts/sign', {
      textHash: 'hash-2',
      userId: 'u1',
    })
  })

  it('closes the old contract that is open when the new one comes', async () => {
    const answer = later<object>()
    server.write = () => answer.promise
    open()
    await sign()
    click('open-contract-button')
    expect(byId('contract-preview-dialog')).toBeInTheDocument()
    await act(async () => answer.reject(refusal(409, 'CONTRACT_TEXT_CHANGED')))
    await waitFor(() => expect(byId('open-contract-button')).not.toHaveAttribute('aria-busy'))
    await waitFor(() => expect(asked('/onboarding/contract/pdf')).toBe(2))
    expect(screen.queryByTestId('contract-preview-dialog')).not.toBeInTheDocument()
  })

  it('confirms for the account and the text of the press, whatever the page knows by then', async () => {
    const answer = later<object>()
    server.write = () => answer.promise
    const { client, show } = open()
    await sign()
    // the same account with another name: the page loads its contract again meanwhile
    server.pdf = () => later().promise
    await show(person({ legalFullName: 'Петренко Іван Іванович' }))
    server.status = () => Promise.reject(NO_ANSWER)
    await act(async () => answer.resolve({ contractNumber: 'CHK-1-2026' }))
    await waitFor(() =>
      expect(client.getQueryData(['onboarding-status'])).toEqual(
        status({ requiresContract: false }),
      ),
    )
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/contracts/sign', {
      textHash: 'hash-1',
      userId: 'u1',
    })
  })

  it.each([
    ['LEGAL_NAME_REQUIRED', 400],
    ['ADMIN_DOES_NOT_SIGN_CONTRACTS', 403],
    ['CONTRACT_SIGN_IMPERSONATION', 403],
  ] as const)('%s: says why, and asks for nothing more', async (code, answer) => {
    server.write = () => Promise.reject(refusal(answer, code))
    open()
    await sign()
    expect(await screen.findByTestId('sign-contract-error')).toHaveTextContent(
      `Не вдалося підписати контракт${i18n._(API_ERROR_MESSAGES[code])}`,
    )
    expect(asked('/onboarding/status')).toBe(0)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('an answer without a known reason still says what to do', async () => {
    server.write = () => Promise.reject(refusal(400))
    open()
    await sign()
    expect(await screen.findByTestId('sign-contract-error')).toHaveTextContent(
      'Не вдалося підписати контрактСпробуйте ще раз. Якщо не вийде, зверніться до адміністратора.',
    )
  })
})

describe('a signature without an answer', () => {
  it.each([
    ['the request is lost', NO_ANSWER],
    ['the server fails', refusal(502)],
    ['another tab has signed', refusal(409, 'CONTRACT_NOT_READY')],
  ])('%s: the status says it is signed', async (_name, error) => {
    server.write = () => Promise.reject(error)
    server.status = () => status({ requiresContract: false })
    const failures: string[] = []
    new MutationObserver(() => {
      if (screen.queryByTestId('sign-contract-error')) failures.push('shown')
    }).observe(document.body, { childList: true, subtree: true })
    const { client } = open()
    await sign()
    await waitFor(() => expect(toast.success).toHaveBeenCalledExactlyOnceWith('Контракт підписано'))
    await settled()
    // the step stays for the time it fades out: no word of a failure in it, not for one frame
    expect(failures).toEqual([])
    expect(client.getQueryData(['onboarding-status'])).toEqual(status({ requiresContract: false }))
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('the status says it is not signed: the page says so and the press is free again', async () => {
    server.write = () => Promise.reject(NO_ANSWER)
    const read = later<object>()
    server.status = () => read.promise
    const others = otherReads(open().client)
    await sign()
    await waitFor(() => expect(asked('/onboarding/status')).toBe(1))
    expect(byId('sign-button')).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByTestId('sign-contract-error')).not.toBeInTheDocument()
    fireEvent.click(byId('sign-button'))
    await act(async () => read.resolve(status()))
    expect(await screen.findByTestId('sign-contract-error')).toHaveTextContent('Спробуйте ще раз.')
    expect(others()).toEqual(UNTOUCHED)
    expect(byId('confirm-checkbox')).toBeChecked()
    expect(byId('sign-button')).toHaveAttribute('aria-disabled', 'false')
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('the status does not answer: nothing can be signed until a check has read it', async () => {
    server.write = () => Promise.reject(NO_ANSWER)
    server.status = () => Promise.reject(NO_ANSWER)
    open()
    await sign()
    expect(await screen.findByTestId('step-unknown')).toHaveTextContent(
      'Невідомо, чи контракт підписаноСервер цього не підтвердив. Перевірте, перш ніж підписувати ще раз.',
    )
    expect(screen.queryByTestId('sign-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sign-contract-error')).not.toBeInTheDocument()
    expect(asked('/onboarding/status')).toBe(1)

    click('check-step-button')
    expect(byId('check-step-button')).toHaveAttribute('aria-busy', 'true')
    await waitFor(() => expect(asked('/onboarding/status')).toBe(2))
    await waitFor(() => expect(byId('check-step-button')).not.toHaveAttribute('aria-busy'))
    expect(byId('step-unknown')).toBeInTheDocument()

    server.status = () => status()
    click('check-step-button')
    expect(await screen.findByTestId('sign-button')).toHaveAttribute('aria-disabled', 'false')
    expect(screen.queryByTestId('step-unknown')).not.toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('the session does not answer: the status could be that of another account', async () => {
    server.write = () => Promise.reject(NO_ANSWER)
    open()
    await ready()
    server.me = () => Promise.reject(NO_ANSWER)
    click('sign-button')
    await screen.findByTestId('step-unknown')
    expect(asked('/onboarding/status')).toBe(0)
  })

  it('the check asks for the account first: the status of another one says nothing', async () => {
    server.write = () => {
      server.me = () => person({ id: 'u2' })
      return Promise.reject(NO_ANSWER)
    }
    server.status = () => status({ requiresContract: false })
    const { client } = open()
    await sign()
    await waitFor(() => expect(client.getQueryData(['auth', 'me'])).toEqual(person({ id: 'u2' })))
    // the page of the new account, which has not agreed to anything
    await waitFor(() => expect(byId('confirm-checkbox')).not.toBeChecked())
    expect(asked('/onboarding/status')).toBe(0)
    expect(toast.success).not.toHaveBeenCalled()
  })
})
