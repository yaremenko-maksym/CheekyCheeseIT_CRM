/** The receipt of the add-transaction sheet and the upload behind it (Task 1.3, slice 2). */
import { useState } from 'react'
import { AxiosError, AxiosHeaders } from 'axios'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const env = vi.hoisted(() => ({ role: 'ADMIN' }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'u1', role: env.role } }) }))
type Input = {
  file: File
  category: string
  onProgress: (pct: number) => void
  signal: AbortSignal
}
const { uploadDocument } = vi.hoisted(() => ({ uploadDocument: vi.fn() }))
vi.mock('@/hooks/use-documents', () => ({ uploadDocument }))
const { preview, revoke } = vi.hoisted(() => ({ preview: vi.fn(), revoke: vi.fn() }))
vi.mock('@/lib/image-preview', () => ({ createImagePreviewUrl: preview, revokeBlobUrl: revoke }))

import { dismissUpload, enqueueUpload, useUploads } from '@/lib/upload-queue'
import { emptyReceiptState, type ReceiptState } from '../../../ReceiptInput'
import { ReceiptBlock } from '../ReceiptBlock'
import { dropReceiptUpload, withUploadedDocument } from '../receipt-upload'

const photo = new File([new Uint8Array(2048)], 'IMG_0001.jpg', { type: 'image/jpeg' })
const pdf = new File(['%PDF'], 'invoice.pdf', { type: 'application/pdf' })

type Answer = { ok: () => Promise<void>; fail: (error: unknown) => Promise<void>; input: Input }
let answers: Answer[]
let current: ReceiptState
let jobs: ReturnType<typeof useUploads>
const invalidate = vi.fn()

function Form({
  start,
  ...props
}: { start: ReceiptState } & Partial<Parameters<typeof ReceiptBlock>[0]>) {
  const [receipt, setReceipt] = useState(start)
  jobs = useUploads()
  current = withUploadedDocument(receipt)
  return (
    <ReceiptBlock
      receipt={current}
      onChange={setReceipt}
      isExplorerOnly={false}
      finePointer
      error={undefined}
      {...props}
    />
  )
}
let show: (props: Partial<Parameters<typeof ReceiptBlock>[0]>) => void
function open(
  props: Partial<Parameters<typeof ReceiptBlock>[0]> = {},
  start = emptyReceiptState(),
) {
  const qc = new QueryClient()
  qc.invalidateQueries = invalidate
  const tree = (extra: typeof props) => (
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <Form start={start} {...extra} />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const view = render(tree(props))
  show = (extra) => view.rerender(tree(extra))
  return view
}
const byId = (id: string) => screen.getByTestId(`receipt-${id}`)
const press = (id: string) => fireEvent.click(byId(id))
const pick = (file: File = photo) =>
  fireEvent.change(byId('input-file'), { target: { files: [file] } })
const alert = () => screen.queryByRole('alert')
const noAnswer = () => new AxiosError('Network Error', 'ERR_NETWORK')
const refused = (status = 413) =>
  // The interceptor has already put the text for the person into the message.
  new AxiosError('File too large', 'ERR_BAD_REQUEST', undefined, undefined, {
    status,
    statusText: '',
    headers: {},
    config: { headers: new AxiosHeaders() },
    data: {},
  })

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  env.role = 'ADMIN'
  answers = []
  preview.mockResolvedValue('blob:thumb')
  uploadDocument.mockImplementation(
    (input: Input) =>
      new Promise((resolve, reject) => {
        const n = answers.length + 1
        answers.push({
          input,
          ok: () => act(async () => resolve({ id: `doc-${n}` })),
          fail: (error) => act(async () => reject(error as Error)),
        })
      }),
  )
})
afterEach(() => {
  // The queue is one for the whole app.
  act(() => jobs.forEach((job) => dismissUpload(job.id)))
})

