/**
 * ProjectCredentialsSection — work-account passwords for a project.
 *
 * RBAC (server-enforced; component hides itself on 403):
 *   View + reveal: ADMIN, HR of the senior's team, active JUNIOR member.
 *   Edit (add/edit/delete): ADMIN, HR (prop `canEdit`). JUNIOR → reveal only.
 *   SENIOR / DROP → 403 → section hidden.
 *
 * SECURITY: the list NEVER contains plaintext. Reveal fetches plaintext on
 * demand and keeps it in LOCAL row state only (never in the query cache). The
 * revealed value auto-hides after 30s via a CSS timer bar.
 */
import { forwardRef, useEffect, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { Check, Copy, ExternalLink, Eye, EyeOff, Loader2, Pencil, Plus, Trash2 } from 'lucide-react'
import { useForm } from '@tanstack/react-form'
import { createCredentialSchema, type ProjectCredential } from '@crm/shared'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { PendingButton } from '@/routes/_authenticated/projects/components/PendingButton'
import { ProjectConfirm } from '@/routes/_authenticated/projects/components/ProjectConfirm'
import { Section } from '@/routes/_authenticated/projects/components/Section'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  useCreateCredential,
  useCredentials,
  useDeleteCredential,
  useRevealCredential,
  useUpdateCredential,
} from '@/hooks/use-credentials'
import { getAxiosStatus } from '@/lib/axios-utils'
import { useChangeGuard } from '@/hooks/use-press-guard'
import { snackbar } from '@/lib/undo-toast'
import { OfflineWriteError } from '@/lib/write-errors'
import { cn } from '@/lib/utils'
import { stripProtocol } from '@/lib/strip-protocol'
import { BlockFailure } from './BlockFailure'

interface ProjectCredentialsSectionProps {
  /** UUID проекта */
  projectId: string
  /**
   * Controls edit/delete button visibility (per-row ✏/🗑).
   * JUNIOR → false (reveal/copy only). ADMIN/HR → true.
   */
  canEdit: boolean
  /**
   * Controls the «+ Добавить» button independently of canEdit (task §6 round 2).
   * JUNIOR on their own project → true (create allowed, edit/delete not).
   * Defaults to `canEdit` for backwards compatibility (ADMIN/HR inherit).
   */
  canAdd?: boolean
  /**
   * Render credentials in a 2-column grid when >= 2 items (junior hub full-width).
   * Scoped to junior hub only — default false to avoid changing ADMIN/HR profile view.
   * task-junior-ut-round3 §2.5
   */
  twoColumn?: boolean
}

// Threshold (§9.2): wrap the list in a ScrollArea once it grows past this many rows.
const SCROLL_THRESHOLD = 8

export function ProjectCredentialsSection({
  projectId,
  canEdit,
  canAdd,
  twoColumn = false,
}: ProjectCredentialsSectionProps) {
  const { t } = useLingui()
  // «+ Додати» shows for editors (ADMIN/HR) and for JUNIOR with explicit canAdd.
  const showAddButton = canEdit || (canAdd ?? false)
  const query = useCredentials(projectId)
  const { data: credentials } = query
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ProjectCredential | null>(null)

  // 403 → hook returns null (data === null) → hide the section entirely.
  if (credentials === null) return null
  // Any other failure says so to those who work with the list; it stays hidden for everyone else.
  const failed = credentials === undefined && (query.errorUpdateCount > 0 || query.isPaused)
  if (failed && !showAddButton) return null

  const retry = { busy: query.isFetching, onRetry: () => void query.refetch() }

  const openAdd = () => {
    setEditing(null)
    setDialogOpen(true)
  }

  const openEdit = (cred: ProjectCredential) => {
    setEditing(cred)
    setDialogOpen(true)
  }

  return (
    <Section
      testId="credentials-section"
      title={t`Паролі проєкту`}
      action={
        showAddButton && !failed ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={openAdd}
            data-testid="credentials-add-btn"
            title={t`Додати акаунт проєкту`}
            className="h-11 gap-1.5 text-[13px] lg:pointer-fine:h-8"
          >
            <Plus className="h-3 w-3" />
            {t`Додати`}
          </Button>
        ) : null
      }
    >
      <div className="border-t border-border/60 py-2">
        {credentials !== undefined && query.isError ? (
          <BlockFailure testId="credentials-stale" {...retry}>
            {t`Не вдалося оновити паролі. Показано завантажені раніше.`}
          </BlockFailure>
        ) : null}
        {failed ? (
          <BlockFailure testId="credentials-error" {...retry}>
            {t`Не вдалося завантажити паролі проєкту.`}
          </BlockFailure>
        ) : credentials === undefined ? (
          <div className="space-y-2">
            <Skeleton className="h-12 w-full rounded-md" />
            <Skeleton className="h-12 w-full rounded-md" />
          </div>
        ) : credentials.length === 0 ? (
          <p className="text-[15px] leading-5 text-muted-foreground">{t`Немає збережених паролів`}</p>
        ) : (
          <CredentialList
            credentials={credentials}
            projectId={projectId}
            canEdit={canEdit}
            onEdit={openEdit}
            twoColumn={twoColumn}
          />
        )}
      </div>

      {/* Unmount CredentialDialog when closed so form state resets on every open.
          Security: plaintext never lingers between sessions (task-junior-ut-round3 §4). */}
      {dialogOpen && (
        <CredentialDialog
          projectId={projectId}
          editing={editing}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
        />
      )}
    </Section>
  )
}

