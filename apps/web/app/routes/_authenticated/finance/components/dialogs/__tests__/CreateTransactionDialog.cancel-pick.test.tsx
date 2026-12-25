/**
 * PR #1316 QA-M-1, on the receipt block of slice 2: a receipt whose form is left must not go on
 * uploading, or an unlinked RECEIPT document (and its S3 object) stays behind. A form that is kept
 * (a draft) keeps its upload.
 */
import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const auth = vi.hoisted(() => ({
  user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin One' },
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  useBlocker: () => ({ status: 'idle' }),
}))
vi.mock('@/context/auth', () => ({ useAuth: () => auth }))
const post = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: (...args: unknown[]) => post(...args) as unknown,
  },
}))
vi.mock('@/lib/image-preview', () => ({
  createImagePreviewUrl: () => Promise.resolve(null),
  revokeBlobUrl: () => {},
}))

import { setSessionCheck } from '@/lib/session-check'
import { dismissUpload, useUploads } from '@/lib/upload-queue'
import { answers, content, http } from '../../../__tests__/draft-fixtures'
import { getCreateDraft, openDraft, resetCreateDrafts, sendCreate } from '../../../create-drafts'
import { CreateTransactionDialog } from '../CreateTransactionDialog'

const photo = new File([new Uint8Array(1024)], 'IMG_0001.jpg', { type: 'image/jpeg' })
const signal = () => (post.mock.calls[0]![2] as { signal: AbortSignal }).signal
let jobs: ReturnType<typeof useUploads>
const onClose = vi.fn()

