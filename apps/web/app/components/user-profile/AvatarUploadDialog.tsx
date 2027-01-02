import { useEffect, useRef, useState, type DragEvent } from 'react'
import Cropper, { type Area } from 'react-easy-crop'
import { ImageUp, ZoomIn, ZoomOut } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { UserProfileDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { UserAvatar } from '@/components/users/UserAvatar'
import { formatBytes } from '@/lib/format-bytes'
import { useLocale } from '@/lib/i18n'
import { createImagePreviewUrl, revokeBlobUrl } from '@/lib/image-preview'
import { useAvatarChange } from './avatar-change'
import { getCroppedDataUrl } from './cropImage'

const AVATAR_MAX_BYTES = 5 * 1024 * 1024 // raw input: the cropper re-encodes
/** Cropper source bound: 4× the 512 px output still leaves room to zoom in. */
const CROP_SOURCE_MAX_EDGE = 2048
const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
])
/**
 * Types the decoder gets a chance at even though they are not on the list: iOS Files / iCloud picks
 * often carry no type, and an iPhone photo may arrive as HEIC/HEIF. The worker either decodes it or
 * replies `'error'`, which shows «Не вдалося прочитати файл».
 */
const DECODE_CANDIDATE_TYPES = new Set(['', 'image/heic', 'image/heif'])

const OUTPUT_SIZE = 512
const MIN_ZOOM = 1
const MAX_ZOOM = 5

function dataUrlToFile(dataUrl: string, filename: string): File {
  const [head, data] = dataUrl.split(';base64,') as [string, string]
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
  return new File([bytes], filename, { type: head.replace('data:', '') })
}

/**
 * Picks a picture (a file or a https link), crops it to a circle and hands it to the upload queue.
 * Mounted while it is open; the upload goes on without it.
 */
