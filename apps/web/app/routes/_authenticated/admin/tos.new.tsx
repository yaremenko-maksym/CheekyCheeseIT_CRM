import { lazy, Suspense, useEffect, useEffectEvent, useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Eye } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { TosVersionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { LoadingSkeleton } from '@/components/ui/loading-skeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/context/auth'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { useRoutePending } from '@/hooks/use-route-pending'
import { api } from '@/lib/axios'
import { cn } from '@/lib/utils'
import { ConflictNotice } from './components/publish/ConflictNotice'
import { LoadFailed, StaleNotice } from './components/publish/LoadFailed'
import { PreviewDialog } from './components/publish/PreviewDialog'
import { PublishConfirm } from './components/publish/PublishConfirm'
import { Question } from './components/publish/Question'
import { isBlank, useVersionedPublish } from './components/publish/use-versioned-publish'

const CodeEditor = lazy(() => import('./components/publish/CodeEditor'))

const HISTORY = ['tos-versions-all']

export const Route = createFileRoute('/_authenticated/admin/tos/new')({
  component: TosNewPage,
})

function TosNewPage() {
  const { user } = useAuth()
  // Another account starts from the published text, never from this draft.
  // Stryker disable next-line OptionalChaining: equivalent, the admin layout draws nothing without a user
  return <TosEditor key={user?.id} />
}

/** The terms of use; whoever uses the CRM has to accept what is published here again. */
function useTosPublish() {
  const { t } = useLingui()
  return useVersionedPublish<TosVersionDto, { body: string }>({
    queryKey: ['tos-current'],
    mutationKey: ['publish-tos'],
    read: async () => {
      const res = await api.get<TosVersionDto | null>('/tos/current')
      return res.data || null
    },
    send: async ({ body }) => {
      const res = await api.post<TosVersionDto>('/tos', { bodyMarkdown: body })
      return res.data
    },
    contentOf: (row) => ({ body: row?.bodyMarkdown ?? '' }),
    same: (a, b) => a.body === b.body,
    outdated: [HISTORY, ['onboarding-status']],
    announce: (row) =>
      toast.success(t`Нову версію умов опубліковано`, { description: t`Версія ${row.version}` }),
    words: {
      blank: t`Текст порожній, тож його не надіслано`,
      unread: t`Не вдалося перевірити поточну версію, тож умови не надіслано`,
      failed: t`Не вдалося опублікувати умови`,
    },
  })
}

function TosEditor() {
  const { t } = useLingui()
  const navigate = useNavigate()
  const client = useQueryClient()
  const phone = useDeviceClass() === 'mobile'
  const page = useTosPublish()
  const { query, current, content, dirty, conflict, unknown, pending, settled } = page
  const [open, setOpen] = useState<'preview' | 'publish' | null>(null)
  const leaving = useLeaveGuard(dirty || pending || unknown)
  const { pending: loading, showSkeleton } = useRoutePending(
    query.isLoading && query.errorUpdateCount === 0,
  )
  const close = () => setOpen(null)
  // An empty editor would offer to publish over terms that only failed to load.
  const failed = !loading && query.data === undefined
  const ready = !loading && !failed

  // While the publish is still marked as running the guard would ask about leaving.
  const published = pending ? null : settled
  const showPublished = useEffectEvent((row: TosVersionDto) => {
    client.setQueryData<TosVersionDto[]>(
      HISTORY,
      (rows) =>
        rows && [
          row,
          ...rows.filter(({ id }) => id !== row.id).map((old) => ({ ...old, isActive: false })),
        ],
    )
    void client.invalidateQueries({ queryKey: HISTORY })
    void navigate({ to: '/admin/tos' })
  })
  useEffect(() => {
    if (published) showPublished(published)
  }, [published])

  const publishButton = (
    <Button
      key="publish"
      className="h-11 lg:pointer-fine:h-9"
      // In doubt it opens for the check.
      disabled={!unknown && (isBlank(content) || conflict)}
      onClick={() => setOpen('publish')}
      data-testid="publish-tos-button"
    >
      <Trans>Опублікувати</Trans>
    </Button>
  )
  const previewButton = (
    <Button
      key="preview"
      variant="secondary"
      className="h-11 lg:pointer-fine:h-9"
      disabled={isBlank(content)}
      onClick={() => setOpen('preview')}
      data-testid="preview-tos-button"
    >
      <Eye aria-hidden className="mr-2 h-4 w-4" />
      <Trans>Попередній перегляд</Trans>
    </Button>
  )

  return (
    <div className="flex min-h-full flex-col gap-3 sm:h-full sm:min-h-[560px]">
      {phone ? null : (
        <Link
          to="/admin/tos"
          data-testid="back-button"
          className="-ml-1 inline-flex min-h-11 items-center gap-1 self-start rounded-md pr-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-8"
        >
          <ChevronLeft aria-hidden className="h-4 w-4" />
          <Trans>Умови використання</Trans>
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] leading-[18px] text-muted-foreground">
            <Trans>Нова версія</Trans>
          </p>
          <div className="flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="text-xl leading-7 font-semibold">
              <Trans>Нова версія умов</Trans>
            </h2>
            {ready ? (
              <span
                data-testid="tos-next-version"
                className="rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs text-primary tabular-nums"
              >
                <Trans>Версія {(current?.version ?? 0) + 1}</Trans>
              </span>
            ) : null}
            <span role="status" className="text-[13px] text-muted-foreground">
              {dirty ? <Trans>Є неопубліковані зміни</Trans> : null}
            </span>
          </div>
        </div>
        {ready && !phone ? (
          <div className="flex flex-wrap items-center gap-2">
            {previewButton}
            {publishButton}
          </div>
        ) : null}
      </div>

      {query.isError && !failed ? <StaleNotice onRetry={() => void query.refetch()} /> : null}
      {conflict ? (
        <ConflictNotice
          version={current?.version}
          gone={<Trans>Поки ви редагували, умови змінилися. Ваш текст лишився тут.</Trans>}
          onTheirs={page.takeTheirs}
          onMine={page.keepMine}
        />
      ) : null}

      {loading ? (
        showSkeleton ? (
          <LoadingSkeleton
            data-testid="tos-editor-loading"
            className="min-h-[340px] rounded-xl sm:flex-1"
          />
        ) : (
          <div className="min-h-40" aria-busy="true" />
        )
      ) : failed ? (
        <LoadFailed
          title={<Trans>Не вдалося завантажити умови</Trans>}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <div
          data-testid="tos-editor-wrapper"
          className={cn(
            // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            'overflow-hidden rounded-xl border border-border bg-card focus-within:border-ring',
            // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            '[&_.cm-editor]:h-full [&_.cm-editor]:bg-card! [&_.cm-focused]:outline-none! [&_.cm-gutters]:bg-card!',
            // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
            'h-[340px] sm:h-auto sm:min-h-0 sm:flex-1',
          )}
        >
          <Suspense fallback={<Skeleton className="h-full rounded-none" />}>
            <CodeEditor
              value={content.body}
              onChange={(body) => page.edit({ body })}
              label={t`Текст умов`}
            />
          </Suspense>
        </div>
      )}
      {ready && phone ? (
        <div className="flex flex-col gap-2">
          {publishButton}
          {previewButton}
        </div>
      ) : null}

      <PreviewDialog
        open={open === 'preview'}
        onClose={close}
        title={<Trans>Попередній перегляд умов</Trans>}
        text={<Trans>Так документ «Умови використання» виглядатиме у PDF.</Trans>}
        request={{
          path: '/tos/preview-pdf',
          payload: { bodyMarkdown: content.body },
          filename: 'tos-preview.pdf',
        }}
      />
      <PublishConfirm
        open={open === 'publish'}
        onClose={close}
        page={page}
        title={<Trans>Опублікувати нову версію умов (v{(current?.version ?? 0) + 1})?</Trans>}
        text={
          <Trans>
            Поточна версія умов буде деактивована (збережеться в історії). Усі користувачі мають
            прийняти нову версію умов використання заново.
          </Trans>
        }
        none={t`Активної версії ще немає`}
        doubt={
          <Trans>
            Невідомо, чи умови опубліковано: сервер цього не підтвердив. Перевірте, перш ніж
            надсилати ще раз.
          </Trans>
        }
      />
      <Question
        open={leaving.status === 'blocked'}
        title={<Trans>Покинути нову версію?</Trans>}
        text={
          pending || unknown ? (
            <Trans>
              Ще невідомо, чи умови опубліковано. Якщо перейти, перевірте версію в історії.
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
