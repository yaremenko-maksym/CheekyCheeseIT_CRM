import { useState, type MouseEvent } from 'react'
import { Download, Eye, Trash2 } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { VacancyApplication, VacancyApplicationStatus } from '@crm/shared'
import { formatDate } from '@crm/shared'
import { PendingButton } from '@/components/recruiting/PendingButton'
import { Clamped, FactRows, Section } from '@/components/recruiting/ReadView'
import { focusPanel } from '@/components/recruiting/focus-panel'
import { DOCK_QUERY, SidePanel } from '@/components/recruiting/SidePanel'
import { UnansweredWrite } from '@/components/recruiting/UnansweredWrite'
import { Button } from '@/components/ui/button'
import { SegmentedToggle } from '@/components/ui/segmented-toggle'
import { useMediaQuery } from '@/hooks/use-device-class'
import { useLocale } from '@/lib/i18n'
import { safeTelegramHref } from '@/lib/tg-url'
import { dismissFeedback, useVisibleFeedback, type FeedbackEntry } from '@/lib/undo-toast'
import { isOwnPress } from '@/lib/own-press'
import { APPLICATION_STATUS_LABEL_MESSAGES, safeExternalHref } from '../constants'
import type { ApplicationActions } from '../use-application-actions'
import { useResumeDownload } from '../use-resume-download'
import { APPLICATION_STATUSES } from './ApplicationRows'
import { ResumePreviewDialog } from './ResumePreviewDialog'

/**
 * What a candidate typed into the public form, as a link only when the address is one we made or
 * checked: a stored `javascript:` value must never reach an `href`.
 */