describe('the empty picker', () => {
  it.each([
    [true, 'Перетягніть файл сюди або виберіть'],
    [false, 'Камера, фото або файл'],
  ])('fine pointer %s: says how to add a file', (finePointer, hint) => {
    open({ finePointer })
    expect(byId('pick')).toHaveAccessibleName(`Додати чек ${hint}`)
    expect(screen.getByRole('group', { name: 'Чек' })).toBeInTheDocument()
    expect(alert()).not.toBeInTheDocument()
    expect(byId('pick')).not.toHaveAttribute('data-invalid')
  })

  it('a press opens the file dialog of the browser', () => {
    open()
    const chooser = vi.spyOn(byId('input-file'), 'click')
    press('pick')
    expect(chooser).toHaveBeenCalledTimes(1)
  })

  it('takes a dropped file, and never lets the browser open it', () => {
    open()
    expect(fireEvent.dragOver(byId('pick'))).toBe(false)
    expect(fireEvent.drop(byId('pick'), { dataTransfer: { files: [pdf] } })).toBe(false)
    expect(uploadDocument).toHaveBeenCalledTimes(1)
    expect(current.fileName).toBe('invoice.pdf')
  })

  it('a cancelled file dialog and a drop without a file change nothing', () => {
    open()
    fireEvent.change(byId('input-file'), { target: { files: [] } })
    fireEvent.change(byId('input-file'), { target: { files: null } })
    fireEvent.drop(byId('pick'), { dataTransfer: { files: [] } })
    expect(uploadDocument).not.toHaveBeenCalled()
    expect(byId('pick')).toBeInTheDocument()
  })

  it('shows what the submit found missing', () => {
    open({ error: 'Прикріпіть чек або посилання' })
    expect(alert()).toHaveTextContent('Прикріпіть чек або посилання')
    expect(byId('pick')).toHaveAttribute('data-invalid', 'true')
    expect(byId('pick')).toHaveAccessibleDescription('Прикріпіть чек або посилання')
  })
})