// ── List ──────────────────────────────────────────────────────────────────

function CredentialList({
  credentials,
  projectId,
  canEdit,
  onEdit,
  twoColumn,
}: {
  credentials: ProjectCredential[]
  projectId: string
  canEdit: boolean
  onEdit: (cred: ProjectCredential) => void
  twoColumn?: boolean
}) {
  // Two-column grid for >= 2 items when twoColumn prop is set (junior hub full-width).
  // Single item → 1-col (avoids rogue right-side gap on full-width strip).
  const useTwoCol = twoColumn && credentials.length >= 2
  // A deleted row leaves, and the next one comes under the finger.
  const guard = useChangeGuard(credentials.map((cred) => cred.id).join())

  const rows = (
    <TooltipProvider delayDuration={300}>
      <ul
        {...guard}
        className={cn(useTwoCol ? 'grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1' : 'space-y-1')}
        data-testid="credentials-list"
      >
        {credentials.map((cred, i) => (
          <li key={cred.id}>
            {!useTwoCol && i > 0 && <Separator className="my-1" />}
            <CredentialRow
              credential={cred}
              projectId={projectId}
              canEdit={canEdit}
              onEdit={onEdit}
            />
          </li>
        ))}
      </ul>
    </TooltipProvider>
  )

  if (credentials.length > SCROLL_THRESHOLD) {
    return <ScrollArea className="max-h-[480px] pr-3">{rows}</ScrollArea>
  }
  return rows
}

// ── Row (owns reveal/copy/delete state per credential) ──────────────────────

