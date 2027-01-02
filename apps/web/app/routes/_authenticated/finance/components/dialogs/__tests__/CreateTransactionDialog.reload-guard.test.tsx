/**
 * Task 0.6: the open create-transaction form holds the SW reload while it carries
 * typed input or a picked receipt, and releases it once cleared or closed.
 */
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { isReloadHeld } from '@/lib/reload-guard'
import { installFakePreviewWorker, pendingReplies } from '@/test/fake-preview-worker'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin One' } }),
}))
const post = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: (...args: unknown[]) => post(...args),
    patch: vi.fn(),
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { CreateTransactionDialog } from '../CreateTransactionDialog'

function renderDialog(open: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (o: boolean) => (
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <CreateTransactionDialog open={o} onClose={() => {}} />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const view = render(ui(open))
  return { ...view, setOpen: (o: boolean) => view.rerender(ui(o)) }
}

const photo = new File([new Uint8Array(1024)], 'IMG_0001.jpg', { type: 'image/jpeg' })

beforeEach(async () => {
  await loadCatalog('uk')
  post.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('CreateTransactionDialog reload guard', () => {
  it('holds while the amount is typed and releases when it is cleared', () => {
    const { unmount } = renderDialog(true)
    expect(isReloadHeld()).toBe(false)
    const amount = screen.getByTestId('amount-currency-amount-input')
    fireEvent.change(amount, { target: { value: '12' } })
    expect(isReloadHeld()).toBe(true)
    fireEvent.change(amount, { target: { value: '' } })
    expect(isReloadHeld()).toBe(false)
    unmount()
  })

  it('holds while notes are typed', () => {
    const { unmount } = renderDialog(true)
    fireEvent.change(screen.getByPlaceholderText('Додаткова інформація…'), {
      target: { value: 'n' },
    })
    expect(isReloadHeld()).toBe(true)
    unmount()
    expect(isReloadHeld()).toBe(false)
  })

  it('holds while a receipt link is entered', () => {
    const { unmount } = renderDialog(true)
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/r.pdf' },
    })
    expect(isReloadHeld()).toBe(true)
    unmount()
  })

  it('holds while a receipt link waits behind the File tab', () => {
    const { unmount } = renderDialog(true)
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.click(screen.getByTestId('receipt-input-mode-file'))
    expect(isReloadHeld()).toBe(false)
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/r.pdf' },
    })
    fireEvent.click(screen.getByTestId('receipt-input-mode-file'))
    expect(isReloadHeld()).toBe(true)
    unmount()
  })

  it('holds through a receipt photo pick: decoding, upload in flight, then the picked file', async () => {
    installFakePreviewWorker(photo, 'manual')
    let finishUpload: (doc: unknown) => void = () => {}
    post.mockReturnValue(new Promise((resolve) => (finishUpload = resolve)))
    const { unmount } = renderDialog(true)
    fireEvent.change(await screen.findByTestId('receipt-input-file'), {
      target: { files: [photo] },
    })
    // Decoding: no file name yet, so only the ReceiptInput upload hold covers it.
    expect(pendingReplies).toHaveLength(1)
    expect(isReloadHeld()).toBe(true)

    await act(async () => {
      pendingReplies.splice(0).forEach((reply) => reply())
      await new Promise((r) => setTimeout(r, 0))
    })
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(isReloadHeld()).toBe(true)

    await act(async () => {
      finishUpload({ data: { id: 'doc-1', name: 'IMG_0001.jpg', mimeType: 'image/jpeg' } })
      await new Promise((r) => setTimeout(r, 0))
    })
    // Upload settled: the picked receipt keeps the form dirty.
    expect(isReloadHeld()).toBe(true)
    // So does the same file behind the Link tab.
    await waitFor(() => expect(screen.getByTestId('receipt-input-mode-url')).toBeEnabled())
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    expect(isReloadHeld()).toBe(true)
    unmount()
    expect(isReloadHeld()).toBe(false)
  })

  it('releases when the dialog closes with input still in it', () => {
    const { setOpen, unmount } = renderDialog(true)
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '5' },
    })
    expect(isReloadHeld()).toBe(true)
    setOpen(false)
    expect(isReloadHeld()).toBe(false)
    unmount()
  })
})
