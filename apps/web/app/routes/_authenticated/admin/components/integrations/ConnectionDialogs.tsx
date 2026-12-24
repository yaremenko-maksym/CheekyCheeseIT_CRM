import type { ReactNode } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import {
  createMeetingRecorderConnectionSchema,
  meetingRecorderSigningSecretSchema,
  type MeetingRecorderConnectionDto,
} from '@crm/shared'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { BusyButton } from '@/components/ui/busy-button'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useOfflineRefusal } from '@/hooks/use-offline-refusal'
import { meetingRecorderApi } from '@/lib/meeting-recorder-api'
import { CopyField } from './CopyField'
import {
  useConnectionFailure,
  useRefreshConnections,
  useResetPairing,
  useUpdateConnection,
} from './use-connection-writes'

// Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class
const SURFACE =
  'rounded-xl bg-card max-sm:top-auto max-sm:bottom-[var(--modal-bottom)] max-sm:translate-y-0 max-sm:rounded-b-none max-sm:p-4 sm:max-w-[440px]'
// Stryker disable next-line StringLiteral: a size, which only a browser can measure
const CONTROL = 'h-11 lg:pointer-fine:h-9'

interface Shown {
  open: boolean
  onClose: () => void
}

/** Two equal halves; on a phone one under the other, the action first. */
function Actions({
  busy,
  label,
  danger = false,
  onRun,
  onCancel,
}: {
  busy: boolean
  label: string
  danger?: boolean
  onRun: () => void
  onCancel: () => void
}) {
  const phone = useDeviceClass() === 'mobile'
  const act = (
    <BusyButton key="act" busy={busy} variant={danger ? 'destructive' : 'default'} onClick={onRun}>
      {label}
    </BusyButton>
  )
  const cancel = (
    <Button
      key="cancel"
      type="button"
      variant="secondary"
      className={CONTROL}
      data-testid="cancel-button"
      disabled={busy}
      onClick={onCancel}
    >
      <Trans>Скасувати</Trans>
    </Button>
  )
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {phone ? [act, cancel] : [cancel, act]}
      <span role="status" className="sr-only">
        {busy ? <Trans>Зберігаємо</Trans> : null}
      </span>
    </div>
  )
}

function FormDialog({
  open,
  title,
  text,
  busy,
  action,
  onRun,
  onClose,
  children,
}: Shown & {
  title: string
  text: ReactNode
  busy: boolean
  action: string
  onRun: () => void
  children: ReactNode
}) {
  return (
    <Dialog open={open} onOpenChange={() => !busy && onClose()}>
      <DialogContent showCloseButton={false} className={SURFACE}>
        <DialogHeader className="text-left">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{text}</DialogDescription>
        </DialogHeader>
        {/* Not a <form>: a browser would offer to keep the secret as a password. */}
        {children}
        <Actions busy={busy} label={action} onRun={onRun} onCancel={onClose} />
      </DialogContent>
    </Dialog>
  )
}

/** The library lets a second press in while the first one is being checked. */
function submitOnce(form: { state: { isSubmitting: boolean }; handleSubmit: () => Promise<void> }) {
  if (!form.state.isSubmitting) void form.handleSubmit()
}

const errorProps = (id: string, error: unknown) => ({
  'aria-invalid': !!error,
  'aria-describedby': error ? `${id}-error` : undefined,
})

