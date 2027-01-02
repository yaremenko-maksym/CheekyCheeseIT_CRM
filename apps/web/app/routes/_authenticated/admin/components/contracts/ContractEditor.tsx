import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Braces, ChevronLeft, Eye, Monitor } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { EditorView } from '@uiw/react-codemirror'
import type { ContractTargetRole } from '@crm/shared'
import {
  buildTokenHighlightExtension,
  injectTokenHighlightStyles,
} from '@/components/contracts/contractTokenHighlight'
import { AddCustomVariableDialog } from '@/components/contracts/AddCustomVariableDialog'
import { VariablesPanel } from '@/components/contracts/VariablesPanel'
import { Button } from '@/components/ui/button'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { LoadingLines, SkeletonLines } from '@/components/ui/loading-skeleton'
import { useCompanyDetails } from '@/hooks/use-company-details'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { useRoutePending } from '@/hooks/use-route-pending'
import { ConflictNotice } from '../publish/ConflictNotice'
import { LoadFailed, StaleNotice } from '../publish/LoadFailed'
import { MarkdownText } from '@/components/markdown-text'
import { PreviewDialog } from '../publish/PreviewDialog'
import { Question } from '../publish/Question'
import { isBlank } from '../publish/use-versioned-publish'
import { TemplateConfirm } from './TemplateConfirm'
import { VariablesSheet } from './VariablesSheet'
import { useTemplatePublish, type TemplatePublish } from './use-template-publish'

const CodeEditor = lazy(() => import('../publish/CodeEditor'))

const ACTION = 'h-11 lg:pointer-fine:h-9'