function Owner({ start }: { start: boolean }) {
  const [open, setOpen] = useState(start)
  jobs = useUploads()
  return (
    <CreateTransactionDialog
      open={open}
      onClose={() => {
        onClose()
        setOpen(false)
      }}
    />
  )
}
const show = (start = true) => showTree(<Owner start={start} />)
function showTree(tree: React.ReactElement) {
  return render(
    <I18nTestProvider>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {tree}
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}
const pick = async (file = photo) =>
  fireEvent.change(await screen.findByTestId('receipt-input-file'), { target: { files: [file] } })

beforeEach(async () => {
  localStorage.clear()
  resetCreateDrafts()
  auth.user = { ...auth.user, id: 'admin-1' }
  await loadCatalog('uk')
  vi.clearAllMocks()
  post.mockReturnValue(new Promise(() => {}))
})
afterEach(() => act(() => jobs.forEach((job) => dismissUpload(job.id))))

describe('the upload of a receipt whose form is left', () => {
  it('positive control: a picked file is uploading', async () => {
    show()
    await pick()
    expect(post).toHaveBeenCalledTimes(1)
    expect(signal().aborted).toBe(false)
    expect(jobs).toHaveLength(1)
  })

  it('stops when the person confirms, not before', async () => {
    show()
    await pick()
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    expect(onClose).not.toHaveBeenCalled()
    expect(signal().aborted).toBe(false)
    fireEvent.click(await screen.findByTestId('create-transaction-dirty-close-act'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(signal().aborted).toBe(true)
    expect(jobs).toEqual([])
  })

  it('goes on in a draft that is only folded, and stops when the draft is discarded', async () => {
    const server = answers()
    show(false)
    let id = ''
    act(() => void (id = sendCreate('admin-1', content({ type: 'EXPENSE', send: server.send }))))
    await server.fail(http(400))
    act(() => openDraft(id))
    await pick()
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    expect(signal().aborted).toBe(false)
    act(() => openDraft(id))
    expect(await screen.findByTestId('receipt-file')).toHaveTextContent('IMG_0001.jpg')
    fireEvent.click(screen.getByTestId('create-transaction-discard-draft'))
    fireEvent.click(await screen.findByTestId('create-transaction-discard-act'))
    expect(signal().aborted).toBe(true)
  })

  it('stops when another person signs in under the open form', async () => {
    let render = () => {}
    function Page() {
      const [, again] = useState(0)
      render = () => again((n) => n + 1)
      return <Owner start />
    }
    showTree(<Page />)
    await pick()
    auth.user = { ...auth.user, id: 'admin-2' }
    act(() => render())
    expect(signal().aborted).toBe(true)
    expect(jobs).toEqual([])
    expect(screen.queryByTestId('receipt-file')).not.toBeInTheDocument()
  })

  it('stops when the page is left', async () => {
    const view = show()
    await pick()
    view.unmount()
    expect(signal().aborted).toBe(true)
  })

  it('goes on when the page is left with the receipt in a draft', async () => {
    const server = answers()
    const view = show(false)
    let id = ''
    act(() => void (id = sendCreate('admin-1', content({ type: 'EXPENSE', send: server.send }))))
    await server.fail(http(400))
    act(() => openDraft(id))
    await pick()
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '77' },
    })
    view.unmount()
    expect(signal().aborted).toBe(false)
    // What was corrected is in the draft, though nobody pressed «Згорнути».
    expect(getCreateDraft(id)).toMatchObject({ amount: 77, form: { receipt: { file: photo } } })
  })

  it('a file picked for a create that failed is in the draft and in the next send', async () => {
    // A resend asks who is signed in; what became of an upload is kept by its file, so it has its own.
    setSessionCheck({
      confirmUserId: () => Promise.resolve(auth.user.id),
      knownUserId: () => auth.user.id,
    })
    const file = new File([new Uint8Array(1024)], 'IMG_0002.jpg', { type: 'image/jpeg' })
    const sent: unknown[] = []
    post.mockImplementation((url: string, body: unknown) => {
      if (url !== '/transactions/expense') return Promise.resolve({ data: { id: 'doc-1' } })
      sent.push(body)
      return Promise.reject(http(400))
    })
    show()
    fireEvent.click(await screen.findByTestId('create-transaction-kind-trigger'))
    fireEvent.click(await screen.findByTestId('create-transaction-type-expense'))
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: 'Хостинг' },
    })
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '40' },
    })
    await pick(file)
    await screen.findByText('Чек додано', { selector: 'p:not([role])' })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(sent).toHaveLength(1))
    const [id] = Object.keys(
      JSON.parse(localStorage.getItem('crm:new-transaction-sent:admin-1') ?? '{}') as object,
    )
    await waitFor(() => expect(getCreateDraft(id!)?.phase).toBe('failed'))

    act(() => openDraft(id!))
    // An uploaded file reads «Чек додано»; its name is the title.
    expect(await screen.findByTitle('IMG_0002.jpg')).toHaveTextContent('Чек додано')
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toMatchObject({ receiptDocumentId: 'doc-1' })
    expect(sent[1]).toEqual(sent[0])
  })

  it('another kind with a receipt keeps the file', async () => {
    show()
    fireEvent.click(await screen.findByTestId('create-transaction-kind-trigger'))
    fireEvent.click(await screen.findByTestId('create-transaction-type-expense'))
    await pick()
    fireEvent.click(screen.getByTestId('create-transaction-kind-trigger'))
    fireEvent.click(await screen.findByTestId('create-transaction-type-admin_income'))
    expect(screen.getByTestId('receipt-file')).toHaveTextContent('IMG_0001.jpg')
    expect(signal().aborted).toBe(false)
  })

  it.each([
    ['before it is done', false],
    ['once it is done', true],
  ])(
    'a kind without a receipt drops the file %s, and the next kind starts empty',
    async (_when, isDone) => {
      if (isDone) post.mockResolvedValue({ data: { id: 'doc-1' } })
      show()
      fireEvent.click(await screen.findByTestId('create-transaction-kind-trigger'))
      fireEvent.click(await screen.findByTestId('create-transaction-type-expense'))
      await pick()
      if (isDone) await screen.findByText('Чек додано', { selector: 'p:not([role])' })
      fireEvent.click(screen.getByTestId('create-transaction-kind-trigger'))
      fireEvent.click(await screen.findByTestId('create-transaction-type-salary'))
      expect(screen.queryByTestId('receipt-block')).not.toBeInTheDocument()
      expect(signal().aborted).toBe(true)
      expect(jobs).toEqual([])
      fireEvent.click(screen.getByTestId('create-transaction-kind-trigger'))
      fireEvent.click(await screen.findByTestId('create-transaction-type-expense'))
      expect(screen.getByTestId('receipt-pick')).toBeInTheDocument()
      expect(screen.queryByTestId('receipt-file')).not.toBeInTheDocument()
    },
  )
})
