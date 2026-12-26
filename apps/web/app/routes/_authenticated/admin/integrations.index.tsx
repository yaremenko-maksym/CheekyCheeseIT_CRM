import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { useRoutePending } from '@/hooks/use-route-pending'
import { useEffect, useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Copy, MoreHorizontal, Plus } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import {
  createMeetingRecorderConnectionSchema,
  meetingRecorderSigningSecretSchema,
  type MeetingRecorderConnectionDto,
} from '@crm/shared'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  CrmDialogBody,
  CrmDialogContent,
  CrmDialogFooter,
  CrmDialogHeader,
  Dialog,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import {
  MEETING_RECORDER_CONNECTIONS_QUERY_KEY,
  meetingRecorderApi,
  useMeetingRecorderConnections,
} from '@/lib/meeting-recorder-api'

export const Route = createFileRoute('/_authenticated/admin/integrations/')({
  component: MeetingRecorderIntegrationsPage,
})

function MeetingRecorderIntegrationsPage() {
  const { t, i18n } = useLingui()
  const queryClient = useQueryClient()
  const connectionsQuery = useMeetingRecorderConnections()
  const { pending, showSkeleton } = useRoutePending(connectionsQuery.isLoading)
  const [createOpen, setCreateOpen] = useState(false)
  const [renameConnection, setRenameConnection] = useState<MeetingRecorderConnectionDto | null>(
    null,
  )
  const [secretConnection, setSecretConnection] = useState<MeetingRecorderConnectionDto | null>(
    null,
  )
  const [mediaTokenConnection, setMediaTokenConnection] =
    useState<MeetingRecorderConnectionDto | null>(null)
  const [mediaToken, setMediaToken] = useState<string | null>(null)
  const [issuingMediaTokenId, setIssuingMediaTokenId] = useState<string | null>(null)
  const [replaceMediaTokenConnection, setReplaceMediaTokenConnection] =
    useState<MeetingRecorderConnectionDto | null>(null)
  const [resetConnection, setResetConnection] = useState<MeetingRecorderConnectionDto | null>(null)

  const enableMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      meetingRecorderApi.updateConnection(id, { enabled }),
    onSuccess: async (_data, variables) => {
      await queryClient.invalidateQueries({ queryKey: MEETING_RECORDER_CONNECTIONS_QUERY_KEY })
      toast.success(variables.enabled ? t`Підключення увімкнено` : t`Підключення вимкнено`)
    },
    onError: () => toast.error(t`Не вдалося змінити стан підключення`),
  })

  const resetMutation = useMutation({
    mutationFn: (id: string) => meetingRecorderApi.resetConnectionPairing(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: MEETING_RECORDER_CONNECTIONS_QUERY_KEY })
      setResetConnection(null)
      toast.success(t`Прив’язку скинуто. Налаштуйте новий signing secret.`)
    },
    onError: () => toast.error(t`Не вдалося скинути прив’язку`),
  })

  function formatDate(value: string | null) {
    if (!value) return '—'
    return new Intl.DateTimeFormat(i18n.locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value))
  }

  function connectionStatus(connection: MeetingRecorderConnectionDto) {
    if (!connection.enabled) return { variant: 'secondary' as const, label: t`Вимкнено` }
    if (!connection.secretSet)
      return { variant: 'pending' as const, label: t`Потрібен signing secret` }
    if (!connection.lastVerifiedAt)
      return { variant: 'pending' as const, label: t`Очікує перевірки` }
    return { variant: 'status-active' as const, label: t`Підключено` }
  }

  function closeMediaTokenDialog() {
    setMediaToken(null)
    setMediaTokenConnection(null)
  }

  async function issueMediaToken(connection: MeetingRecorderConnectionDto): Promise<boolean> {
    if (issuingMediaTokenId) return false
    setIssuingMediaTokenId(connection.id)
    try {
      const result = await meetingRecorderApi.issueMediaToken(connection.id)
      setMediaTokenConnection(connection)
      setMediaToken(result.token)
      await queryClient
        .invalidateQueries({ queryKey: MEETING_RECORDER_CONNECTIONS_QUERY_KEY })
        .catch(() => undefined)
      toast.success(connection.mediaProvisioned ? t`Media token замінено` : t`Media token створено`)
      return true
    } catch {
      toast.error(t`Не вдалося створити media token`)
      return false
    } finally {
      setIssuingMediaTokenId(null)
    }
  }

  return (
    <div className="flex w-full max-w-3xl flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          <Trans>
            Підключення приймають події Meeting Recorder та створюють записи для співбесід.
          </Trans>
        </p>
        <Button size="sm" className="w-full shrink-0 sm:w-auto" onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4" />
          <Trans>Додати підключення</Trans>
        </Button>
      </div>

      {pending && !showSkeleton ? null : pending ? (
        <div className="space-y-3">
          {[0, 1].map((item) => (
            <Card key={item}>
              <CardHeader className="space-y-2 p-4 pb-2">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-4 w-24" />
              </CardHeader>
              <CardContent className="space-y-3 p-4 pt-1">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : connectionsQuery.isError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>
              <Trans>Не вдалося завантажити підключення Meeting Recorder.</Trans>
            </span>
            <Button size="sm" variant="outline" onClick={() => void connectionsQuery.refetch()}>
              <Trans>Повторити</Trans>
            </Button>
          </AlertDescription>
        </Alert>
      ) : !connectionsQuery.data?.length ? (
        <div className="flex flex-col items-start gap-3 rounded-md border border-dashed border-border px-4 py-8">
          <p className="text-sm text-muted-foreground">
            <Trans>Підключень Meeting Recorder поки немає</Trans>
          </p>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            <Trans>Додати підключення</Trans>
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {connectionsQuery.data.map((connection) => {
            const status = connectionStatus(connection)
            const webhookUrl = new URL(connection.webhookPath, window.location.origin).toString()
            const cardPending =
              (enableMutation.isPending && enableMutation.variables?.id === connection.id) ||
              (resetMutation.isPending && resetMutation.variables === connection.id) ||
              issuingMediaTokenId === connection.id

            return (
              <Card key={connection.id} className="border-border">
                <CardHeader className="p-4 pb-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <CardTitle className="break-words text-base">{connection.name}</CardTitle>
                      <Badge variant={status.variant}>{status.label}</Badge>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-8 w-8 shrink-0"
                          disabled={cardPending}
                          aria-label={t`Дії з підключенням`}
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setRenameConnection(connection)}>
                          <Trans>Перейменувати</Trans>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() =>
                            enableMutation.mutate({
                              id: connection.id,
                              enabled: !connection.enabled,
                            })
                          }
                        >
                          {connection.enabled ? t`Вимкнути` : t`Увімкнути`}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setSecretConnection(connection)}>
                          {connection.secretSet
                            ? t`Замінити signing secret`
                            : t`Налаштувати signing secret`}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            if (connection.mediaProvisioned)
                              setReplaceMediaTokenConnection(connection)
                            else void issueMediaToken(connection)
                          }}
                        >
                          {connection.mediaProvisioned
                            ? t`Замінити media token`
                            : t`Створити media token`}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setResetConnection(connection)}>
                          <Trans>Скинути прив’язку</Trans>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </CardHeader>

                <CardContent className="space-y-4 p-4 pt-2">
                  <div className="space-y-1.5">
                    <p className="text-xs text-muted-foreground">
                      <Trans>Webhook URL</Trans>
                    </p>
                    <div className="flex items-center gap-2 rounded-md border border-border bg-muted/20 px-3 py-2">
                      <code className="min-w-0 flex-1 break-all font-mono text-xs">
                        {webhookUrl}
                      </code>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 shrink-0"
                        aria-label={t`Скопіювати Webhook URL`}
                        onClick={() => {
                          void navigator.clipboard
                            .writeText(webhookUrl)
                            .then(() => toast.success(t`Webhook URL скопійовано`))
                            .catch(() => toast.error(t`Не вдалося скопіювати Webhook URL`))
                        }}
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>

                  <div className="grid gap-3 text-xs sm:grid-cols-2">
                    <div>
                      <p className="text-muted-foreground">
                        <Trans>Signing secret</Trans>
                      </p>
                      <p className="mt-0.5">
                        {connection.secretSet
                          ? t`Signing secret налаштовано`
                          : t`Signing secret не налаштовано`}
                      </p>
                      {connection.signingSecretUpdatedAt && (
                        <p className="mt-0.5 text-muted-foreground">
                          <Trans>Оновлено: {formatDate(connection.signingSecretUpdatedAt)}</Trans>
                        </p>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <p className="text-muted-foreground">
                          <Trans>Остання перевірка</Trans>
                        </p>
                        <p className="mt-0.5">{formatDate(connection.lastVerifiedAt)}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">
                          <Trans>Остання подія</Trans>
                        </p>
                        <p className="mt-0.5">{formatDate(connection.lastEventAt)}</p>
                      </div>
                    </div>
                  </div>
                  <div className="text-xs">
                    <p className="text-muted-foreground">
                      <Trans>Media token</Trans>
                    </p>
                    <p className="mt-0.5">
                      {connection.mediaProvisioned ? t`Налаштовано` : t`Не налаштовано`}
                    </p>
                    {connection.mediaTokenUpdatedAt && (
                      <p className="mt-0.5 text-muted-foreground">
                        <Trans>Оновлено: {formatDate(connection.mediaTokenUpdatedAt)}</Trans>
                      </p>
                    )}
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      <CreateConnectionDialog open={createOpen} onOpenChange={setCreateOpen} />
      <RenameConnectionDialog connection={renameConnection} onOpenChange={setRenameConnection} />
      <SecretConnectionDialog connection={secretConnection} onOpenChange={setSecretConnection} />

      <Dialog
        open={mediaToken !== null}
        onOpenChange={(open) => {
          if (!open) closeMediaTokenDialog()
        }}
      >
        <CrmDialogContent>
          <CrmDialogHeader>
            <DialogTitle>
              <Trans>Media token для Meeting Recorder</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>
                Цей token показується лише один раз. Скопіюйте його в налаштування CRM destination у
                розширенні. Після заміни попередній token одразу перестає працювати.
              </Trans>
            </DialogDescription>
          </CrmDialogHeader>
          <CrmDialogBody className="space-y-3 pb-4">
            <p className="text-sm font-medium">{mediaTokenConnection?.name}</p>
            <div className="flex items-center gap-2 rounded-md border border-border bg-muted/20 px-3 py-2">
              <code className="min-w-0 flex-1 break-all font-mono text-xs">{mediaToken}</code>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0"
                aria-label={t`Скопіювати media token`}
                onClick={() => {
                  if (!mediaToken) return
                  void navigator.clipboard
                    .writeText(mediaToken)
                    .then(() => toast.success(t`Media token скопійовано`))
                    .catch(() => toast.error(t`Не вдалося скопіювати media token`))
                }}
              >
                <Copy className="h-4 w-4" />
              </Button>
            </div>
          </CrmDialogBody>
          <CrmDialogFooter>
            <Button onClick={closeMediaTokenDialog}>
              <Trans>Готово</Trans>
            </Button>
          </CrmDialogFooter>
        </CrmDialogContent>
      </Dialog>

      <AlertDialog
        open={replaceMediaTokenConnection !== null}
        onOpenChange={(open) => {
          if (!open && !issuingMediaTokenId) setReplaceMediaTokenConnection(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Замінити media token?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>
                Поточний token розширення буде відкликано одразу. Активні або повторні запити на
                завантаження медіа з ним перестануть проходити, доки новий token не буде збережено в
                розширенні.
              </Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              variant="outline"
              data-testid="cancel-button"
              disabled={issuingMediaTokenId !== null}
              onClick={() => setReplaceMediaTokenConnection(null)}
            >
              <Trans>Скасувати</Trans>
            </Button>
            <Button
              variant="destructive"
              disabled={issuingMediaTokenId !== null}
              onClick={() => {
                const connection = replaceMediaTokenConnection
                if (!connection) return
                void issueMediaToken(connection).then((success) => {
                  if (success) setReplaceMediaTokenConnection(null)
                })
              }}
            >
              {issuingMediaTokenId ? t`Заміна…` : t`Замінити token`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={resetConnection !== null}
        onOpenChange={(open) => !open && setResetConnection(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Скинути прив’язку?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>
                Підключення більше не буде прив’язане до поточного рекордера. Перш ніж підключати
                новий, налаштуйте новий signing secret.
              </Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              variant="outline"
              data-testid="cancel-button"
              onClick={() => setResetConnection(null)}
            >
              <Trans>Скасувати</Trans>
            </Button>
            <Button
              variant="destructive"
              disabled={resetMutation.isPending}
              onClick={() => resetConnection && resetMutation.mutate(resetConnection.id)}
            >
              {resetMutation.isPending ? t`Скидання…` : t`Скинути прив’язку`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function CreateConnectionDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const form = useForm({
    defaultValues: { name: '', secret: '' },
    onSubmit: async ({ value }) => {
      const { name } = createMeetingRecorderConnectionSchema.parse({ name: value.name })
      // Keep write-only credentials out of TanStack mutation state: paused mutations are
      // otherwise eligible for persistence. Clear the controlled input before awaiting I/O.
      const signingSecret = meetingRecorderSigningSecretSchema.parse(value.secret)
      form.setFieldValue('secret', '')
      try {
        const created = await meetingRecorderApi.createConnection({ name })
        let secretSaved = true
        try {
          await meetingRecorderApi.setConnectionSecret(created.id, { secret: signingSecret })
        } catch {
          secretSaved = false
        }

        await queryClient.invalidateQueries({ queryKey: MEETING_RECORDER_CONNECTIONS_QUERY_KEY })
        closeDialog()
        if (secretSaved) toast.success(t`Підключення створено`)
        else toast.error(t`Підключення створено, але signing secret не вдалося зберегти`)
      } catch {
        toast.error(t`Не вдалося створити підключення`)
      }
    },
  })
  const isCreating = useStore(form.store, (state) => state.isSubmitting)

  function closeDialog() {
    form.reset()
    onOpenChange(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isCreating) {
          closeDialog()
        } else if (nextOpen) {
          onOpenChange(true)
        }
      }}
    >
      <CrmDialogContent>
        <CrmDialogHeader>
          <DialogTitle>
            <Trans>Додати підключення</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              Створіть підключення та одразу задайте signing secret. Після збереження його не можна
              переглянути.
            </Trans>
          </DialogDescription>
        </CrmDialogHeader>
        <CrmDialogBody className="space-y-4 pb-4">
          <form.Field
            name="name"
            validators={{
              onSubmit: ({ value }) =>
                createMeetingRecorderConnectionSchema.safeParse({ name: value }).success
                  ? undefined
                  : t`Введіть назву підключення`,
            }}
          >
            {(field) => {
              const error = field.state.meta.errors[0]
              return (
                <div className="space-y-1.5">
                  <Label htmlFor="meeting-recorder-name">
                    <Trans>Назва</Trans>
                  </Label>
                  <Input
                    id="meeting-recorder-name"
                    value={field.state.value}
                    onChange={(event) => field.handleChange(event.target.value)}
                    aria-invalid={!!error}
                    aria-describedby={error ? 'meeting-recorder-name-error' : undefined}
                  />
                  {error && (
                    <p id="meeting-recorder-name-error" className="text-xs text-destructive">
                      {error}
                    </p>
                  )}
                </div>
              )
            }}
          </form.Field>
          <form.Field
            name="secret"
            validators={{
              onSubmit: ({ value }) =>
                meetingRecorderSigningSecretSchema.safeParse(value).success
                  ? undefined
                  : t`Signing secret має починатися з whsec_ і містити 24–64 байти Base64`,
            }}
          >
            {(field) => {
              const error = field.state.meta.errors[0]
              return (
                <div className="space-y-1.5">
                  <Label htmlFor="meeting-recorder-secret">
                    <Trans>Signing secret</Trans>
                  </Label>
                  <Input
                    id="meeting-recorder-secret"
                    type="password"
                    autoComplete="new-password"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    value={field.state.value}
                    onChange={(event) => field.handleChange(event.target.value)}
                    aria-invalid={!!error}
                    aria-describedby={error ? 'meeting-recorder-secret-error' : undefined}
                  />
                  {error && (
                    <p id="meeting-recorder-secret-error" className="text-xs text-destructive">
                      {error}
                    </p>
                  )}
                </div>
              )
            }}
          </form.Field>
        </CrmDialogBody>
        <CrmDialogFooter>
          <Button
            variant="outline"
            data-testid="cancel-button"
            onClick={closeDialog}
            disabled={isCreating}
          >
            <Trans>Скасувати</Trans>
          </Button>
          <Button onClick={() => void form.handleSubmit()} disabled={isCreating}>
            {isCreating ? t`Створення…` : t`Створити`}
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}

function RenameConnectionDialog({
  connection,
  onOpenChange,
}: {
  connection: MeetingRecorderConnectionDto | null
  onOpenChange: (connection: MeetingRecorderConnectionDto | null) => void
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const renameMutation = useOneAtATime(
    useMutation({
      mutationFn: ({ id, nextName }: { id: string; nextName: string }) =>
        meetingRecorderApi.updateConnection(id, { name: nextName }),
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: MEETING_RECORDER_CONNECTIONS_QUERY_KEY })
        onOpenChange(null)
        toast.success(t`Підключення перейменовано`)
      },
      onError: () => toast.error(t`Не вдалося перейменувати підключення`),
    }),
  )

  const form = useForm({
    // Stryker disable next-line StringLiteral: without a connection the dialog is closed, so nothing shows this text.
    defaultValues: { name: connection?.name ?? '' },
    onSubmit: ({ value }) => {
      // Stryker disable next-line ConditionalExpression: the save button is disabled without a connection, so this only narrows the type.
      if (!connection) return
      const { name } = createMeetingRecorderConnectionSchema.parse(value)
      renameMutation.mutate({ id: connection.id, nextName: name })
    },
  })

  // The dialog stays mounted, so every opened or closed connection starts from its own name.
  useEffect(() => {
    form.reset()
  }, [connection, form])

  return (
    <Dialog
      open={connection !== null}
      onOpenChange={(open) => {
        if (!open && !renameMutation.isPending) onOpenChange(null)
      }}
    >
      <CrmDialogContent>
        <CrmDialogHeader>
          <DialogTitle>
            <Trans>Перейменувати підключення</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>Назва використовується лише для розрізнення підключень у CRM.</Trans>
          </DialogDescription>
        </CrmDialogHeader>
        <CrmDialogBody className="space-y-1.5 pb-4">
          <form.Field
            name="name"
            validators={{
              onSubmit: ({ value }) =>
                createMeetingRecorderConnectionSchema.safeParse({ name: value }).success
                  ? undefined
                  : t`Введіть назву підключення`,
            }}
          >
            {(field) => {
              const error = field.state.meta.errors[0]
              return (
                <>
                  <Label htmlFor="meeting-recorder-rename">
                    <Trans>Назва</Trans>
                  </Label>
                  <Input
                    id="meeting-recorder-rename"
                    value={field.state.value}
                    onChange={(event) => field.handleChange(event.target.value)}
                    aria-invalid={!!error}
                    aria-describedby={error ? 'meeting-recorder-rename-error' : undefined}
                  />
                  {error && (
                    <p id="meeting-recorder-rename-error" className="text-xs text-destructive">
                      {error}
                    </p>
                  )}
                </>
              )
            }}
          </form.Field>
        </CrmDialogBody>
        <CrmDialogFooter>
          <Button
            variant="outline"
            data-testid="cancel-button"
            onClick={() => onOpenChange(null)}
            disabled={renameMutation.isPending}
          >
            <Trans>Скасувати</Trans>
          </Button>
          <Button
            disabled={renameMutation.isPending || !connection}
            onClick={() => void form.handleSubmit()}
          >
            {renameMutation.isPending ? t`Збереження…` : t`Зберегти`}
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}

function SecretConnectionDialog({
  connection,
  onOpenChange,
}: {
  connection: MeetingRecorderConnectionDto | null
  onOpenChange: (connection: MeetingRecorderConnectionDto | null) => void
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const form = useForm({
    defaultValues: { secret: '' },
    onSubmit: async ({ value }) => {
      // Stryker disable next-line ConditionalExpression: the save button is disabled without a connection, so this only narrows the type.
      if (!connection) return
      // As in the create dialog: the secret leaves the form before any I/O.
      const signingSecret = meetingRecorderSigningSecretSchema.parse(value.secret)
      form.setFieldValue('secret', '')
      try {
        await meetingRecorderApi.setConnectionSecret(connection.id, { secret: signingSecret })
        await queryClient.invalidateQueries({ queryKey: MEETING_RECORDER_CONNECTIONS_QUERY_KEY })
        closeDialog()
        toast.success(t`Signing secret оновлено`)
      } catch {
        toast.error(t`Не вдалося оновити signing secret`)
      }
    },
  })
  const isSaving = useStore(form.store, (state) => state.isSubmitting)

  function closeDialog() {
    form.reset()
    onOpenChange(null)
  }

  return (
    <Dialog
      open={connection !== null}
      onOpenChange={(open) => {
        if (!open && !isSaving) {
          closeDialog()
        }
      }}
    >
      <CrmDialogContent>
        <CrmDialogHeader>
          <DialogTitle>
            {connection?.secretSet ? t`Замінити signing secret` : t`Налаштувати signing secret`}
          </DialogTitle>
          <DialogDescription>
            <Trans>Після збереження signing secret більше не відображається в CRM.</Trans>
          </DialogDescription>
        </CrmDialogHeader>
        <CrmDialogBody className="space-y-1.5 pb-4">
          <form.Field
            name="secret"
            validators={{
              onSubmit: ({ value }) =>
                meetingRecorderSigningSecretSchema.safeParse(value).success
                  ? undefined
                  : t`Signing secret має починатися з whsec_ і містити 24–64 байти Base64`,
            }}
          >
            {(field) => {
              const error = field.state.meta.errors[0]
              return (
                <>
                  <Label htmlFor="meeting-recorder-replace-secret">
                    <Trans>Новий signing secret</Trans>
                  </Label>
                  <Input
                    id="meeting-recorder-replace-secret"
                    type="password"
                    autoComplete="new-password"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    value={field.state.value}
                    onChange={(event) => field.handleChange(event.target.value)}
                    aria-invalid={!!error}
                    aria-describedby={error ? 'meeting-recorder-replace-secret-error' : undefined}
                  />
                  {error && (
                    <p
                      id="meeting-recorder-replace-secret-error"
                      className="text-xs text-destructive"
                    >
                      {error}
                    </p>
                  )}
                </>
              )
            }}
          </form.Field>
        </CrmDialogBody>
        <CrmDialogFooter>
          <Button
            variant="outline"
            data-testid="cancel-button"
            onClick={closeDialog}
            disabled={isSaving}
          >
            <Trans>Скасувати</Trans>
          </Button>
          <Button disabled={isSaving || !connection} onClick={() => void form.handleSubmit()}>
            {isSaving ? t`Збереження…` : t`Зберегти`}
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
