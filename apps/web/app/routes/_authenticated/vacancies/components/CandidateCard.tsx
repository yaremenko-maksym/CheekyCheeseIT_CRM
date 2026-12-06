/**
 * CandidateCard — task-crm-vacancies-ui §5. Vacancy application card: avatar
 * initials + name + «New»-badge + date, email + contact chips
 * (telegram/github/linkedin — only when present), collapsible cover letter,
 * footer (download resume · delete · status SegmentedToggle).
 *
 * `isNew`/ring-highlight/badge are ALL derived from ONE field —
 * `status === 'NEW'` (spec §5 — the macet's separate `isNew` prop is a
 * generation artifact, the real schema has no such field).
 */
import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useLocale } from '@/lib/i18n'
import { formatRelativeTime } from '@crm/shared'
// lucide-react@1.x dropped brand/logo icons (Github/Linkedin) — ExternalLink
// is the generic stand-in; the visible "GitHub"/"LinkedIn" text label already
// distinguishes the two chips.
import { Download, Eye, ExternalLink, Send, Trash2 } from 'lucide-react'
import type { VacancyApplication, VacancyApplicationStatus } from '@crm/shared'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { SegmentedToggle, type SegmentedToggleOption } from '@/components/ui/segmented-toggle'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'
import { getInitials } from '@/components/users/constants'
import { safeTelegramHref } from '@/lib/tg-url'
import {
  useApplicationResumeUrl,
  useDeleteVacancyApplication,
  useUpdateVacancyApplication,
} from '@/hooks/use-vacancies'
import { APPLICATION_STATUS_LABEL_MESSAGES, safeExternalHref } from '../constants'
import { ResumePreviewDialog } from './ResumePreviewDialog'

interface CandidateCardProps {
  vacancyId: string
  application: VacancyApplication
  /** false hides the delete button: the API deletes an application for ADMIN / HR only. */
  canDelete?: boolean
}