function CredentialRow({
  credential,
  projectId,
  canEdit,
  onEdit,
}: {
  credential: ProjectCredential
  projectId: string
  canEdit: boolean
  onEdit: (cred: ProjectCredential) => void
}) {
  const { t } = useLingui()
  const reveal = useRevealCredential(projectId)
  const del = useDeleteCredential(projectId)

  // Plaintext lives ONLY here (component state) — never in the query cache.
  const [plaintext, setPlaintext] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  // 429 cooldown — disable reveal for N seconds (§9.3).
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null)
  // The clock lives in state: a render-time Date.now() is not a compiler memo dependency.
  // Set from the clock when a cooldown starts; unread while there is none.
  const [now, setNow] = useState(0)

  // Tick every second while in cooldown so the disabled countdown updates.
  useEffect(() => {
    if (cooldownUntil === null) return
    const id = window.setInterval(() => {
      const tick = Date.now()
      setNow(tick)
      if (tick >= cooldownUntil) setCooldownUntil(null)
    }, 1000)
    return () => window.clearInterval(id)
  }, [cooldownUntil])

  // Reset the "Copied" icon after 2s.
  useEffect(() => {
    if (!copied) return
    const id = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(id)
  }, [copied])

  // No cooldown: (0 - now) is never positive, so this is 0.
  const cooldownSeconds = Math.max(0, Math.ceil(((cooldownUntil ?? 0) - now) / 1000))
  const revealDisabled = reveal.isPending || cooldownSeconds > 0

  const handleToggleReveal = async () => {
    // Second click while shown → hide.
    if (plaintext !== null) {
      setPlaintext(null)
      return
    }
    setError(null)
    try {
      const password = await reveal.mutateAsync(credential.id)
      setPlaintext(password)
    } catch (err: unknown) {
      const status = getAxiosStatus(err)
      if (status === 403) {
        // COPY-M-proj-13: причина + що робити далі, а не тупик без наступного кроку.
        setError(t`Немає доступу до цього пароля. Зверніться до адміністратора.`)
      } else if (status === 429) {
        setError(t`Занадто багато запитів. Спробуйте через хвилину.`)
        const at = Date.now()
        setNow(at)
        setCooldownUntil(at + 60_000)
      } else if (err instanceof OfflineWriteError) {
        setError(t`Немає з’єднання. Паролі зараз недоступні.`)
      } else {
        setError(t`Не вдалося отримати пароль. Спробуйте ще раз.`)
      }
    }
  }

  const handleCopy = async () => {
    if (plaintext === null) return
    try {
      await navigator.clipboard.writeText(plaintext)
      setCopied(true)
      snackbar({ message: msg`Пароль скопійовано` })
    } catch {
      // No permission, or no clipboard outside a secure context: the password stays on the screen.
      setError(t`Не вдалося скопіювати. Скопіюйте вручну.`)
    }
  }

  const handleAutoHide = () => {
    // CSS timer finished (30s) → clear plaintext (§7 / §9.5).
    setPlaintext(null)
  }

  const revealed = plaintext !== null

  return (
    <div className="py-1.5" data-testid={`credentials-item-${credential.id}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 wrap-anywhere">
          <p
            className="text-[15px] font-medium leading-5"
            data-testid={`credentials-label-${credential.id}`}
          >
            {credential.label}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] leading-[18px] text-muted-foreground">
            {credential.login && <span className="min-w-0">{credential.login}</span>}
            {credential.url && (
              <a
                href={credential.url}
                target="_blank"
                rel="noopener noreferrer"
                className="relative inline-flex min-w-0 items-center gap-1 transition-colors after:absolute after:-inset-y-3.5 after:inset-x-0 hover:text-foreground"
              >
                <span className="min-w-0">{stripProtocol(credential.url)}</span>
                <ExternalLink className="h-3 w-3 shrink-0" />
              </a>
            )}
          </div>
        </div>
        {canEdit && (
          <div className="flex shrink-0 items-center gap-0.5">
            <IconButton
              testId={`credentials-edit-btn-${credential.id}`}
              label={t`Редагувати`}
              onClick={() => onEdit(credential)}
            >
              <Pencil className="h-4 w-4" />
            </IconButton>
            <IconButton
              testId={`credentials-delete-btn-${credential.id}`}
              label={t`Видалити`}
              onClick={() => setConfirmOpen(true)}
            >
              <Trash2 className="h-4 w-4" />
            </IconButton>
          </div>
        )}
      </div>

      {/* One line of a fixed height for the mask, the password and the wait: the row never jumps. */}
      <div className="flex items-center gap-0.5">
        <div className="relative flex h-11 min-w-0 flex-1 items-center overflow-hidden lg:pointer-fine:h-7">
          {revealed ? (
            <>
              <span
                className="select-text overflow-x-auto whitespace-nowrap font-mono text-sm font-medium tabular-nums tracking-[0.12em]"
                data-testid={`credentials-password-display-${credential.id}`}
              >
                {plaintext}
              </span>
              <span
                className="credentials-timer-bar absolute inset-x-0 bottom-0 h-0.5 bg-primary/60"
                data-testid={`credentials-timer-bar-${credential.id}`}
                onAnimationEnd={handleAutoHide}
              />
            </>
          ) : cooldownSeconds > 0 ? (
            <span className="text-[13px] tabular-nums text-muted-foreground">
              {t`Доступно через ${cooldownSeconds} с`}
            </span>
          ) : (
            // Static mask: never carries the password, not even its length.
            <span aria-hidden className="font-mono text-sm tracking-widest text-muted-foreground">
              ••••••••
            </span>
          )}
        </div>
        {revealed && (
          <IconButton
            testId={`credentials-copy-btn-${credential.id}`}
            label={copied ? t`Скопійовано` : t`Копіювати пароль`}
            onClick={() => void handleCopy()}
          >
            {copied ? <Check className="h-4 w-4 text-primary" /> : <Copy className="h-4 w-4" />}
          </IconButton>
        )}
        <IconButton
          testId={`credentials-reveal-btn-${credential.id}`}
          label={revealed ? t`Приховати пароль` : t`Показати пароль`}
          ariaPressed={revealed}
          disabled={revealDisabled}
          onClick={() => void handleToggleReveal()}
        >
          {reveal.isPending ? (
            <Loader2 className="h-4 w-4 motion-safe:animate-spin" />
          ) : revealed ? (
            <EyeOff className="h-4 w-4" />
          ) : (
            <Eye className="h-4 w-4" />
          )}
        </IconButton>
      </div>

      {/* Inline error (403 / 429 / network) */}
      {error && (
        <p
          className="text-xs text-destructive mt-1"
          data-testid={`credentials-error-${credential.id}`}
        >
          {error}
        </p>
      )}

      <ProjectConfirm
        open={confirmOpen}
        title={t`Видалити акаунт?`}
        description={t`Запис «${credential.label}» буде видалено безповоротно.`}
        act={t`Видалити`}
        destructive
        pending={del.isPending}
        testId="credentials-delete-confirm"
        onBack={() => setConfirmOpen(false)}
        onAct={() => del.mutate(credential.id, { onSuccess: () => setConfirmOpen(false) })}
      />
    </div>
  )
}

// ── Add / Edit dialog ───────────────────────────────────────────────────────

function CredentialDialog({
  projectId,
  editing,
  open,
  onOpenChange,
}: {
  projectId: string
  editing: ProjectCredential | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useLingui()
  const create = useCreateCredential(projectId)
  const update = useUpdateCredential(projectId)
  const [showPassword, setShowPassword] = useState(false)
  const isEdit = editing !== null

  const form = useForm({
    defaultValues: {
      label: editing?.label ?? '',
      login: editing?.login ?? '',
      password: '',
      url: editing?.url ?? '',
      notes: editing?.notes ?? '',
    },
    onSubmit: async ({ value }) => {
      if (isEdit) {
        await update.mutateAsync({
          id: editing.id,
          data: {
            label: value.label,
            login: value.login || null,
            // Empty password → backend keeps the stored one.
            ...(value.password ? { password: value.password } : {}),
            url: value.url || null,
            notes: value.notes || null,
          },
        })
      } else {
        const dto = createCredentialSchema.parse({
          label: value.label,
          login: value.login || null,
          password: value.password,
          url: value.url || null,
          notes: value.notes || null,
        })
        await create.mutateAsync(dto)
      }
      onOpenChange(false)
    },
  })

  const pending = create.isPending || update.isPending

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="credentials-dialog">
        <DialogHeader>
          <DialogTitle>{isEdit ? t`Редагувати акаунт` : t`Додати акаунт`}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation()
            // Enter in a field gets here past the busy button.
            if (!pending) void form.handleSubmit()
          }}
          className="space-y-4 max-lg:[&_:is(button,input)]:min-h-11"
        >
          <form.Field name="label">
            {(field) => (
              <div className="space-y-1">
                <Label htmlFor="credentials-label">{t`Назва *`}</Label>
                <Input
                  id="credentials-label"
                  data-testid="credentials-input-label"
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder="GitHub, Jira, Slack..."
                />
              </div>
            )}
          </form.Field>

          <form.Field name="login">
            {(field) => (
              <div className="space-y-1">
                <Label htmlFor="credentials-login">{t`Логін`}</Label>
                <Input
                  id="credentials-login"
                  data-testid="credentials-input-login"
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder="john.doe@company.com"
                  autoCapitalize="off"
                  autoCorrect="off"
                />
              </div>
            )}
          </form.Field>

          <form.Field name="password">
            {(field) => (
              <div className="space-y-1">
                <Label htmlFor="credentials-password">
                  {isEdit ? t`Новий пароль` : t`Пароль *`}
                </Label>
                <div className="relative">
                  <Input
                    id="credentials-password"
                    data-testid="credentials-input-password"
                    type={showPassword ? 'text' : 'password'}
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder={isEdit ? t`Залиште порожнім, щоб не змінювати` : t`Пароль акаунта`}
                    className="pr-11"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? t`Приховати пароль` : t`Показати пароль`}
                    className="absolute right-0 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:size-9"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            )}
          </form.Field>

          <form.Field name="url">
            {(field) => (
              <div className="space-y-1">
                <Label htmlFor="credentials-url">URL</Label>
                <Input
                  id="credentials-url"
                  data-testid="credentials-input-url"
                  type="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder="https://github.com"
                />
              </div>
            )}
          </form.Field>

          <form.Field name="notes">
            {(field) => (
              <div className="space-y-1">
                <Label htmlFor="credentials-notes">{t`Примітки`}</Label>
                <Textarea
                  id="credentials-notes"
                  data-testid="credentials-input-notes"
                  rows={3}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder={t`Додаткова інформація`}
                />
              </div>
            )}
          </form.Field>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t`Скасувати`}
            </Button>
            <PendingButton type="submit" pending={pending} data-testid="credentials-dialog-submit">
              {t`Зберегти`}
            </PendingButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ── Shared icon-button with tooltip ─────────────────────────────────────────

const IconButton = forwardRef<
  HTMLButtonElement,
  {
    testId: string
    label: string
    ariaPressed?: boolean | undefined
    disabled?: boolean | undefined
    onClick: () => void
    children: React.ReactNode
  }
>(function IconButton({ testId, label, ariaPressed, disabled, onClick, children }, ref) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant="ghost"
          size="sm"
          className="size-11 p-1.5 lg:pointer-fine:size-7 text-muted-foreground hover:text-foreground aria-disabled:pointer-events-none aria-disabled:opacity-50"
          aria-label={label}
          aria-pressed={ariaPressed}
          // Not `disabled`: a browser drops the focus of a disabled button to <body>.
          aria-disabled={disabled || undefined}
          data-testid={testId}
          onClick={disabled ? undefined : onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
})