describe('a file', () => {
  it('is sent at once, shows its progress and ends as an attached receipt', async () => {
    open()
    pick()
    expect(uploadDocument).toHaveBeenCalledTimes(1)
    expect(answers[0]!.input).toMatchObject({ file: photo, category: 'RECEIPT' })
    expect(current).toMatchObject({
      mode: 'file',
      fileName: 'IMG_0001.jpg',
      mimeType: 'image/jpeg',
    })
    expect(byId('file')).toHaveTextContent('IMG_0001.jpg')
    expect(screen.getByRole('status')).toHaveTextContent('Завантаження чека')
    act(() => answers[0]!.input.onProgress(42))
    expect(byId('percent')).toHaveTextContent('42%')
    const ring = screen.getByRole('progressbar', { name: 'Завантаження чека' })
    expect(ring).toHaveAttribute('aria-valuenow', '42')
    expect(ring.innerHTML).toContain('stroke-dasharray="42 100"')
    expect(screen.getByRole('button', { name: 'Видалити чек' })).toBe(byId('remove'))
    expect(byId('replace').innerHTML).not.toContain('svg')
    expect(byId('file')).not.toHaveTextContent('КБ')

    await answers[0]!.ok()
    expect(current.documentId).toBe('doc-1')
    expect(byId('file')).toHaveTextContent('Чек додано')
    expect(byId('file')).toHaveTextContent('2,0 КБ')
    expect(screen.getByRole('status')).toHaveTextContent('Чек додано')
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(alert()).not.toBeInTheDocument()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['documents'] })
  })

  it('shows its own progress, not that of another upload', () => {
    act(() => void enqueueUpload('other.pdf', () => new Promise(() => {})))
    open()
    pick()
    act(() => answers[0]!.input.onProgress(42))
    expect(byId('percent')).toHaveTextContent('42%')
  })

  it('the same file can be chosen again', () => {
    open()
    const input = byId('input-file') as HTMLInputElement
    const clear = vi.spyOn(input, 'value', 'set')
    pick()
    expect(clear).toHaveBeenCalledWith('')
  })

  it('keeps the focus in the block on every step', async () => {
    open()
    pick()
    expect(byId('replace')).toHaveFocus()
    await answers[0]!.fail(noAnswer())
    press('retry')
    expect(byId('replace')).toHaveFocus()
    press('remove')
    expect(byId('pick')).toHaveFocus()
    press('input-mode-url')
    expect(byId('input-url-field')).toHaveFocus()
    press('input-mode-file')
    expect(byId('pick')).toHaveFocus()
  })

  it('an upload that ends does not take the focus from another field', async () => {
    open()
    pick()
    act(() => byId('remove').focus())
    await answers[0]!.ok()
    expect(byId('remove')).toHaveFocus()
  })

  it('a lost answer is not called a failure, and «Повторити» sends the same file', async () => {
    open()
    pick()
    await answers[0]!.fail(noAnswer())
    expect(alert()).toHaveTextContent('Відповіді немає. Невідомо, чи завантажився чек.')
    expect(byId('file')).toHaveTextContent('Результат невідомий')
    expect(byId('file')).not.toHaveTextContent('Не завантажено')
    expect(byId('retry')).toHaveAttribute('data-invalid', 'true')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    press('retry')
    expect(answers[1]!.input.file).toBe(photo)
    expect(answers[1]!.input.signal.aborted).toBe(false)
    expect(jobs).toHaveLength(1)
    expect(alert()).not.toBeInTheDocument()
    await answers[1]!.ok()
    expect(current.documentId).toBe('doc-2')
  })

  it('a refusal of the server is shown in its own words', async () => {
    open()
    pick()
    await answers[0]!.fail(refused())
    expect(alert()).toHaveTextContent('File too large')
    expect(byId('file')).toHaveTextContent('Не завантажено')
    expect(byId('file')).not.toHaveTextContent('Результат невідомий')
  })

  it('a gateway that gave up says nothing about the upload either', async () => {
    open()
    pick()
    await answers[0]!.fail(refused(504))
    expect(alert()).toHaveTextContent('Невідомо, чи завантажився чек')
  })

  it('without a connection nothing is sent, and that is certain', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValueOnce(false)
    open()
    pick()
    await act(async () => {})
    expect(uploadDocument).not.toHaveBeenCalled()
    expect(alert()).toHaveTextContent('Чек не завантажився: немає з’єднання')
    expect(byId('file')).toHaveTextContent('Не завантажено')
  })

  it('a failure without a text gets one', async () => {
    open()
    pick()
    await answers[0]!.fail({ response: { status: 418, data: {} } })
    expect(alert()).toHaveTextContent('Не вдалося завантажити чек')
  })

  it('a retry from the pill of the uploads counts as well', async () => {
    open()
    pick()
    await answers[0]!.fail(noAnswer())
    act(() => jobs[0]!.retry())
    expect(byId('percent')).toBeInTheDocument()
    await answers[1]!.ok()
    expect(current.documentId).toBe('doc-2')
  })

  it('a failed one can be replaced', async () => {
    open()
    pick()
    await answers[0]!.fail(noAnswer())
    expect(byId('replace').innerHTML).toContain('svg')
    const chooser = vi.spyOn(byId('input-file'), 'click')
    press('replace')
    expect(chooser).toHaveBeenCalledTimes(1)
    pick(pdf)
    expect(jobs.map((job) => job.label)).toEqual(['invoice.pdf'])
  })

  it.each([
    ['a lost answer', noAnswer],
    ['a refusal', refused],
  ])('after %s the receipt can be removed, and a link taken instead', async (_why, error) => {
    open()
    pick()
    await answers[0]!.fail(error())
    expect(byId('remove')).toHaveAccessibleName('Видалити чек')
    press('remove')
    expect(alert()).not.toBeInTheDocument()
    expect(jobs).toHaveLength(0)
    expect(byId('pick')).toHaveFocus()
    press('input-mode-url')
    expect(current).toEqual({ ...emptyReceiptState(), mode: 'url' })
  })

  it.each([['remove'], ['replace']])('%s: the old one is not sent any further', (how) => {
    open()
    pick()
    if (how === 'remove') press('remove')
    else pick(pdf)
    expect(answers[0]!.input.signal.aborted).toBe(true)
    expect(jobs.map((job) => job.label)).toEqual(how === 'remove' ? [] : ['invoice.pdf'])
    expect(current.fileName).toBe(how === 'remove' ? '' : 'invoice.pdf')
  })

  it('an upload that outlives the form is found by the next one', async () => {
    const view = open()
    pick()
    const kept = current
    view.unmount()
    await answers[0]!.ok()
    open({}, kept)
    expect(byId('file')).toHaveTextContent('Чек додано')
  })

  it('shows the error of the submit under a running upload', () => {
    open()
    pick()
    show({ error: 'Чек ще завантажується' })
    expect(alert()).toHaveTextContent('Чек ще завантажується')
    expect(byId('replace')).toHaveAttribute('data-invalid', 'true')
  })
})