export function CandidateCard({ vacancyId, application, canDelete = true }: CandidateCardProps) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const [coverLetterOpen, setCoverLetterOpen] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const resumeUrlQuery = useApplicationResumeUrl(vacancyId, application.id, { enabled: false })
  const updateStatus = useUpdateVacancyApplication(vacancyId)
  const deleteApplication = useDeleteVacancyApplication(vacancyId)

  const STATUS_OPTIONS: ReadonlyArray<SegmentedToggleOption<VacancyApplicationStatus>> = [
    { value: 'NEW', label: i18n._(APPLICATION_STATUS_LABEL_MESSAGES.NEW) },
    { value: 'VIEWED', label: i18n._(APPLICATION_STATUS_LABEL_MESSAGES.VIEWED) },
    {
      value: 'REJECTED',
      label: i18n._(APPLICATION_STATUS_LABEL_MESSAGES.REJECTED),
      activeVariant: 'destructive',
    },
  ]

  // task-i18n-stage3c-pr2 (COPY-H-1, fix-round B) — at 320px the footer's
  // status toggle sits next to the download button in the same row; the
  // full «Переглянутий»/«Відхилений» adjective forms don't fit there and
  // visually collide, same defect `$vacancyId.tsx`'s own applications
  // filter already hit and fixed (PR #396 fidelity review) — mirror that
  // fix's SHORT NOUN forms («Перегляд»/«Відмова», not truncated
  // abbreviations) instead of inventing a new pair. Same msgid as
  // `$vacancyId.tsx` (and, for «Перегляд», this file's own preview button
  // above) — reused catalog entries, not new ones.
  const STATUS_OPTIONS_MOBILE: ReadonlyArray<SegmentedToggleOption<VacancyApplicationStatus>> = [
    { value: 'NEW', label: i18n._(APPLICATION_STATUS_LABEL_MESSAGES.NEW) },
    { value: 'VIEWED', label: t`Перегляд` },
    {
      value: 'REJECTED',
      label: t`Відмова`,
      activeVariant: 'destructive',
    },
  ]

  const isNew = application.status === 'NEW'
  const relativeDate = (() => {
    try {
      return formatRelativeTime(application.createdAt, locale)
    } catch {
      return application.createdAt
    }
  })()

  /**
   * task-candidate-card-resume AC1 — mobile-safe download.
   *
   * The OLD implementation called `window.open(url, '_blank', ...)` AFTER
   * `await`ing the presigned-URL refetch — outside the click handler's
   * synchronous call stack, and thus outside the browser's "user activation"
   * window that `window.open()` (a NEW browsing context) needs. Desktop
   * Chrome tolerates this; mobile browsers (Safari's WebKit especially) do
   * not — the popup is silently blocked, which is exactly the reported "on
   * PC it works, on the phone nothing happens" symptom.
   *
   * Fix: `window.location.href = url` — a SAME-document navigation, never a
   * new browsing context, so it is not subject to popup-blocking at all
   * (verified: only `window.open()`/`target="_blank"`-style new-context
   * calls are gated by user-activation; in-place navigation is not). This
   * works regardless of the async gap above. It also does not leave the
   * page: the presigned URL is confirmed to carry `Content-Disposition:
   * attachment` (`ApplicationsService.getResumeUrl` ->
   * `S3Service.getPresignedDownloadUrl(..., 'attachment')`), so the browser
   * downloads the file in place instead of navigating away.
   *
   * code-review round 2: unlike a `target="_blank"` open, a same-document
   * `location.href` assignment leaves the CURRENT tab pointed at whatever
   * URL it's given if that URL turns out not to be a real download —
   * `safeExternalHref` (the same http(s)-only guard already used for
   * candidate-supplied github/linkedin links) is a cheap defence-in-depth
   * check before committing to the navigation.
   */
  async function handleDownload() {
    const result = await resumeUrlQuery.refetch()
    const url = result.data?.url
    if (!url) return
    const safeUrl = safeExternalHref(url)
    if (!safeUrl) return
    window.location.href = safeUrl
  }

  const telegramHref = application.telegram ? safeTelegramHref(application.telegram) : undefined

  // fix-round B round 2 (CI-MUT) — `layoutId` only scopes motion's
  // shared-layout animation between the two SegmentedToggle instances below;
  // it is never read by anything a test can assert on (no visual-diff
  // harness here), so both string mutants on it are genuinely unobservable.
  // Hoisted into plain `const`s (same reason as `VacancyFormFields.tsx`'s
  // `descriptionLabelClassName`) because a JSX `{/* */}` comment inside the
  // opening tag below does NOT work as a Stryker suppression — only a real
  // `//`-commented JS statement does.
  // Stryker disable next-line StringLiteral: layoutId only scopes a motion animation, never asserted by a test — see comment above
  const statusToggleLayoutIdMobile = `candidate-status-pill-${application.id}-mobile`
  // Stryker disable next-line StringLiteral: layoutId only scopes a motion animation, never asserted by a test — see comment above
  const statusToggleLayoutIdDesktop = `candidate-status-pill-${application.id}`

  return (
    <div
      className={cn(
        'flex flex-col rounded-xl border border-border bg-card p-4 shadow-sm',
        isNew && 'ring-1 ring-primary/45',
      )}
      data-testid={`candidate-card-${application.id}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <Avatar className="h-9 w-9 shrink-0">
            <AvatarFallback>{getInitials(application.fullName)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-semibold truncate">{application.fullName}</span>
              {isNew && (
                <Badge data-testid={`candidate-new-badge-${application.id}`}>
                  {i18n._(APPLICATION_STATUS_LABEL_MESSAGES.NEW)}
                </Badge>
              )}
            </div>
            <a
              href={`mailto:${application.email}`}
              className="text-xs text-muted-foreground hover:text-foreground hover:underline"
            >
              {application.email}
            </a>
          </div>
        </div>
        <span className="text-xs text-muted-foreground shrink-0" title={application.createdAt}>
          {relativeDate}
        </span>
      </div>

      {(application.telegram || application.githubUrl || application.linkedinUrl) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {application.telegram && (
            <TelegramChip handle={application.telegram} href={telegramHref} />
          )}
          {application.githubUrl && (
            <ExternalContactChip url={application.githubUrl} label="GitHub" />
          )}
          {application.linkedinUrl && (
            <ExternalContactChip url={application.linkedinUrl} label="LinkedIn" />
          )}
        </div>
      )}

      {application.coverLetter && (
        <details
          className="mt-3"
          open={coverLetterOpen}
          onToggle={(e) => setCoverLetterOpen(e.currentTarget.open)}
        >
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
            <Trans>Супровідний лист</Trans>
          </summary>
          <p className="mt-2 whitespace-pre-wrap text-sm text-foreground/90">
            {application.coverLetter}
          </p>
        </details>
      )}

      <Separator className="my-3" />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {application.resumeSizeBytes !== null ? (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setPreviewOpen(true)}
                data-testid={`candidate-preview-${application.id}`}
              >
                <Eye className="mr-1 h-3.5 w-3.5" />
                <Trans>Перегляд</Trans>
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleDownload()}
                disabled={resumeUrlQuery.isFetching}
                data-testid={`candidate-download-${application.id}`}
              >
                <Download className="mr-1 h-3.5 w-3.5" />
                {/* task-i18n-stage3c-pr2 (COPY-H-1, fix-round B) — same
                    breakpoint-swap convention as the status toggle below
                    and the create-button pair in `../index.tsx` (full text
                    ≥640px, short text below) — «резюме» is redundant next
                    to the Download icon + surrounding preview/download pair. */}
                <span className="hidden sm:inline">
                  <Trans>Завантажити резюме</Trans>
                </span>
                <span className="sm:hidden">
                  <Trans>Завантажити</Trans>
                </span>
              </Button>
            </>
          ) : (
            // task-file-storage-hardening §2: resumeSizeBytes is null once the
            // 180-day file-only retention purge has cleared the file — the
            // application row (this card) survives, but there is nothing left
            // to download.
            <span
              className="text-xs text-muted-foreground"
              data-testid={`candidate-resume-purged-${application.id}`}
            >
              <Trans>Резюме видалено (минув термін зберігання)</Trans>
            </span>
          )}

          {canDelete && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground hover:text-destructive"
                  aria-label={t`Видалити відгук`}
                  data-testid={`candidate-delete-${application.id}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    <Trans>Видалити відгук?</Trans>
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    <Trans>
                      Відгук кандидата {application.fullName} буде видалено. Завантажений файл
                      резюме також буде видалено з сервера. Цю дію не можна скасувати.
                    </Trans>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>
                    <Trans>Скасувати</Trans>
                  </AlertDialogCancel>
                  <AlertDialogAction
                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    onClick={() => deleteApplication.mutate(application.id)}
                    disabled={deleteApplication.isPending}
                    data-testid={`candidate-delete-confirm-${application.id}`}
                  >
                    <Trans>Видалити</Trans>
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>

        {/* task-i18n-stage3c-pr2 (COPY-H-1, fix-round B) — two variants,
           swapped by breakpoint, same convention as `../index.tsx`'s
           status filter and `$vacancyId.tsx`'s applications filter (both
           already fixed for the identical <640px overflow). Desktop keeps
           the ORIGINAL testId (`candidate-status-${id}`) so every existing
           unit/E2E selector for it is untouched — only the mobile variant
           is new. */}
        <SegmentedToggle<VacancyApplicationStatus>
          value={application.status}
          onChange={(status) => updateStatus.mutate({ appId: application.id, status })}
          options={STATUS_OPTIONS_MOBILE}
          ariaLabel={t`Статус відгуку кандидата ${application.fullName}`}
          variant="pill"
          size="sm"
          disabled={updateStatus.isPending}
          layoutId={statusToggleLayoutIdMobile}
          className="sm:hidden"
          testId={`candidate-status-${application.id}-mobile`}
        />
        <SegmentedToggle<VacancyApplicationStatus>
          value={application.status}
          onChange={(status) => updateStatus.mutate({ appId: application.id, status })}
          options={STATUS_OPTIONS}
          ariaLabel={t`Статус відгуку кандидата ${application.fullName}`}
          variant="pill"
          size="sm"
          disabled={updateStatus.isPending}
          layoutId={statusToggleLayoutIdDesktop}
          className="hidden sm:grid"
          testId={`candidate-status-${application.id}`}
        />
      </div>

      {application.resumeSizeBytes !== null && (
        <ResumePreviewDialog
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          vacancyId={vacancyId}
          application={application}
        />
      )}
    </div>
  )
}

