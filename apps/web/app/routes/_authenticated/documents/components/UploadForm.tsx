import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  DOCUMENT_MAX_BYTES,
  DOCUMENT_MIME_WHITELIST,
  type DocumentCategory,
  type ProjectDto,
} from '@crm/shared'
import { CATEGORY_LABEL_MESSAGES } from '@/components/documents/document-labels'
import { Button } from '@/components/ui/button'
import { SegmentedToggle } from '@/components/ui/segmented-toggle'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useUploadDocument } from '@/hooks/use-documents'
import { useReloadGuard } from '@/hooks/use-reload-guard'
import { api } from '@/lib/axios'
import { formatBytes } from '@/lib/format-bytes'
import { useLocale } from '@/lib/i18n'
import { enqueueUpload } from '@/lib/upload-queue'
import type { UploadTarget } from '../hooks/useUploadTarget'
import { DocumentsPanel } from './DocumentsPanel'
import { FileTypeIcon } from './FileTypeIcon'

const SELECT = 'h-12 border-input-border text-base lg:pointer-fine:h-10 lg:pointer-fine:text-sm'
const OPTION = 'pointer-coarse:min-h-11 pointer-coarse:text-base'
const BUTTON = 'h-11 w-full lg:pointer-fine:h-9'

function Field({ label, id, children }: { label: string; id?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] leading-[18px] text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  )
}

/**
 * The system file picker and the short form after it (spec §5). «Додати» hands the file to the
 * upload queue and closes at once; progress, failure and another try live in the shell's pill.
 * The page gives every new upload a new `key`, so the fields never carry over.
 */
