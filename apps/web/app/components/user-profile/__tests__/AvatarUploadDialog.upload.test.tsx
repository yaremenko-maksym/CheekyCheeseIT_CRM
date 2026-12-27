/**
 * The avatar goes through the upload queue: the dialog closes with the crop, the page stays usable,
 * and the last thing the user chose is what stays (profiles.md «Uploads»).
 */
import { useEffect, useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { feedback } from '@/test/feedback'
import { installFakePreviewWorker, previewRequests } from '@/test/fake-preview-worker'
import { api } from '@/lib/axios'
import { i18n } from '@/lib/i18n'
import { clearSnackbars } from '@/lib/undo-toast'
import { dismissUpload, useUploads, type UploadJob } from '@/lib/upload-queue'
import { SAVED_VIEW_ERROR, SAVED_VIEW_TEXT } from '@/test/saved-view-error'

const { crop, sameUser } = vi.hoisted(() => ({ crop: { run: vi.fn() }, sameUser: vi.fn() }))
vi.mock('@/context/auth', () => ({ isStillSignedInAs: sameUser }))
vi.mock('@/lib/axios', () => ({ api: { post: vi.fn(), patch: vi.fn(), get: vi.fn() } }))
const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('../cropImage', () => ({ getCroppedDataUrl: crop.run }))
// happy-dom never loads the image, so the real cropper never reports an area.
vi.mock('react-easy-crop', () => ({
  default: (props: { image: string; onCropComplete: (a: unknown, p: unknown) => void }) => {
    const { image, onCropComplete } = props
    useEffect(() => {
      onCropComplete({}, { x: 0, y: 0, width: 10, height: 10 })
      // eslint-disable-next-line react-hooks/exhaustive-deps -- once per picture, as the real one
    }, [image])
    return <img data-testid="cropper" src={image} alt="" />
  },
}))

import { AvatarUploadDialog } from '../AvatarUploadDialog'

const photo = new File([new Uint8Array(64)], 'IMG_0003.jpg', { type: 'image/jpeg' })
const post = vi.mocked(api.post)
const patch = vi.mocked(api.patch)

let jobs: UploadJob[] = []
let qc: QueryClient
let refetched: unknown[]

function Harness({ avatarDocumentId }: { avatarDocumentId: string | null }) {
  const [open, setOpen] = useState(true)
  jobs = useUploads()
  return (
    <>
      <button type="button" data-testid="reopen" onClick={() => setOpen(true)} />
      {open && (
        <AvatarUploadDialog
          onClose={() => setOpen(false)}
          user={{ id: 'user-1', displayName: 'Віктор Кравець', avatarUrl: null, avatarDocumentId }}
        />
      )}
    </>
  )
}

function show(avatarDocumentId: string | null = null) {
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <Harness avatarDocumentId={avatarDocumentId} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

/** A request that ends when the test says so. */
function held() {
  let resolve!: (value: unknown) => void
  const promise = new Promise((done) => (resolve = done))
  return { promise, resolve }
}

/** The messages of the snackbars that are on the screen. */
function snackbars() {
  feedback()
  return () => feedback().map((one) => i18n._(one.message))
}
const button = (name: string) => screen.getByRole('button', { name })
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r))))

async function pick() {
  fireEvent.change(screen.getByTestId('avatar-file-input'), { target: { files: [photo] } })
  await screen.findByTestId('cropper')
  await flush()
}
async function pickAndSave() {
  await pick()
  fireEvent.click(button('Зберегти'))
  await flush()
}
const reopen = () => fireEvent.click(screen.getByTestId('reopen'))
const dialog = () => screen.queryByRole('dialog')