/**
 * task-candidate-card-resume §3 — telegram handle as a clickable t.me/ link.
 * `href` is `undefined` whenever `safeTelegramHref` rejects the shape (free
 * text from an anonymous, unvalidated public form) — falls back to the
 * original plain, non-clickable chip in that case, unchanged from before.
 * `min-h-11` (44px) on mobile only — responsive-design.md's touch-target
 * floor — shrinks back to the compact desktop size at `sm:`.
 */
function TelegramChip({ handle, href }: { handle: string; href: string | undefined }) {
  const className =
    'inline-flex min-h-11 items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground sm:min-h-0'

  if (!href) {
    return (
      <span className={className}>
        <Send className="h-3 w-3" />
        {handle}
      </span>
    )
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(className, 'hover:text-foreground')}
      data-testid="candidate-telegram-link"
    >
      <Send className="h-3 w-3" />
      {handle}
    </a>
  )
}

/**
 * security-MED (PR #396 review): renders the URL as a real link only when
 * `safeExternalHref` accepts it (http/https) — otherwise falls back to a
 * plain, non-clickable chip with the same label so a `javascript:` (or any
 * other non-http(s)) value from `vacancyApplication.{githubUrl,linkedinUrl}`
 * never reaches a rendered `href`.
 */
function ExternalContactChip({ url, label }: { url: string; label: string }) {
  const href = safeExternalHref(url)
  const className =
    'inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground'

  if (!href) {
    return (
      <span className={className} title={url}>
        <ExternalLink className="h-3 w-3" />
        {label}
      </span>
    )
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(className, 'hover:text-foreground')}
    >
      <ExternalLink className="h-3 w-3" />
      {label}
    </a>
  )
}