function Contact({
  text,
  href,
  testId,
}: {
  text: string
  href: string | undefined
  testId?: string
}) {
  if (!href) return text
  return (
    <a
      href={href}
      {...(href.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      data-testid={testId}
      className="inline-flex min-h-11 items-center rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-6"
    >
      {text}
    </a>
  )
}

const withoutScheme = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')

function Resume({
  vacancyId,
  application,
}: {
  vacancyId: string
  application: VacancyApplication
}) {
  const [previewOpen, setPreviewOpen] = useState(false)
  const { busy, download } = useResumeDownload(vacancyId, application.id)
  const { id } = application
  if (application.resumeSizeBytes === null) {
    return (
      <p className="text-[15px] leading-5" data-testid={`candidate-resume-purged-${id}`}>
        <Trans>Файл видалено: минув термін зберігання 180 днів.</Trans>
      </p>
    )
  }
  return (
    <div className="grid grid-cols-2 gap-2 pt-1">
      <PendingButton
        variant="secondary"
        className="px-3"
        onClick={() => setPreviewOpen(true)}
        data-testid={`candidate-preview-${id}`}
      >
        <Eye aria-hidden className="mr-2 size-4 max-[359px]:hidden" />
        <Trans>Переглянути</Trans>
      </PendingButton>
      <PendingButton
        variant="secondary"
        className="px-3"
        pending={busy}
        onClick={download}
        data-testid={`candidate-download-${id}`}
      >
        <Download aria-hidden className="mr-2 size-4 max-[359px]:hidden" />
        <Trans>Завантажити</Trans>
      </PendingButton>
      <ResumePreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        vacancyId={vacancyId}
        application={application}
      />
    </div>
  )
}

function UndoButton({ id, action }: { id: string; action: NonNullable<FeedbackEntry['action']> }) {
  const { i18n } = useLingui()
  const undo = (event: MouseEvent) => {
    if (!isOwnPress(event)) return
    // The button goes with the message.
    focusPanel()
    dismissFeedback(id)
    action.run()
  }
  return (
    <Button
      type="button"
      variant="ghost"
      className="h-11 shrink-0 px-3 font-semibold text-primary lg:pointer-fine:h-9"
      onClick={undo}
    >
      {i18n._(action.label)}
    </Button>
  )
}

/**
 * A panel over the page hides the messages of the shell, so what was changed in the panel says so
 * here, with the same «Скасувати». It is the message itself: the shell holds its time still under a
 * modal panel, and once the panel closes it stands in the corner for its whole time.
 */
function PanelUndo({ applicationId }: { applicationId: string }) {
  const { i18n } = useLingui()
  const messages = useVisibleFeedback()
  // The answer for another application may come while this one is open: that one waits in the corner.
  const last = messages.findLast(({ subject }) => subject === applicationId)
  return (
    <div
      data-feedback
      data-testid="application-undo"
      // The shadow covers the padding of the sheet below the line, or the text would show there.
      className="sticky bottom-0 flex items-center justify-between gap-3 rounded-xl border-border bg-card pl-4 pr-1 data-[shown]:border data-[shown]:py-1 data-[shown]:shadow-[0_1rem_0_var(--card),0_1.75rem_0_var(--card)]"
      data-shown={last ? '' : undefined}
    >
      <p role="status" className="min-w-0 break-words text-[15px] leading-5">
        {last ? i18n._(last.message) : null}
      </p>
      {last?.action ? (
        // A button per change: the one of the change before it is quiet anew under the same finger.
        <UndoButton key={last.id} id={last.id} action={last.action} />
      ) : null}
    </div>
  )
}

/** «Відгук» (spec §6): one application in a sheet, a side panel or docked beside the table. */
export function ApplicationPanel({
  vacancyId,
  application,
  open,
  canDelete,
  actions,
  onClose,
}: {
  vacancyId: string
  application: VacancyApplication
  open: boolean
  canDelete: boolean
  actions: Pick<ApplicationActions, 'of' | 'statusOf' | 'setStatus' | 'remove'>
  onClose: () => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const { id, fullName, email, telegram, linkedinUrl, githubUrl, coverLetter } = application
  const writer = actions.of(id)
  const docked = useMediaQuery(DOCK_QUERY)

  const contacts = [
    { label: 'Email', value: <Contact text={email} href={`mailto:${email}`} /> },
    telegram && {
      label: 'Telegram',
      value: (
        <Contact
          text={telegram}
          href={safeTelegramHref(telegram)}
          testId="candidate-telegram-link"
        />
      ),
    },
    linkedinUrl && {
      label: 'LinkedIn',
      value: <Contact text={withoutScheme(linkedinUrl)} href={safeExternalHref(linkedinUrl)} />,
    },
    githubUrl && {
      label: 'GitHub',
      value: <Contact text={withoutScheme(githubUrl)} href={safeExternalHref(githubUrl)} />,
    },
    { label: t`Отримано`, value: formatDate(application.createdAt, locale) },
  ].filter((row) => !!row)

  return (
    <SidePanel
      open={open}
      docked
      tall
      title={<Trans>Відгук</Trans>}
      description={fullName}
      onClose={onClose}
      footer={
        canDelete ? (
          <PendingButton
            variant="ghost"
            className="w-full text-red-400 hover:text-red-400"
            blocked={writer.blocked}
            onClick={() => actions.remove(application)}
            data-testid={`candidate-delete-${id}`}
          >
            <Trash2 aria-hidden className="mr-2 size-4" />
            <Trans>Видалити відгук</Trans>
          </PendingButton>
        ) : null
      }
    >
      {/* Keyed: another candidate starts with a folded letter and no open preview. */}
      <div
        key={id}
        data-testid="application-panel"
        aria-busy={writer.state === 'pending' || undefined}
        className="pb-4"
      >
        <h2 className="pb-3 text-[17px] font-semibold leading-6 wrap-anywhere">{fullName}</h2>
        <UnansweredWrite writer={writer} />
        <div className="pb-2 pt-1">
          <SegmentedToggle<VacancyApplicationStatus>
            value={actions.statusOf(application)}
            onChange={(status) => actions.setStatus(application, status)}
            options={APPLICATION_STATUSES.map((status) => ({
              value: status,
              label: i18n._(APPLICATION_STATUS_LABEL_MESSAGES[status]),
            }))}
            ariaLabel={t`Статус відгуку`}
            // On a phone thirds are too narrow for the longest word.
            className="max-sm:grid-cols-[auto_auto_auto]!"
            itemClassName="max-sm:px-2 pointer-coarse:min-h-11"
            testId={`candidate-status-${id}`}
          />
        </div>
        <FactRows rows={contacts} />
        {coverLetter ? (
          <Section heading="h3" title={<Trans>Супровідний лист</Trans>}>
            <Clamped lines={5}>
              <p className="whitespace-pre-wrap">{coverLetter}</p>
            </Clamped>
          </Section>
        ) : null}
        <Section heading="h3" title={<Trans>Резюме</Trans>}>
          <Resume vacancyId={vacancyId} application={application} />
        </Section>
        {docked ? null : <PanelUndo applicationId={id} />}
      </div>
    </SidePanel>
  )
}