beforeEach(async () => {
  await loadCatalog('uk')
  clearSnackbars()
  installFakePreviewWorker(photo)
  toastError.mockReset()
  crop.run.mockReset().mockResolvedValue('data:image/jpeg;base64,AQID')
  post.mockReset().mockResolvedValue({ data: { id: 'doc-1' } })
  patch.mockReset().mockResolvedValue({ data: {} })
  sameUser.mockReset().mockResolvedValue(true)
  qc = new QueryClient()
  refetched = []
  vi.spyOn(qc, 'invalidateQueries').mockImplementation((filters) => {
    refetched.push(filters?.queryKey)
    return Promise.resolve()
  })
})

afterEach(() => {
  act(() => jobs.forEach((job) => dismissUpload(job.id)))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('AvatarUploadDialog: the upload', () => {
  it('closes with the crop, shows the job with its progress, then sets the avatar', async () => {
    const said = snackbars()
    const upload = held()
    post.mockReturnValue(upload.promise as never)
    show()
    await pickAndSave()

    expect(dialog()).toBeNull()
    expect(jobs).toMatchObject([{ label: 'Аватар профілю', state: 'uploading', progress: 0 }])
    const [path, body, config] = post.mock.calls[0]!
    expect(path).toBe('/documents')
    const form = body as FormData
    expect([...form.keys()].sort()).toEqual(['category', 'file', 'ownerId'])
    expect(form.get('category')).toBe('AVATAR')
    expect(form.get('ownerId')).toBe('user-1')
    const file = form.get('file') as File
    expect(file.type).toBe('image/jpeg')
    expect(file.name).toMatch(/^avatar-\d+\.jpg$/)
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    act(() => config!.onUploadProgress!({ loaded: 40, total: 100 } as never))
    expect(jobs).toMatchObject([{ progress: 40 }])
    act(() => config!.onUploadProgress!({ loaded: 90 } as never))
    expect(jobs).toMatchObject([{ progress: 40 }])
    expect(patch).not.toHaveBeenCalled()

    upload.resolve({ data: { id: 'doc-7' } })
    await flush()
    expect(patch.mock.calls).toEqual([['/users/me', { avatarDocumentId: 'doc-7' }]])
    expect(jobs).toEqual([])
    expect(said()).toEqual(['Аватар оновлено'])
    expect(refetched).toEqual([['documents'], ['user-profile', 'me'], ['auth', 'me']])
  })

  it('a failed upload stays as a job, and «Повторити» sends the same picture again', async () => {
    post.mockRejectedValueOnce(new Error('net'))
    show()
    await pickAndSave()
    expect(jobs).toMatchObject([{ state: 'error' }])
    expect(patch).not.toHaveBeenCalled()

    await act(async () => jobs[0]!.retry())
    await flush()
    const sent = post.mock.calls.map(([, body]) => (body as FormData).get('file') as File)
    expect(sent.map((file) => file.name)).toEqual([sent[0]!.name, sent[0]!.name])
    expect(patch).toHaveBeenCalledTimes(1)
    expect(jobs).toEqual([])
  })

  it('a retry after the picture arrived does not upload it twice', async () => {
    patch.mockRejectedValueOnce(new Error('net'))
    show()
    await pickAndSave()
    expect(jobs).toMatchObject([{ state: 'error' }])
    // The answer was lost, so the avatar may have changed.
    expect(refetched).toContainEqual(['user-profile', 'me'])

    await act(async () => jobs[0]!.retry())
    await flush()
    expect(post).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledTimes(2)
    expect(jobs).toEqual([])
  })

  it('a newer picture wins over an older one that arrives later', async () => {
    const older = held()
    post.mockReturnValueOnce(older.promise as never)
    post.mockResolvedValueOnce({ data: { id: 'doc-new' } })
    const said = snackbars()
    show()
    await pickAndSave()
    reopen()
    await pickAndSave()
    older.resolve({ data: { id: 'doc-old' } })
    await flush()
    expect(patch.mock.calls).toEqual([['/users/me', { avatarDocumentId: 'doc-new' }]])
    expect(said()).toEqual(['Аватар оновлено'])
    expect(jobs).toEqual([])
  })

  it('a new picture takes the place of a failed one', async () => {
    post.mockRejectedValueOnce(new Error('net'))
    show()
    await pickAndSave()
    expect(jobs).toHaveLength(1)
    reopen()
    await pickAndSave()
    expect(jobs).toEqual([])
    expect(patch).toHaveBeenCalledTimes(1)
  })

  it('another account in the tab: neither the end nor a retry touches its avatar', async () => {
    const upload = held()
    post.mockReturnValueOnce(upload.promise as never)
    const said = snackbars()
    show()
    await pickAndSave()
    act(() => clearSnackbars())
    upload.resolve({ data: { id: 'doc-1' } })
    await flush()
    expect(patch).not.toHaveBeenCalled()

    post.mockRejectedValueOnce(new Error('net'))
    reopen()
    await pickAndSave()
    act(() => clearSnackbars())
    await act(async () => jobs[0]!.retry())
    await flush()
    expect(post).toHaveBeenCalledTimes(2)
    expect(patch).not.toHaveBeenCalled()
    expect(said()).toEqual([])
  })
})

describe('AvatarUploadDialog: someone else signed in from another tab', () => {
  it.each([
    ['is another person', () => sameUser.mockResolvedValue(false)],
    ['cannot be told', () => sameUser.mockRejectedValue(new Error('net'))],
  ])('the viewer %s: neither a picture nor a reset is written', async (_, viewer) => {
    viewer()
    show('doc-0')
    fireEvent.click(button('Повернути стандартний'))
    await flush()
    expect(sameUser).toHaveBeenLastCalledWith(qc, 'user-1')
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося повернути стандартний аватар')
    await pickAndSave()
    expect(sameUser).toHaveBeenCalledTimes(2)
    expect(jobs).toMatchObject([{ state: 'error' }])
    expect(patch).not.toHaveBeenCalled()
  })
})

describe('AvatarUploadDialog: the crop', () => {
  it('a failed crop is said in the dialog, and nothing is sent', async () => {
    crop.run.mockRejectedValueOnce(new Error('Canvas 2D context unavailable'))
    show()
    await pickAndSave()
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося обрізати зображення')
    expect(post).not.toHaveBeenCalled()
    expect(button('Зберегти')).toBeEnabled()
    expect(button('Зберегти')).toHaveAttribute('aria-busy', 'false')
    fireEvent.click(button('Зберегти'))
    expect(screen.queryByRole('alert')).toBeNull()
    await flush()
    expect(post).toHaveBeenCalledTimes(1)
    expect(dialog()).toBeNull()
  })

  it('closed while the crop is made: nothing is uploaded', async () => {
    const cropping = held()
    crop.run.mockReturnValueOnce(cropping.promise)
    show()
    await pickAndSave()
    expect(button('Зберегти')).toBeDisabled()
    expect(button('Зберегти')).toHaveAttribute('aria-busy', 'true')
    expect(button('Назад')).toBeDisabled()
    fireEvent.keyDown(dialog()!, { key: 'Escape' })
    expect(dialog()).toBeNull()
    cropping.resolve('data:image/jpeg;base64,AAAA')
    await flush()
    expect(post).not.toHaveBeenCalled()
    expect(jobs).toEqual([])
  })

  it('«Назад» returns to the choice and drops the picture', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    show()
    await pick()
    const source = screen.getByTestId('cropper').getAttribute('src')
    fireEvent.click(button('Назад'))
    expect(screen.queryByTestId('cropper')).toBeNull()
    expect(revoke).toHaveBeenCalledWith(source)
    expect(button('Вибрати зображення')).toHaveFocus()
    expect(dialog()).toHaveAccessibleName('Аватар профілю')
  })

  it('zooms with a named slider that has the focus', async () => {
    show()
    await pick()
    expect(dialog()).toHaveAccessibleName('Кадрування')
    const zoom = screen.getByRole('slider', { name: 'Масштаб' })
    expect(zoom).toHaveFocus()
    fireEvent.change(zoom, { target: { value: '2.5' } })
    expect(zoom).toHaveValue('2.5')
  })
})

describe('AvatarUploadDialog: the choice', () => {
  it('a link must be a https address; then it goes to the crop', async () => {
    show()
    fireEvent.click(button('Вказати посилання'))
    const link = screen.getByRole('textbox', { name: 'Посилання на зображення' })
    expect(link).toHaveFocus()
    expect(link).toHaveValue('')
    expect(link).toHaveAttribute('spellcheck', 'false')
    expect(link).not.toHaveAttribute('aria-describedby')
    expect(link).toHaveAttribute('aria-invalid', 'false')
    const go = (value: string) => {
      fireEvent.change(link, { target: { value } })
      fireEvent.click(button('Продовжити'))
    }
    for (const [typed, said] of [
      ['  ', 'Введіть посилання на зображення'],
      ['http://example.com/a.png', 'Посилання має починатися з https://'],
      ['not a link', 'Вставте повне посилання на зображення, що починається з https://'],
    ] as const) {
      go(typed)
      expect(screen.getByRole('alert')).toHaveTextContent(said)
      expect(link).toHaveAttribute('aria-invalid', 'true')
      expect(link).toHaveAccessibleDescription(said)
    }
    fireEvent.change(link, { target: { value: 'h' } })
    expect(screen.queryByRole('alert')).toBeNull()
    go(' https://example.com/a.png ')
    expect(await screen.findByTestId('cropper')).toHaveAttribute('src', 'https://example.com/a.png')
    expect(screen.queryByRole('textbox')).toBeNull()
    // Only a blob URL is ours to revoke.
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    fireEvent.click(button('Назад'))
    expect(revoke).not.toHaveBeenCalled()
  })

  it('«Назад» leaves the link without its error', () => {
    show()
    fireEvent.click(button('Вказати посилання'))
    fireEvent.click(button('Продовжити'))
    expect(screen.getByRole('alert')).toBeVisible()
    fireEvent.click(button('Назад'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(button('Вибрати зображення')).toHaveFocus()
  })

  it('a file over 5 MB is refused with its size and the limit', () => {
    show()
    const big = new File([new Uint8Array(6 * 1024 * 1024)], 'big.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('avatar-file-input'), { target: { files: [big] } })
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^Розмір файлу: 6,0\sМБ\. Виберіть файл до 5,0\sМБ$/,
    )
    expect(previewRequests).toEqual([])
  })

  it('exactly 5 MB is taken', async () => {
    show()
    const file = new File([new Uint8Array(5 * 1024 * 1024)], 'max.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('avatar-file-input'), { target: { files: [file] } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(previewRequests).toHaveLength(1)
    await screen.findByTestId('cropper')
  })

  it('while the file is read, the choices wait and the hint says why; «Скасувати» works', () => {
    installFakePreviewWorker(photo, 'never')
    show('doc-0')
    const hint = screen.getByText(/^PNG/)
    expect(hint).toHaveTextContent(/^PNG, JPEG, GIF або WebP, до 5,0\sМБ$/)
    fireEvent.change(screen.getByTestId('avatar-file-input'), { target: { files: [photo] } })
    expect(hint).toHaveTextContent('Читаємо файл')
    expect(hint).toHaveAttribute('role', 'status')
    for (const name of ['Вибрати зображення', 'Вказати посилання', 'Повернути стандартний'])
      expect(button(name)).toBeDisabled()
    const zone = screen.getByTestId('avatar-drop-zone')
    fireEvent.dragOver(zone, { dataTransfer: { files: [photo] } })
    expect(screen.queryByText('Відпустіть зображення')).toBeNull()
    fireEvent.drop(zone, { dataTransfer: { files: [photo] } })
    expect(previewRequests).toHaveLength(1)
    fireEvent.click(button('Скасувати'))
    expect(dialog()).toBeNull()
  })

  it('«Вибрати зображення» opens the file picker', () => {
    show()
    const opened = vi.spyOn(screen.getByTestId<HTMLInputElement>('avatar-file-input'), 'click')
    fireEvent.click(button('Вибрати зображення'))
    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('a dropped picture is taken in the first step only', async () => {
    show()
    const zone = screen.getByTestId('avatar-drop-zone')
    const files = { dataTransfer: { files: [photo] } }
    fireEvent.dragOver(zone, files)
    expect(screen.getByText('Відпустіть зображення')).toBeVisible()
    fireEvent.dragLeave(zone)
    expect(screen.queryByText('Відпустіть зображення')).toBeNull()
    fireEvent.dragOver(zone, files)
    fireEvent.drop(zone, files)
    expect(screen.queryByText('Відпустіть зображення')).toBeNull()
    await screen.findByTestId('cropper')
    // Dropped again, the browser must not open the file instead of the page.
    expect(fireEvent.dragOver(zone, files)).toBe(false)
    expect(screen.queryByText('Відпустіть зображення')).toBeNull()
    expect(fireEvent.drop(zone, files)).toBe(false)
    expect(screen.getByTestId('cropper')).toBeVisible()
  })

  it('the first step has neither the link field nor the buttons of the other steps', () => {
    show()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull()
  })

  it('a file picker closed without a choice changes nothing', async () => {
    show()
    fireEvent.change(screen.getByTestId('avatar-file-input'), { target: { files: [] } })
    await flush()
    expect(button('Вибрати зображення')).toBeEnabled()
    expect(previewRequests).toEqual([])
  })

  it('a drop without a file changes nothing', () => {
    show()
    const zone = screen.getByTestId('avatar-drop-zone')
    fireEvent.dragOver(zone, { dataTransfer: { files: [] } })
    fireEvent.drop(zone, { dataTransfer: { files: [] } })
    expect(button('Вибрати зображення')).toBeEnabled()
  })

  it('«Скасувати» closes', () => {
    show()
    fireEvent.click(button('Скасувати'))
    expect(dialog()).toBeNull()
  })
})

describe('AvatarUploadDialog: the default avatar', () => {
  it('is offered only over an own picture', () => {
    show(null)
    expect(screen.queryByRole('button', { name: 'Повернути стандартний' })).toBeNull()
  })

  it('clears the picture, says so and closes; the dialog holds until the answer', async () => {
    const said = snackbars()
    const answer = held()
    patch.mockReturnValueOnce(answer.promise as never)
    show('doc-0')
    fireEvent.click(button('Повернути стандартний'))
    await flush()
    expect(patch.mock.calls).toEqual([['/users/me', { avatarDocumentId: null }]])
    for (const name of [
      'Вибрати зображення',
      'Вказати посилання',
      'Повернути стандартний',
      'Скасувати',
    ])
      expect(button(name)).toBeDisabled()
    fireEvent.keyDown(dialog()!, { key: 'Escape' })
    expect(dialog()).not.toBeNull()
    answer.resolve({ data: {} })
    await flush()
    expect(dialog()).toBeNull()
    expect(said()).toEqual(['Повернуто стандартний аватар'])
    expect(refetched).toEqual([
      ['user-profile', 'me'],
      ['auth', 'me'],
    ])
  })

  it('a refusal stays in the dialog, which can be used again', async () => {
    const said = snackbars()
    patch.mockRejectedValueOnce(new Error('net'))
    show('doc-0')
    fireEvent.click(button('Повернути стандартний'))
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося повернути стандартний аватар')
    expect(button('Повернути стандартний')).toBeEnabled()
    expect(said()).toEqual([])
  })

  it('a picture, a reset and a picture again: only the last picture is set', async () => {
    const older = held()
    post.mockReturnValueOnce(older.promise as never)
    const newer = held()
    post.mockReturnValueOnce(newer.promise as never)
    show('doc-0')
    await pickAndSave()
    reopen()
    fireEvent.click(button('Повернути стандартний'))
    await flush()
    reopen()
    await pickAndSave()
    older.resolve({ data: { id: 'doc-old' } })
    await flush()
    expect(patch.mock.calls).toEqual([['/users/me', { avatarDocumentId: null }]])
    newer.resolve({ data: { id: 'doc-new' } })
    await flush()
    expect(patch).toHaveBeenLastCalledWith('/users/me', { avatarDocumentId: 'doc-new' })
  })

  it('a reset saved while an upload asks who is signed in: the upload is not set (P-M-7)', async () => {
    const said = snackbars()
    let answer!: (same: boolean) => void
    sameUser.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    show('doc-0')
    await pickAndSave()
    reopen()
    fireEvent.click(button('Повернути стандартний'))
    await flush()
    await act(async () => answer(true))
    await flush()
    expect(patch.mock.calls).toEqual([['/users/me', { avatarDocumentId: null }]])
    expect(said()).toEqual(['Повернуто стандартний аватар'])
  })

  it('a reset that ends behind a newer picture is not reported', async () => {
    const said = snackbars()
    const reset = held()
    patch.mockReturnValueOnce(reset.promise as never)
    const upload = held()
    post.mockReturnValueOnce(upload.promise as never)
    const page = show('doc-0')
    fireEvent.click(button('Повернути стандартний'))
    await flush()
    page.unmount()
    show()
    await pickAndSave()
    reset.resolve({ data: {} })
    await flush()
    expect(said()).toEqual([])
  })

  it('wins over an upload that is still running, and over a failed one', async () => {
    const upload = held()
    post.mockReturnValueOnce(upload.promise as never)
    show('doc-0')
    await pickAndSave()
    reopen()
    fireEvent.click(button('Повернути стандартний'))
    await flush()
    upload.resolve({ data: { id: 'doc-late' } })
    await flush()
    expect(patch.mock.calls).toEqual([['/users/me', { avatarDocumentId: null }]])

    post.mockRejectedValueOnce(new Error('net'))
    reopen()
    await pickAndSave()
    expect(jobs).toHaveLength(1)
    reopen()
    fireEvent.click(button('Повернути стандартний'))
    await flush()
    expect(jobs).toEqual([])
  })
})

// #1880: the change is saved, so nothing is left to retry and nothing says that it failed.
describe('AvatarUploadDialog: saved, but the answer is unavailable', () => {
  it('a new picture: the catalog text, a refetch, no failed upload', async () => {
    const said = snackbars()
    patch.mockRejectedValue(SAVED_VIEW_ERROR)
    show()
    await pickAndSave()
    await flush()
    expect(toastError).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT)
    expect(jobs).toEqual([])
    expect(said()).toEqual([])
    expect(refetched).toEqual([['documents'], ['user-profile', 'me'], ['auth', 'me']])
  })

  it('back to the default one: the same, and the dialog closes', async () => {
    patch.mockRejectedValue(SAVED_VIEW_ERROR)
    show('doc-0')
    fireEvent.click(button('Повернути стандартний'))
    await flush()
    expect(patch).toHaveBeenCalledExactlyOnceWith('/users/me', { avatarDocumentId: null })
    expect(toastError).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT)
    expect(dialog()).toBeNull()
    expect(refetched).toEqual([
      ['user-profile', 'me'],
      ['auth', 'me'],
    ])
  })

  it('the account changed meanwhile: the text is not for the new one', async () => {
    let fail!: (error: unknown) => void
    patch.mockReturnValue(new Promise((_, reject) => (fail = reject)) as never)
    show('doc-0')
    fireEvent.click(button('Повернути стандартний'))
    await flush()
    act(() => clearSnackbars())
    fail(SAVED_VIEW_ERROR)
    await flush()
    expect(toastError).not.toHaveBeenCalled()
  })
})