describe('the small picture', () => {
  it('of a photo is its copy; it is let go with the file', async () => {
    open()
    pick()
    expect(await screen.findByTestId('receipt-thumb')).toHaveAttribute('src', 'blob:thumb')
    expect(preview).toHaveBeenCalledWith(photo, 132, { fallback: 'none' })
    press('remove')
    expect(revoke).toHaveBeenCalledWith('blob:thumb')
  })

  it('that comes after the file is gone is let go too', async () => {
    let done = (_url: string) => {}
    preview.mockReturnValue(new Promise((resolve) => (done = resolve)))
    open()
    pick()
    press('remove')
    await act(async () => done('blob:late'))
    expect(revoke).toHaveBeenCalledWith('blob:late')
  })

  it('of the last file is not shown for the next', async () => {
    open()
    pick()
    await screen.findByTestId('receipt-thumb')
    preview.mockReturnValue(new Promise(() => {}))
    pick(new File(['x'], 'b.png', { type: 'image/png' }))
    expect(screen.queryByTestId('receipt-thumb')).not.toBeInTheDocument()
  })

  it('a PDF gets none; a file without a type may be a photo', () => {
    open()
    pick(pdf)
    expect(preview).not.toHaveBeenCalled()
    pick(new File(['x'], 'cloud', { type: '' }))
    expect(preview).toHaveBeenCalledTimes(1)
  })

  it('one that cannot be drawn gives way to the icon', async () => {
    open()
    pick()
    fireEvent.error(await screen.findByTestId('receipt-thumb'))
    expect(screen.queryByTestId('receipt-thumb')).not.toBeInTheDocument()
  })

  it('a PDF and a photo have icons of their own', async () => {
    preview.mockResolvedValue(null)
    open()
    pick(pdf)
    expect(byId('file').innerHTML).toContain('lucide-file-text')
    pick()
    await act(async () => {})
    expect(byId('file').innerHTML).not.toContain('lucide-file-text')
  })
})