/** One contract template: the source with its variables from 640 px, a reading view on a phone. */
export function ContractEditor({ role }: { role: ContractTargetRole }) {
  const { t, i18n } = useLingui()
  const device = useDeviceClass()
  const phone = device === 'mobile'
  const roleLabel = i18n._(ROLE_LABEL_MESSAGES[role])
  const page = useTemplatePublish(role)
  const { query, current: template, content, dirty, conflict, unknown, pending } = page
  const [open, setOpen] = useState<'preview' | 'publish' | 'variables' | null>(null)
  // Held here, not in the panel: each width draws the panel in another place, a phone draws none.
  const [addOpen, setAddOpen] = useState(false)
  // Stryker disable next-line StringLiteral: read only while the dialog is open, and what opens it sets the key
  const [prefillKey, setPrefillKey] = useState('')
  const leaving = useLeaveGuard(dirty || pending || unknown)
  const close = () => setOpen(null)
  // A desktop has no such panel: it must not open by itself when the window gets narrow again.
  if (open === 'variables' && device === 'desktop') close()
  const { pending: loading, showSkeleton } = useRoutePending(
    query.isLoading && query.errorUpdateCount === 0,
  )
  const blank = isBlank(content)
  // One rule for every button that opens the question; in doubt it opens for the check.
  const canPublish = unknown || !(blank || conflict)
  // An empty editor would offer to publish over a template that only failed to load.
  const failed = !loading && query.data === undefined

  return (
    <div className="flex min-h-full flex-col gap-3 sm:h-full sm:min-h-[560px]">
      {phone ? null : (
        <Link
          to="/admin/contracts"
          data-testid="back-button"
          className="-ml-1 inline-flex min-h-11 items-center gap-1 self-start rounded-md pr-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-8"
        >
          <ChevronLeft aria-hidden className="h-4 w-4" />
          <Trans>Контракти</Trans>
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] leading-[18px] text-muted-foreground">
            <Trans>Шаблон договору</Trans>
          </p>
          <div className="flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="text-xl leading-7 font-semibold">{roleLabel}</h2>
            {template ? (
              <span
                data-testid="template-version"
                className="rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs text-primary tabular-nums"
              >
                <Trans>Версія {template.version}</Trans>
              </span>
            ) : null}
            <span role="status" className="text-[13px] text-muted-foreground">
              {dirty ? <Trans>Є неопубліковані зміни</Trans> : null}
            </span>
          </div>
        </div>
        {phone || loading || failed ? null : (
          <div className="flex flex-wrap items-center gap-2">
            {device === 'tablet' ? (
              <Button
                variant="secondary"
                className={ACTION}
                onClick={() => setOpen('variables')}
                data-testid="open-variables-button"
              >
                <Braces aria-hidden className="mr-2 h-4 w-4" />
                <Trans>Змінні</Trans>
              </Button>
            ) : null}
            {device === 'tablet' ? (
              // Without its text the buttons stay beside the longest role.
              <PreviewIconButton disabled={blank} onClick={() => setOpen('preview')} />
            ) : (
              <Button
                variant="secondary"
                className={ACTION}
                disabled={blank}
                onClick={() => setOpen('preview')}
                data-testid="preview-template-button"
              >
                <Eye aria-hidden className="mr-2 h-4 w-4" />
                <Trans>Попередній перегляд</Trans>
              </Button>
            )}
            <Button
              className={ACTION}
              disabled={!canPublish}
              onClick={() => setOpen('publish')}
              data-testid="publish-template-button"
            >
              <Trans>Опублікувати</Trans>
            </Button>
          </div>
        )}
      </div>

      {query.isError && !failed ? <StaleNotice onRetry={() => void query.refetch()} /> : null}
      {conflict ? (
        <ConflictNotice
          version={template?.version}
          gone={<Trans>Поки ви редагували, шаблон змінився. Ваш текст лишився тут.</Trans>}
          onTheirs={page.takeTheirs}
          onMine={page.keepMine}
        />
      ) : null}

      {loading ? (
        showSkeleton ? (
          <LoadingLines
            data-testid="contract-editor-loading"
            className="min-h-[320px] flex-1 rounded-xl"
          />
        ) : (
          <div className="min-h-40" aria-busy="true" />
        )
      ) : failed ? (
        <LoadFailed
          title={<Trans>Не вдалося завантажити шаблони</Trans>}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : phone ? (
        <>
          <p className="flex gap-2.5 rounded-xl border border-border bg-card p-3 text-[13px] leading-[18px]">
            <Monitor aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
            <Trans>
              Текст редагується на планшеті або комп’ютері. Тут можна змінити власні змінні.
            </Trans>
          </p>
          <div className="flex-1">
            <MarkdownText
              body={content.body}
              kind="contract"
              label={t`Текст шаблону`}
              testId="contract-template-text"
            />
          </div>
          {/* The page scrolls inside a bottom padding of 24 px; the bar stands on the tab bar. */}
          <div
            data-testid="template-phone-bar"
            className="sticky -bottom-6 z-10 -mx-4 -mb-6 flex gap-2 border-t border-border bg-background px-4 py-2"
          >
            <Button
              variant="secondary"
              className="h-11 flex-1"
              onClick={() => setOpen('variables')}
              data-testid="open-variables-button"
            >
              <Braces aria-hidden className="mr-2 h-4 w-4" />
              <Trans>Змінні</Trans>
            </Button>
            <PreviewIconButton disabled={blank} onClick={() => setOpen('preview')} />
          </div>
          <VariablesSheet
            open={open === 'variables'}
            onOpenChange={close}
            variables={content.variables}
            onChange={(variables) => page.edit({ variables })}
            canPublish={(dirty || unknown) && canPublish}
            onPublish={() => setOpen('publish')}
          />
        </>
      ) : (
        <SourceEditor
          page={page}
          beside={device === 'desktop'}
          variablesOpen={open === 'variables'}
          onVariablesClose={close}
          onAddVariable={(key) => {
            setPrefillKey(key)
            setAddOpen(true)
          }}
        />
      )}

      <AddCustomVariableDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        existingCustomKeys={content.variables.map(({ key }) => key)}
        prefillKey={prefillKey}
        onAdd={(variable) => {
          page.edit({ variables: [...content.variables, variable] })
          toast.success(t`Змінну {{${variable.key}}} додано`)
        }}
      />

      <PreviewDialog
        open={open === 'preview'}
        onClose={close}
        title={<Trans>Попередній перегляд PDF: {roleLabel}</Trans>}
        text={
          <Trans>
            Так виглядатиме договір у PDF. Змінні лишаються видимими: значення підставляться
            автоматично під час підписання.
          </Trans>
        }
        request={{
          path: '/contracts/templates/preview-pdf',
          payload: { bodyMarkdown: content.body, role },
          filename: `contract-preview-${role}.pdf`,
        }}
      />
      <TemplateConfirm
        open={open === 'publish'}
        onClose={close}
        roleLabel={roleLabel}
        page={page}
      />
      <Question
        open={leaving.status === 'blocked'}
        title={<Trans>Покинути шаблон?</Trans>}
        text={
          pending || unknown ? (
            <Trans>
              Ще невідомо, чи шаблон опубліковано. Якщо перейти, перевірте версію у списку.
            </Trans>
          ) : (
            <Trans>Є неопубліковані зміни. Якщо перейти, їх буде втрачено.</Trans>
          )
        }
        keep={<Trans>Залишитися</Trans>}
        drop={<Trans>Покинути</Trans>}
        // Stryker disable next-line OptionalChaining: the question is drawn only while blocked, when both exist.
        onKeep={() => leaving.reset?.()}
        // Stryker disable next-line OptionalChaining: the question is drawn only while blocked, when `proceed` exists.
        onDrop={() => leaving.proceed?.()}
      />
    </div>
  )
}

function PreviewIconButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const { t } = useLingui()
  return (
    <Button
      variant="secondary"
      size="icon"
      className="h-11 w-11"
      disabled={disabled}
      onClick={onClick}
      aria-label={t`Попередній перегляд`}
      data-testid="preview-template-button"
    >
      <Eye aria-hidden className="h-5 w-5" />
    </Button>
  )
}

/** The markdown source with the variables: beside it on a desktop, in a side panel on a tablet. */
function SourceEditor({
  page,
  beside,
  variablesOpen,
  onVariablesClose,
  onAddVariable,
}: {
  page: TemplatePublish
  beside: boolean
  variablesOpen: boolean
  onVariablesClose: () => void
  onAddVariable: (prefillKey: string) => void
}) {
  const { t } = useLingui()
  const { content } = page
  const { data: companyDetails } = useCompanyDetails()
  const view = useRef<EditorView | null>(null)
  // Stryker disable next-line ArrayDeclaration: any constant list runs once
  useEffect(injectTokenHighlightStyles, [])
  const tokens = useMemo(() => buildTokenHighlightExtension(content.variables), [content.variables])

  const insert = (token: string) => {
    onVariablesClose()
    const editor = view.current
    if (!editor) return
    // Over a selection the token replaces it, as typing would.
    editor.dispatch(editor.state.replaceSelection(token))
    // The side panel of a tablet gives the focus back to its button.
    if (beside) editor.focus()
  }

  const variables = (
    <VariablesPanel
      body={content.body}
      customVariables={content.variables}
      onCustomVariablesChange={(next) => page.edit({ variables: next })}
      onAddVariable={onAddVariable}
      onInsertToken={insert}
      companyDetails={companyDetails}
    />
  )

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      <div
        data-testid="contract-editor-wrapper"
        className="min-w-0 flex-1 overflow-hidden rounded-xl border border-input-border bg-card focus-within:border-ring [&_.cm-editor]:h-full [&_.cm-editor]:bg-card! [&_.cm-focused]:outline-none! [&_.cm-gutters]:bg-card!"
      >
        <Suspense fallback={<SkeletonLines />}>
          <CodeEditor
            value={content.body}
            onChange={(body) => page.edit({ body })}
            label={t`Текст шаблону`}
            viewRef={view}
            tokens={tokens}
          />
        </Suspense>
      </div>
      {beside ? (
        <section
          aria-labelledby="template-variables"
          data-testid="variables-panel-wrapper"
          className="flex w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-4 min-[90rem]:w-[340px]"
        >
          <h3 id="template-variables" className="text-[17px] leading-6 font-semibold">
            <Trans>Змінні шаблону</Trans>
          </h3>
          {variables}
        </section>
      ) : (
        <ResponsiveSheet
          open={variablesOpen}
          onOpenChange={onVariablesClose}
          quietStart
          title={<Trans>Змінні шаблону</Trans>}
        >
          {variables}
        </ResponsiveSheet>
      )}
    </div>
  )
}