export function UploadForm({
  inputRef,
  file,
  open,
  target,
  onFile,
  onChanged,
  onLeave,
  onClose,
}: {
  /** The page's button presses this input. */
  inputRef: RefObject<HTMLInputElement | null>
  /** `null` after a replacement that cannot be sent: the form stays, with the reason. */
  file: File | null
  open: boolean
  /** Fixed by the page when the file was picked; `null` before that. */
  target: UploadTarget | null
  onFile: (file: File | null) => void
  /** Whether the form holds a file or a choice that closing it would lose. */
  onChanged: (changed: boolean) => void
  /** A way out that the person took: the page may ask first. */
  onLeave: () => void
  onClose: () => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const mobile = useDeviceClass() === 'mobile'
  const projectField = useId()
  const ownerField = useId()
  const upload = useUploadDocument()
  // `undefined` = not touched: the target's own value.
  const [picked, setPicked] = useState<DocumentCategory>()
  const [pickedOwner, setPickedOwner] = useState<string>()
  const [projectId, setProjectId] = useState<string>()
  const [problem, setProblem] = useState<string>()
  const category = picked ?? target?.category
  const ownerId = pickedOwner ?? target?.ownerId
  const isContract = category === 'CONTRACT'
  // Stryker disable next-line StringLiteral: the reason is a label for a person who debugs a held reload
  useReloadGuard(open, 'dirty-form')
  const changed =
    file !== null ||
    category !== target?.category ||
    ownerId !== target?.ownerId ||
    (isContract && projectId !== undefined)
  useEffect(() => onChanged(changed), [onChanged, changed])

  const { data: projects } = useQuery<ProjectDto[]>({
    queryKey: ['projects', { archived: 'active' }],
    queryFn: async () => (await api.get<ProjectDto[]>('/projects')).data,
    enabled: open && isContract,
    staleTime: 5 * 60 * 1000,
  })

  const refuse = (reason: string) => {
    if (!open) {
      toast.error(reason)
      return
    }
    // The file it had to replace must not stay ready to send.
    setProblem(reason)
    onFile(null)
  }
  const take = (candidate: File | undefined) => {
    if (!candidate) return
    if (candidate.size > DOCUMENT_MAX_BYTES) {
      const size = formatBytes(candidate.size, locale)
      const maxSize = formatBytes(DOCUMENT_MAX_BYTES, locale)
      refuse(t`Файл завеликий (${size}). Оберіть файл до ${maxSize}`)
      return
    }
    if (!(DOCUMENT_MIME_WHITELIST as readonly string[]).includes(candidate.type)) {
      refuse(t`Цей формат не підтримується. Оберіть PDF, JPG, PNG, WebP або HEIC`)
      return
    }
    setProblem(undefined)
    onFile(candidate)
  }

  /** One form sends one file: a second press may come before the render that closes the form. */
  const sent = useRef(false)
  const submit = (file: File, category: DocumentCategory, ownerId: string) => {
    if (sent.current) return
    sent.current = true
    enqueueUpload(file.name, (onProgress) =>
      upload.mutateAsync({
        file,
        category,
        ownerId,
        projectId: isContract ? (projectId ?? null) : null,
        onProgress,
      }),
    )
    onClose()
  }

  const add = (
    <Button
      type="button"
      data-testid="upload-submit"
      className={BUTTON}
      disabled={!file || (isContract && !projectId)}
      // Drawn only with a target, and disabled without a file.
      onClick={() => submit(file!, category!, ownerId!)}
    >
      <Trans>Додати</Trans>
    </Button>
  )
  const cancel = (
    <Button type="button" variant="secondary" className={BUTTON} onClick={onLeave}>
      <Trans>Скасувати</Trans>
    </Button>
  )

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={DOCUMENT_MIME_WHITELIST.join(',')}
        className="hidden"
        data-testid="upload-file-input"
        onChange={(e) => {
          take(e.target.files![0])
          // The same file may be picked again after a cancel.
          e.target.value = ''
        }}
      />
      {target ? (
        <DocumentsPanel
          open={open}
          onClose={onLeave}
          title={<Trans>Новий файл</Trans>}
          footer={
            mobile ? (
              <div className="flex flex-col gap-2">
                {add}
                {cancel}
              </div>
            ) : (
              <div className="grid w-full grid-cols-2 gap-2">
                {cancel}
                {add}
              </div>
            )
          }
        >
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3 rounded-xl border border-border py-1.5 pl-3 pr-1">
              {file ? (
                <>
                  <FileTypeIcon
                    mimeType={file.type}
                    className="h-4 w-4 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 py-1">
                    <span className="block text-[15px] leading-5 [overflow-wrap:anywhere]">
                      {file.name}
                    </span>
                    <span className="block text-xs leading-4 text-muted-foreground">
                      {formatBytes(file.size, locale)}
                    </span>
                  </span>
                </>
              ) : (
                <span
                  role="alert"
                  className="min-w-0 flex-1 py-1 text-[13px] leading-[18px] text-destructive"
                >
                  {problem}
                </span>
              )}
              <Button
                type="button"
                variant="ghost"
                className="h-11 shrink-0 px-3 font-semibold text-primary hover:text-primary"
                onClick={() => inputRef.current!.click()}
              >
                {file ? <Trans>Замінити</Trans> : <Trans>Обрати файл</Trans>}
              </Button>
            </div>

            <Field label={t`Категорія`}>
              <SegmentedToggle<DocumentCategory>
                value={category!}
                onChange={setPicked}
                ariaLabel={t`Категорія`}
                testId="upload-category"
                itemClassName="min-h-11 lg:pointer-fine:min-h-8"
                options={target.categories.map((value) => ({
                  value,
                  label: i18n._(CATEGORY_LABEL_MESSAGES[value]),
                }))}
              />
            </Field>

            {isContract ? (
              <Field label={t`Проєкт`} id={projectField}>
                <Select value={projectId ?? ''} onValueChange={setProjectId}>
                  <SelectTrigger
                    id={projectField}
                    data-testid="upload-project"
                    aria-required
                    className={SELECT}
                  >
                    <SelectValue placeholder={t`Оберіть проєкт`} />
                  </SelectTrigger>
                  <SelectContent>
                    {projects?.map((project) => (
                      <SelectItem key={project.id} value={project.id} className={OPTION}>
                        {project.domain
                          ? `${project.companyName} (${project.domain})`
                          : project.companyName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {projects?.length === 0 ? (
                  <p className="text-[13px] leading-[18px] text-muted-foreground">
                    <Trans>Немає доступних проєктів</Trans>
                  </p>
                ) : null}
              </Field>
            ) : null}

            {target.owners ? (
              <Field label={t`Власник`} id={ownerField}>
                <Select value={ownerId!} onValueChange={setPickedOwner}>
                  {/* As high as SELECT, and higher when the email of a namesake needs more lines. */}
                  <SelectTrigger
                    id={ownerField}
                    data-testid="upload-owner"
                    className="h-auto min-h-12 whitespace-normal border-input-border text-left text-base [&>span]:line-clamp-none [&>span]:[overflow-wrap:anywhere] [&>svg]:shrink-0 lg:pointer-fine:min-h-10 lg:pointer-fine:text-sm"
                  >
                    {/* The email cuts the name here, so it is shown only to tell namesakes apart. */}
                    <SelectValue>
                      {target.owners
                        .filter(({ id }) => id === ownerId)
                        .map(({ id, displayName, email }) =>
                          // Stryker disable next-line OptionalChaining: equivalent, the list is there; only the types ask
                          target.owners?.some(
                            (other) => other.id !== id && other.displayName === displayName,
                          )
                            ? `${displayName} (${email})`
                            : displayName,
                        )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {target.owners.map((person) => (
                      <SelectItem key={person.id} value={person.id} className={OPTION}>
                        {person.displayName} ({person.email})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {isContract ? null : (
                  <p className="text-[13px] leading-[18px] text-muted-foreground">
                    <Trans>Резюме і скан можна додати іншій людині.</Trans>
                  </p>
                )}
              </Field>
            ) : null}
          </div>
        </DocumentsPanel>
      ) : null}
    </>
  )
}
