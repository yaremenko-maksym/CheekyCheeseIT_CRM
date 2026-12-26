import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { lazy, Suspense, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { api } from '@/lib/axios'
import { getApiErrorCode, getApiErrorMessage } from '@/lib/axios-utils'
import { Button } from '@/components/ui/button'
import { TosPdfPreview } from '@/components/admin/TosPdfPreview'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from 'sonner'
import { AlertTriangle, ChevronLeft, Eye } from 'lucide-react'
const MarkdownDiff = lazy(() =>
  import('@/components/admin/MarkdownDiff').then((m) => ({ default: m.MarkdownDiff })),
)

// Lazy-load CodeMirror + markdown extension + dark theme — only ADMIN reaches this route.
const CodeMirrorEditor = lazy(async () => {
  const [{ default: CodeMirror }, { markdown }, { oneDark }] = await Promise.all([
    import('@uiw/react-codemirror'),
    import('@codemirror/lang-markdown'),
    import('@codemirror/theme-one-dark'),
  ])
  const mdExtension = markdown()
  function LazyEditor(props: React.ComponentProps<typeof CodeMirror>) {
    const extensions = [mdExtension, ...(props.extensions ?? [])]
    return <CodeMirror theme={oneDark} {...props} extensions={extensions} />
  }
  return { default: LazyEditor }
})

export const Route = createFileRoute('/_authenticated/admin/tos/new')({
  component: TosNewPage,
})

interface TosVersionRow {
  id: string
  version: number
  bodyMarkdown: string
  isActive: boolean
  createdAt: string
}

function TosNewPage() {
  const { t } = useLingui()
  const navigate = useNavigate()
  const qc = useQueryClient()

  // Pre-fill from current active version
  const { data: currentTos, isLoading } = useQuery<TosVersionRow | null>({
    queryKey: ['tos-current'],
    queryFn: async () => {
      const res = await api.get<TosVersionRow | null>('/tos/current')
      return res.data
    },
    staleTime: 60_000,
  })

  const [body, setBody] = useState<string | null>(null)
  const [showConfirm, setShowConfirm] = useState(false)
  const [showPreview, setShowPreview] = useState(false)

  const currentBody = body ?? currentTos?.bodyMarkdown ?? ''

  const publishMutation = useMutation({
    mutationFn: async () => {
      return api.post('/tos', { bodyMarkdown: currentBody })
    },
    onSuccess: () => {
      toast.success(t`Нову версію умов використання опубліковано. Користувачі побачать сповіщення.`)
      void qc.invalidateQueries({ queryKey: ['tos-current'] })
      void qc.invalidateQueries({ queryKey: ['tos-versions-all'] })
      void qc.invalidateQueries({ queryKey: ['onboarding-status'] })
      setShowConfirm(false)
      void navigate({ to: '/admin/tos' })
    },
    onError: (err) => {
      toast.error(
        getApiErrorCode(err) === 'TOS_TEXT_UNCHANGED'
          ? getApiErrorMessage(err)
          : t`Помилка під час публікації версії умов використання`,
      )
      setShowConfirm(false)
    },
  })

  const { pending, showSkeleton } = useRoutePending(isLoading)

  if (pending && !showSkeleton) return <div className="min-h-40" aria-busy="true" />

  if (pending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-[520px]" />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => void navigate({ to: '/admin/tos' })}
            data-testid="back-button"
            aria-label={t`Назад до умов використання`}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div>
            <h2 className="text-lg font-semibold">
              <Trans>Нова версія умов</Trans>
            </h2>
            <p className="text-xs text-muted-foreground">
              {currentTos ? (
                <Trans>
                  Наступна версія: v{currentTos.version + 1} (поточна — v{currentTos.version})
                </Trans>
              ) : (
                <Trans>Перша версія</Trans>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Preview button → opens modal */}
          <Button
            variant="outline"
            onClick={() => setShowPreview(true)}
            disabled={currentBody.trim() === ''}
            data-testid="preview-tos-button"
          >
            <Eye className="mr-1.5 h-4 w-4" />
            <Trans>Попередній перегляд</Trans>
          </Button>
          <Button
            onClick={() => setShowConfirm(true)}
            disabled={publishMutation.isPending || currentBody.trim() === ''}
            data-testid="publish-tos-button"
          >
            <Trans>Опублікувати</Trans>
          </Button>
        </div>
      </div>

      {/* Full-width CodeMirror editor */}
      <div
        className="flex flex-col rounded-lg border border-border/60 overflow-hidden"
        data-testid="tos-editor-wrapper"
      >
        <div className="overflow-hidden">
          <Suspense fallback={<Skeleton className="h-[520px] w-full" />}>
            <CodeMirrorEditor
              value={currentBody}
              onChange={(val) => setBody(val)}
              basicSetup={{
                lineNumbers: true,
                highlightActiveLineGutter: true,
                foldGutter: false,
                drawSelection: true,
                syntaxHighlighting: true,
                bracketMatching: false,
                closeBrackets: false,
                autocompletion: false,
                searchKeymap: false,
              }}
              height="520px"
              style={{ fontSize: '13px' }}
              data-testid="tos-editor-codemirror"
            />
          </Suspense>
        </div>
      </div>

      {/* Preview modal — PDF document view */}
      <Dialog open={showPreview} onOpenChange={setShowPreview}>
        <DialogContent
          className="flex max-h-[calc(var(--modal-height)-1rem)] w-full max-w-4xl flex-col"
          data-testid="preview-tos-dialog"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Eye className="h-4 w-4" />
              <Trans>Попередній перегляд умов</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>Фінальний вигляд документа «Умови використання» — як PDF.</Trans>
            </DialogDescription>
          </DialogHeader>

          {/* PDF preview */}
          <div
            className="flex-1 overflow-hidden min-h-0"
            style={{ minHeight: '520px' }}
            data-testid="preview-tos-dialog-document"
          >
            <TosPdfPreview bodyMarkdown={currentBody} className="h-full" />
          </div>

          <DialogFooter className="pt-2 border-t border-border/40">
            <Button
              variant="outline"
              onClick={() => setShowPreview(false)}
              data-testid="preview-tos-dialog-close"
            >
              <Trans>Закрити</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Publish confirmation dialog */}
      <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
        <DialogContent data-testid="publish-tos-confirm-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              <Trans>Опублікувати нову версію умов (v{(currentTos?.version ?? 0) + 1})?</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>
                Поточна версія умов буде деактивована (збережеться в історії). Усі користувачі мають
                прийняти нову версію умов використання заново.
              </Trans>
            </DialogDescription>
          </DialogHeader>
          <Suspense fallback={<Skeleton className="h-20 w-full rounded-md" />}>
            <MarkdownDiff oldText={currentTos?.bodyMarkdown ?? ''} newText={currentBody} />
          </Suspense>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setShowConfirm(false)}
              data-testid="cancel-button"
            >
              <Trans>Скасувати</Trans>
            </Button>
            <Button
              onClick={() => publishMutation.mutate()}
              disabled={publishMutation.isPending}
              data-testid="confirm-publish-tos-button"
            >
              {publishMutation.isPending ? <Trans>Публікація…</Trans> : <Trans>Опублікувати</Trans>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