function FieldRow({
  id,
  label,
  error,
  children,
}: {
  id: string
  label: ReactNode
  error: ReactNode
  children: ReactNode
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="text-[13px] font-normal text-muted-foreground">
        {label}
      </Label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-[13px] leading-[18px] text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function useRules() {
  const { t } = useLingui()
  return {
    name: ({ value }: { value: string }) =>
      createMeetingRecorderConnectionSchema.safeParse({ name: value }).success
        ? undefined
        : t`Введіть назву підключення`,
    secret: ({ value }: { value: string }) =>
      meetingRecorderSigningSecretSchema.safeParse(value).success
        ? undefined
        : t`Секрет має починатися з whsec_ і містити 24–64 байти Base64`,
  }
}

export function CreateDialog({ open, onClose }: Shown) {
  const { t } = useLingui()
  const rules = useRules()
  const refusedOffline = useOfflineRefusal()
  const refresh = useRefreshConnections()
  const failed = useConnectionFailure()
  const form = useForm({
    defaultValues: { name: '', secret: '' },
    onSubmit: async ({ value }) => {
      if (refusedOffline()) return
      const { name } = createMeetingRecorderConnectionSchema.parse({ name: value.name })
      // The secret leaves the form before anything is sent, and stays out of the mutation cache.
      const secret = meetingRecorderSigningSecretSchema.parse(value.secret)
      form.setFieldValue('secret', '')
      let id: string
      try {
        id = (await meetingRecorderApi.createConnection({ name })).id
      } catch (error) {
        const lost = failed(
          error,
          t`Не вдалося створити підключення`,
          t`Невідомо, чи підключення створено. Перевірте список, перш ніж додавати ще раз`,
        )
        if (lost) onClose()
        return
      }
      try {
        await meetingRecorderApi.setConnectionSecret(id, { secret })
        toast.success(t`Підключення створено`)
      } catch (error) {
        failed(
          error,
          t`Підключення створено, але секрет не вдалося зберегти`,
          t`Підключення створено. Невідомо, чи збережено секрет: перевірте його у списку`,
        )
      }
      await refresh()
      onClose()
    },
  })
  const busy = useStore(form.store, (state) => state.isSubmitting)
  // The form outlives its dialog: a typed secret must not.
  const close = () => {
    form.reset()
    onClose()
  }

  return (
    <FormDialog
      open={open}
      title={t`Додати підключення`}
      text={
        <Trans>
          Створіть підключення та одразу задайте signing secret. Після збереження його не можна
          переглянути.
        </Trans>
      }
      busy={busy}
      action={t`Створити`}
      onRun={() => submitOnce(form)}
      onClose={close}
    >
      <form.Field name="name" validators={{ onSubmit: rules.name }}>
        {(field) => (
          <FieldRow
            id="meeting-recorder-name"
            label={<Trans>Назва</Trans>}
            error={field.state.meta.errors[0]}
          >
            <Input
              id="meeting-recorder-name"
              className={CONTROL}
              readOnly={busy}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              {...errorProps('meeting-recorder-name', field.state.meta.errors[0])}
            />
          </FieldRow>
        )}
      </form.Field>
      <form.Field name="secret" validators={{ onSubmit: rules.secret }}>
        {(field) => (
          <FieldRow
            id="meeting-recorder-secret"
            label={<Trans>Signing secret</Trans>}
            error={field.state.meta.errors[0]}
          >
            <Input
              id="meeting-recorder-secret"
              type="password"
              autoComplete="new-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className={CONTROL}
              readOnly={busy}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              {...errorProps('meeting-recorder-secret', field.state.meta.errors[0])}
            />
          </FieldRow>
        )}
      </form.Field>
    </FormDialog>
  )
}

type OfConnection = Shown & { connection: MeetingRecorderConnectionDto }

export function RenameDialog({ open, onClose, connection }: OfConnection) {
  const { t } = useLingui()
  const rules = useRules()
  const refusedOffline = useOfflineRefusal()
  const failed = useConnectionFailure()
  const rename = useUpdateConnection()
  const form = useForm({
    defaultValues: { name: connection.name },
    onSubmit: ({ value }) => {
      if (refusedOffline()) return
      const { name } = createMeetingRecorderConnectionSchema.parse(value)
      rename.mutate(
        { id: connection.id, name },
        {
          onSuccess: () => {
            toast.success(t`Підключення перейменовано`)
            onClose()
          },
          onError: (error) => {
            if (failed(error, t`Не вдалося перейменувати підключення`)) onClose()
          },
        },
      )
    },
  })

  return (
    <FormDialog
      open={open}
      title={t`Перейменувати підключення`}
      text={<Trans>Назва використовується лише для розрізнення підключень у CRM.</Trans>}
      busy={rename.isPending}
      action={t`Зберегти`}
      onRun={() => submitOnce(form)}
      onClose={onClose}
    >
      <form.Field name="name" validators={{ onSubmit: rules.name }}>
        {(field) => (
          <FieldRow
            id="meeting-recorder-rename"
            label={<Trans>Назва</Trans>}
            error={field.state.meta.errors[0]}
          >
            <Input
              id="meeting-recorder-rename"
              className={CONTROL}
              readOnly={rename.isPending}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              {...errorProps('meeting-recorder-rename', field.state.meta.errors[0])}
            />
          </FieldRow>
        )}
      </form.Field>
    </FormDialog>
  )
}

export function SecretDialog({ open, onClose, connection }: OfConnection) {
  const { t } = useLingui()
  const rules = useRules()
  const refusedOffline = useOfflineRefusal()
  const refresh = useRefreshConnections()
  const failed = useConnectionFailure()
  const form = useForm({
    defaultValues: { secret: '' },
    onSubmit: async ({ value }) => {
      if (refusedOffline()) return
      // As in the create dialog: the secret leaves the form before anything is sent.
      const secret = meetingRecorderSigningSecretSchema.parse(value.secret)
      form.setFieldValue('secret', '')
      try {
        await meetingRecorderApi.setConnectionSecret(connection.id, { secret })
        await refresh()
        toast.success(t`Signing secret оновлено`)
        onClose()
      } catch (error) {
        if (failed(error, t`Не вдалося оновити signing secret`)) onClose()
      }
    },
  })
  const busy = useStore(form.store, (state) => state.isSubmitting)
  // The form outlives its dialog: a typed secret must not.
  const close = () => {
    form.reset()
    onClose()
  }

  return (
    <FormDialog
      open={open}
      title={connection.secretSet ? t`Замінити signing secret` : t`Налаштувати signing secret`}
      text={<Trans>Після збереження значення секрету більше не відображається в CRM.</Trans>}
      busy={busy}
      action={t`Зберегти`}
      onRun={() => submitOnce(form)}
      onClose={close}
    >
      <form.Field name="secret" validators={{ onSubmit: rules.secret }}>
        {(field) => (
          <FieldRow
            id="meeting-recorder-replace-secret"
            label={<Trans>Новий signing secret</Trans>}
            error={field.state.meta.errors[0]}
          >
            <Input
              id="meeting-recorder-replace-secret"
              type="password"
              autoComplete="new-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className={CONTROL}
              readOnly={busy}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              {...errorProps('meeting-recorder-replace-secret', field.state.meta.errors[0])}
            />
          </FieldRow>
        )}
      </form.Field>
    </FormDialog>
  )
}

function Question({
  open,
  title,
  text,
  busy,
  action,
  onRun,
  onClose,
}: Shown & {
  title: ReactNode
  text: ReactNode
  busy: boolean
  action: string
  onRun: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={() => !busy && onClose()}>
      <AlertDialogContent className={SURFACE}>
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <Actions danger busy={busy} label={action} onRun={onRun} onCancel={onClose} />
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function ResetQuestion({ open, onClose, connection }: OfConnection) {
  const { t } = useLingui()
  const refusedOffline = useOfflineRefusal()
  const failed = useConnectionFailure()
  const reset = useResetPairing()

  function run() {
    if (refusedOffline()) return
    reset.mutate(connection.id, {
      onSuccess: () => {
        toast.success(t`Прив’язку скинуто. Налаштуйте новий секрет.`)
        onClose()
      },
      onError: (error) => {
        if (failed(error, t`Не вдалося скинути прив’язку`)) onClose()
      },
    })
  }

  return (
    <Question
      open={open}
      title={<Trans>Скинути прив’язку?</Trans>}
      text={
        <Trans>
          Закріплену ідентичність рекордера буде очищено. Перед підключенням нового джерела потрібно
          буде налаштувати новий signing secret.
        </Trans>
      }
      busy={reset.isPending}
      action={t`Скинути прив’язку`}
      onRun={run}
      onClose={onClose}
    />
  )
}

export function ReplaceTokenQuestion({
  open,
  onClose,
  busy,
  onRun,
}: Shown & { busy: boolean; onRun: () => void }) {
  const { t } = useLingui()
  return (
    <Question
      open={open}
      title={<Trans>Замінити media token?</Trans>}
      text={
        <Trans>
          Поточний token розширення буде відкликано одразу. Активні або повторні запити на
          завантаження медіа з ним перестануть проходити, доки новий token не буде збережено в
          розширенні.
        </Trans>
      }
      busy={busy}
      action={t`Замінити token`}
      onRun={onRun}
      onClose={onClose}
    />
  )
}

/** The only place that draws the token; closing it drops the only copy the page has. */
export function TokenDialog({
  issued,
  onClose,
}: {
  issued: { name: string; token: string } | null
  onClose: () => void
}) {
  const { t } = useLingui()
  return (
    <Dialog open={issued !== null} onOpenChange={onClose}>
      <DialogContent showCloseButton={false} className={SURFACE}>
        <DialogHeader className="text-left">
          <DialogTitle>
            <Trans>Media token для Meeting Recorder</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              Цей token показується лише один раз. Скопіюйте його в налаштування CRM destination у
              розширенні. Після заміни попередній token одразу перестає працювати.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        {issued ? (
          <div className="grid gap-2">
            <p className="text-[15px] leading-5 font-medium [overflow-wrap:anywhere]">
              {issued.name}
            </p>
            <CopyField
              value={issued.token}
              label={t`Скопіювати media token`}
              failure={t`Не вдалося скопіювати media token`}
            />
          </div>
        ) : null}
        <Button
          type="button"
          className="h-11 sm:justify-self-end lg:pointer-fine:h-9"
          onClick={onClose}
        >
          <Trans>Готово</Trans>
        </Button>
      </DialogContent>
    </Dialog>
  )
}