export function AvatarUploadDialog({
  user,
  onClose,
}: {
  user: Pick<UserProfileDto, 'id' | 'displayName' | 'avatarUrl' | 'avatarDocumentId'>
  onClose: () => void
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const avatar = useAvatarChange(user.id)
  /** The picture in the cropper: a blob URL of a file, or the link. */
  const [source, setSource] = useState<string | null>(null)
  /** `null`: the link was not asked for. */
  const [link, setLink] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [crop, setCrop] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(MIN_ZOOM)
  const [area, setArea] = useState<Area | null>(null)
  const [busy, setBusy] = useState<'reading' | 'cropping' | 'resetting' | null>(null)

  const fileRef = useRef<HTMLInputElement>(null)
  // What waits for the file or the crop is dropped once a newer one began or the dialog closed.
  const attempt = useRef(0)
  useEffect(() => () => revokeBlobUrl(source), [source])
  useEffect(
    () => () => {
      attempt.current++
    },
    // Stryker disable next-line ArrayDeclaration: any constant deps list still runs the cleanup only on unmount
    [],
  )

  const choosing = source === null && link === null
  const limit = formatBytes(AVATAR_MAX_BYTES, locale)

  function startCrop(image: string) {
    setCrop({ x: 0, y: 0 })
    setZoom(MIN_ZOOM)
    setArea(null)
    setError(null)
    setSource(image)
  }

  async function takeFile(file: File) {
    if (!ALLOWED_MIME_TYPES.has(file.type) && !DECODE_CANDIDATE_TYPES.has(file.type)) {
      setError(t`Дозволено лише PNG, JPEG, GIF, WebP`)
      return
    }
    if (file.size > AVATAR_MAX_BYTES) {
      const size = formatBytes(file.size, locale)
      setError(t`Розмір файлу: ${size}. Виберіть файл до ${limit}`)
      return
    }
    setError(null)
    setBusy('reading')
    const mine = ++attempt.current
    // A bounded-size copy, not the whole file as a data: URL: a full-resolution
    // phone photo in the cropper froze iPhone Safari (task-ios-file-input-freeze).
    const preview = await createImagePreviewUrl(file, CROP_SOURCE_MAX_EDGE, {
      fallback: 'original',
    })
    if (mine !== attempt.current) {
      revokeBlobUrl(preview)
      return
    }
    setBusy(null)
    // Decode failed or timed out: no preview rather than the full-size file.
    if (preview) startCrop(preview)
    else setError(t`Не вдалося прочитати файл`)
  }

  /** The field is of type `url`: the browser gives its value without the spaces around it. */
  function takeLink(address: string) {
    const protocol = URL.canParse(address) && new URL(address).protocol
    if (!address) setError(t`Введіть посилання на зображення`)
    else if (!protocol)
      setError(t`Вставте повне посилання на зображення, що починається з https://`)
    else if (protocol !== 'https:') setError(t`Посилання має починатися з https://`)
    else startCrop(address)
  }

  async function save(image: string, pixels: Area) {
    // Stryker disable next-line UpdateOperator: equivalent, closing counts on from here, and only the difference is read
    const mine = ++attempt.current
    // Stryker disable next-line StringLiteral: equivalent, only `null` or not is read of it
    setBusy('cropping')
    setError(null)
    try {
      const cropped = await getCroppedDataUrl(image, pixels, OUTPUT_SIZE, 0.9)
      if (mine !== attempt.current) return
      avatar.upload(dataUrlToFile(cropped, `avatar-${Date.now()}.jpg`))
      onClose()
    } catch {
      setBusy(null)
      setError(t`Не вдалося обрізати зображення`)
    }
  }

  async function reset() {
    setBusy('resetting')
    setError(null)
    try {
      await avatar.reset()
      onClose()
    } catch {
      setBusy(null)
      setError(t`Не вдалося повернути стандартний аватар`)
    }
  }

  function back() {
    setSource(null)
    setLink(null)
    setError(null)
  }

  const overDropZone = (over: boolean) => (event: DragEvent) => {
    event.preventDefault()
    setDragOver(over && choosing && busy === null)
  }
  function drop(event: DragEvent) {
    const [file] = event.dataTransfer.files
    if (dragOver && file) void takeFile(file)
    overDropZone(false)(event)
  }

  const footer = choosing ? undefined : (
    // Two equal halves, the primary on the right; on the phone under each other, it on top.
    <div className="flex w-full flex-col-reverse gap-2 sm:flex-row">
      <Button
        type="button"
        variant="outline"
        className="h-11 sm:flex-1"
        onClick={back}
        disabled={busy !== null}
      >
        <Trans>Назад</Trans>
      </Button>
      {source !== null ? (
        <Button
          type="button"
          className="h-11 sm:flex-1"
          onClick={() => area && void save(source, area)}
          disabled={busy !== null || !area}
          aria-busy={busy !== null}
        >
          <Trans>Зберегти</Trans>
        </Button>
      ) : (
        <Button type="submit" form="avatar-link" className="h-11 sm:flex-1">
          <Trans>Продовжити</Trans>
        </Button>
      )}
    </div>
  )

  return (
    <ResponsiveSheet
      open
      onOpenChange={onClose}
      side="center"
      // The answer to a reset is said here, so the dialog waits for it.
      dismissible={busy !== 'resetting'}
      title={source !== null ? t`Кадрування` : t`Аватар профілю`}
      footer={footer}
    >
      <div
        data-testid="avatar-drop-zone"
        className="relative space-y-4"
        onDragOver={overDropZone(true)}
        onDragLeave={overDropZone(false)}
        onDrop={drop}
      >
        {dragOver && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-card text-sm font-medium text-primary">
            <Trans>Відпустіть зображення</Trans>
          </div>
        )}

        {choosing && (
          <>
            <div className="flex items-center gap-4">
              <UserAvatar
                avatarDocumentId={user.avatarDocumentId}
                avatarUrl={user.avatarUrl}
                displayName={user.displayName}
                className="size-[72px] shrink-0 rounded-full text-2xl"
              />
              <p role="status" className="min-w-0 text-[13px] leading-5 text-muted-foreground">
                {busy === 'reading' ? (
                  <Trans>Читаємо файл</Trans>
                ) : (
                  <Trans>PNG, JPEG, GIF або WebP, до {limit}</Trans>
                )}
              </p>
            </div>
            <input
              ref={fileRef}
              type="file"
              data-testid="avatar-file-input"
              accept="image/png,image/jpeg,image/gif,image/webp"
              className="hidden"
              onChange={(event) => {
                // Stryker disable next-line OptionalChaining: equivalent, a file input always has a list
                const file = event.target.files?.[0]
                if (file) void takeFile(file)
                // The same file picked again must be a change again.
                // Stryker disable next-line StringLiteral: a browser takes no other value here, and happy-dom keeps none
                event.target.value = ''
              }}
            />
            <div className="flex flex-col gap-2">
              <Button
                type="button"
                autoFocus
                className="h-11 gap-2"
                // Stryker disable next-line OptionalChaining: equivalent, the input stands beside the button
                onClick={() => fileRef.current?.click()}
                disabled={busy !== null}
              >
                <ImageUp className="size-4" aria-hidden />
                <Trans>Вибрати зображення</Trans>
              </Button>
              <Button
                type="button"
                variant="secondary"
                className="h-11"
                onClick={() => setLink('')}
                disabled={busy !== null}
              >
                <Trans>Вказати посилання</Trans>
              </Button>
              {user.avatarDocumentId && (
                <Button
                  type="button"
                  variant="secondary"
                  className="h-11"
                  onClick={() => void reset()}
                  disabled={busy !== null}
                >
                  <Trans>Повернути стандартний</Trans>
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                className="h-11"
                onClick={onClose}
                disabled={busy === 'resetting'}
              >
                <Trans>Скасувати</Trans>
              </Button>
            </div>
          </>
        )}

        {source === null && link !== null && (
          <form
            id="avatar-link"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              takeLink(link)
            }}
          >
            <Input
              type="url"
              autoFocus
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="h-11"
              placeholder="https://example.com/avatar.png"
              aria-label={t`Посилання на зображення`}
              aria-invalid={error !== null}
              aria-describedby={error ? 'avatar-error' : undefined}
              value={link}
              onChange={(event) => {
                setLink(event.target.value)
                setError(null)
              }}
            />
          </form>
        )}

        {source !== null && (
          <>
            {/* The cropper reads a drag itself: it must not pull the phone sheet down. */}
            <div
              data-base-ui-swipe-ignore
              className="relative h-72 w-full overflow-hidden rounded-xl border border-border bg-muted/30"
            >
              <Cropper
                image={source}
                crop={crop}
                zoom={zoom}
                aspect={1}
                cropShape="round"
                showGrid={false}
                minZoom={MIN_ZOOM}
                maxZoom={MAX_ZOOM}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={(_, pixels) => setArea(pixels)}
                restrictPosition
              />
            </div>
            <div className="flex items-center gap-2" data-base-ui-swipe-ignore>
              <ZoomOut className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <input
                type="range"
                autoFocus
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={0.01}
                value={zoom}
                onChange={(event) => setZoom(Number(event.target.value))}
                aria-label={t`Масштаб`}
                className="h-11 w-full cursor-pointer accent-primary"
              />
              <ZoomIn className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </div>
          </>
        )}

        {error && (
          <p id="avatar-error" role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </ResponsiveSheet>
  )
}