describe('a link', () => {
  it('a link pasted with spaces around it is taken without them', () => {
    open()
    press('input-mode-url')
    const field = byId('input-url-field')
    // A browser keeps the spaces of a url field; happy-dom drops them, so it gets a text field.
    field.setAttribute('type', 'text')
    fireEvent.change(field, { target: { value: ' https://example.test/r ' } })
    expect(current).toMatchObject({ externalUrl: 'https://example.test/r' })
  })

  it('takes the place of the picker and is checked when the field is left', () => {
    open()
    press('input-mode-url')
    const field = byId('input-url-field')
    expect(field).toHaveAccessibleName('Посилання на чек')
    expect(field).toHaveAttribute('placeholder', 'https://')
    expect(field).toHaveAttribute('spellcheck', 'false')
    fireEvent.change(field, { target: { value: 'https://etherscan.io/tx/0xabc' } })
    expect(current).toEqual({
      ...emptyReceiptState(),
      mode: 'url',
      externalUrl: 'https://etherscan.io/tx/0xabc',
    })
    expect(alert()).not.toBeInTheDocument()
    fireEvent.blur(field)
    expect(alert()).toBeInTheDocument()
    expect(field).toBeInvalid()
    expect(field).toHaveAccessibleDescription(alert()!.textContent!)
    fireEvent.change(field, { target: { value: 'https://drive.google.com/a' } })
    fireEvent.blur(field)
    expect(alert()).not.toBeInTheDocument()
    expect(field).not.toHaveAttribute('aria-describedby')
    expect(field).toBeValid()
  })

  it('USDT takes only a link to the transaction', () => {
    open({ isExplorerOnly: true })
    expect(byId('input-url-field')).toHaveAccessibleName('Посилання на транзакцію, лише для USDT')
    expect(byId('input-url-field')).toHaveAttribute('placeholder', 'https://etherscan.io/tx/0x')
    expect(screen.queryByTestId('receipt-input-file')).not.toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument()
  })

  it('USDT: a link of another site is refused when the field is left, an empty one is not', () => {
    open({ isExplorerOnly: true })
    const field = byId('input-url-field')
    fireEvent.blur(field)
    expect(alert()).not.toBeInTheDocument()
    fireEvent.change(field, { target: { value: 'https://drive.google.com/a' } })
    fireEvent.blur(field)
    expect(alert()).toHaveTextContent('etherscan.io, tronscan.org')
    fireEvent.change(field, { target: { value: `https://etherscan.io/tx/0x${'a'.repeat(64)}` } })
    fireEvent.blur(field)
    expect(alert()).not.toBeInTheDocument()
    fireEvent.change(field, { target: { value: 'https://etherscan.io/tx/0xabc' } })
    fireEvent.blur(field)
    expect(alert()).toHaveTextContent('повне посилання')
  })

  it('a MANAGER can pick a file for a row that exists, unless it takes only a link', () => {
    env.role = 'MANAGER'
    open({ transactionId: 'tx-1' })
    expect(screen.getByTestId('receipt-pick')).toBeInTheDocument()
    show({ transactionId: 'tx-1', isExplorerOnly: true })
    expect(screen.queryByTestId('receipt-pick')).not.toBeInTheDocument()
  })

  it('a MANAGER gives only a link for a new row, for any currency', () => {
    env.role = 'MANAGER'
    open()
    expect(byId('input-url-field')).toHaveAccessibleName('Посилання на чек')
    expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument()
  })
})

describe('a file when the currency becomes USDT', () => {
  const refuse = async () => {
    open()
    pick()
    await answers[0]!.ok()
    show({ isExplorerOnly: true, error: 'other' })
  }

  it('stays, says why it does not fit, and is fine again with the old currency', async () => {
    await refuse()
    expect(byId('file')).toHaveTextContent('IMG_0001.jpg')
    expect(byId('file')).toHaveTextContent('2,0 КБ')
    expect(alert()).toHaveTextContent('USDT')
    expect(byId('to-link')).toHaveAttribute('data-invalid', 'true')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(screen.queryByTestId('receipt-replace')).not.toBeInTheDocument()
    show({})
    expect(byId('file')).toHaveTextContent('Чек додано')
  })

  it('gives way to a link', async () => {
    await refuse()
    press('to-link')
    expect(current).toEqual({ ...emptyReceiptState(), mode: 'url' })
    expect(byId('input-url-field')).toHaveFocus()
  })

  it('or is taken away', async () => {
    await refuse()
    press('remove')
    expect(current).toEqual(emptyReceiptState())
  })

  it('one still on its way shows no progress', () => {
    open()
    pick()
    show({ isExplorerOnly: true })
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(byId('file')).not.toHaveTextContent('%')
    expect(byId('file')).toHaveTextContent('2,0 КБ')
  })
})

it('a receipt without a file has nothing to stop', () => {
  open()
  dropReceiptUpload(emptyReceiptState())
  expect(jobs).toEqual([])
})
