import { useId, useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useLingui, Trans } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { HiredProjectDto, InterviewDto, ItDomain } from '@crm/shared'
import { IT_DOMAINS, kyivToday } from '@crm/shared'
import { api } from '@/lib/axios'
import { getApiErrorCode } from '@/lib/axios-utils'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { cn } from '@/lib/utils'
import { getInitialsBySpaceSplit } from '@/lib/initials'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ImageUploadField } from '@/components/ui/image-upload-field'
import { AmountCurrencyInput } from '@/components/ui/amount-currency-input'
import { nameError, rateError } from '../../projects/project-field-errors'

type UserOption = {
  id: string
  displayName: string
  email: string
  role: string
  avatarUrl: string | null
  avatarDocumentId: string | null
}

function UserChip({ user, onRemove }: { user: UserOption; onRemove: () => void }) {
  const { t } = useLingui()
  return (
    <div className="flex items-center gap-1.5 rounded-full border border-border bg-muted/40 pl-1 pr-1.5 py-0.5">
      <Avatar className="h-5 w-5 shrink-0">
        {user.avatarUrl && <AvatarImage src={user.avatarUrl} alt={user.displayName} />}
        <AvatarFallback className="text-[9px]">
          {getInitialsBySpaceSplit(user.displayName)}
        </AvatarFallback>
      </Avatar>
      <span className="text-xs font-medium">{user.displayName}</span>
      <button
        onClick={onRemove}
        aria-label={t`Прибрати: ${user.displayName}`}
        className="ml-0.5 inline-flex items-center justify-center text-muted-foreground hover:text-foreground"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  )
}

function MemberPicker({
  label,
  roles,
  allUsers,
  selected,
  onAdd,
  onRemove,
}: {
  label: string
  roles: string[]
  allUsers: UserOption[]
  selected: UserOption[]
  onAdd: (u: UserOption) => void
  onRemove: (id: string) => void
}) {
  const { t } = useLingui()
  const selectId = useId()
  const available = allUsers.filter(
    (u) => roles.includes(u.role) && !selected.some((s) => s.id === u.id),
  )

  return (
    <div className="space-y-1.5">
      <Label htmlFor={available.length > 0 ? selectId : undefined}>{label}</Label>
      <div className="flex flex-wrap gap-1.5 min-h-8">
        {selected.map((u) => (
          <UserChip key={u.id} user={u} onRemove={() => onRemove(u.id)} />
        ))}
      </div>
      {available.length > 0 && (
        <select
          id={selectId}
          className="w-full rounded-md border border-input-border bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring"
          value=""
          onChange={(e) => {
            const u = allUsers.find((u) => u.id === e.target.value)
            if (u) onAdd(u)
          }}
        >
          <option value="">{t`— додати —`}</option>
          {available.map((u) => (
            <option key={u.id} value={u.id}>
              {u.displayName}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

/**
 * QA-M-40: the hire dialog opens BEFORE the move. Save hands its values to `onHire`, which sends the
 * one move to HIRED that creates the project with them; Cancel moves and creates nothing.
 * CR-L-3: while the hire is in flight the dialog cannot be closed, so its answer has a place to land.
 */
export function CreateProjectFromHiredDialog({
  open,
  onClose,
  seniorName,
  companyName,
  domain,
  canAddMembers,
  onHire,
}: {
  open: boolean
  onClose: () => void
  seniorName: string
  companyName: string
  /** The domain noted on the card, the form's starting value. */
  domain: ItDomain | null
  /** false for a SENIOR: he may neither list users nor add project members. */
  canAddMembers: boolean
  /** Sends the move with `project`; resolves null when it failed (the caller has told the user). */
  onHire: (project: HiredProjectDto) => Promise<InterviewDto | null>
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()

  const [hrMembers, setHrMembers] = useState<UserOption[]>([])
  const [juniors, setJuniors] = useState<UserOption[]>([])

  const { data: allUsers = [] } = useQuery<UserOption[]>({
    queryKey: ['users'],
    queryFn: () => api.get<UserOption[]>('/users').then((r) => r.data),
    enabled: open && canAddMembers,
    staleTime: 5 * 60_000,
  })

  const [isPending, setIsPending] = useState(false)
  const inFlightRef = useRef(false)

  const form = useForm({
    defaultValues: {
      name: companyName,
      companyName,
      domain: domain ?? ('Other' as ItDomain),
      logoDocumentId: null as string | null,
      logoExternalUrl: null as string | null,
      rate: '',
      currency: 'USDT' as 'USDT' | 'USD' | 'EUR' | 'UAH',
      startDate: kyivToday(),
    },
    // Every save validates again: a message of the last save must not block this one.
    canSubmitWhenInvalid: true,
    onSubmitInvalid: () => {
      requestAnimationFrame(() => focusFirstInvalid(document.querySelector('[role="dialog"]')))
    },
    onSubmit: async ({ value }) => {
      // CR-L-4: a second Save in flight would send a second hire move (409). The ref, not the
      // state, because a double click lands before the pending render. Checked outside the try,
      // so a refused second call cannot release the first one's guard.
      if (inFlightRef.current) return
      inFlightRef.current = true
      setIsPending(true)
      try {
        const hired = await onHire({
          name: value.name.trim(),
          companyName: value.companyName.trim(),
          domain: value.domain,
          logoDocumentId: value.logoDocumentId,
          logoExternalUrl: value.logoExternalUrl,
          rate: Number(value.rate),
          currency: value.currency,
          startDate: new Date(value.startDate).toISOString(),
        })
        // A failed move moved and created nothing; the dialog stays open and Save is the same call.
        if (!hired) return

        const projectId = hired.createdProjectId ?? null
        if (projectId === null) {
          toast.error(
            t`Співбесіду переміщено в «Найнято», але проєкт не створено. Створіть його на сторінці «Проєкти».`,
          )
          onClose()
          return
        }

        // The card is hired now, so a refused member must not keep the dialog open: a second Save
        // would only move the card again. The seed already seats the senior's team HR.
        const membersToAdd = [...hrMembers, ...juniors]
        for (const member of membersToAdd) {
          try {
            await api.post(`/projects/${projectId}/members`, { userId: member.id })
          } catch (err) {
            if (getApiErrorCode(err) === 'ALREADY_ACTIVE_PROJECT_MEMBER') continue
            const memberName = member.displayName
            toast.error(
              t`Проєкт створено, але не вдалося додати до складу: ${memberName}. Спробуйте ще раз на сторінці проєкту.`,
            )
          }
        }

        await queryClient.invalidateQueries({ queryKey: ['projects'] })
        onClose()
      } finally {
        // Pending until the members are in and the dialog is closed, or until a refused hire
        // leaves it open for a retry.
        inFlightRef.current = false
        setIsPending(false)
      }
    },
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && !isPending) onClose()
      }}
    >
      <CrmDialogContent
        data-testid="create-project-from-hired-dialog"
        busy={isPending}
        // 44 px targets on touch widths, the shared close button included
        className="max-lg:[&_button]:min-h-11 max-lg:[&_button]:min-w-11 max-lg:[&_input]:min-h-11 max-lg:[&_select]:min-h-11"
      >
        <CrmDialogHeader className="max-lg:pr-14">
          <DialogTitle>
            <Trans>Створити проєкт — {seniorName}</Trans>
          </DialogTitle>
          <DialogDescription>
            <span className="sr-only">
              {canAddMembers ? (
                <Trans>Заповніть дані нового проєкту та доберіть склад.</Trans>
              ) : (
                <Trans>Заповніть дані нового проєкту.</Trans>
              )}{' '}
            </span>
            <Trans>Після збереження картка перейде на стадію «Найнято».</Trans>{' '}
            <Trans>
              Буде створено проєкт, який чекатиме на рішення сеньйора. Картку можна буде повернути
              на стадію «Оффер», але створений проєкт залишиться.
            </Trans>
          </DialogDescription>
        </CrmDialogHeader>
        <CrmDialogBody className="pb-2">
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label asChild>
                <span id="hired-create-project-logo-label">
                  <Trans>Логотип компанії</Trans>
                </span>
              </Label>
              <form.Subscribe selector={(s) => s.values}>
                {(values) => (
                  <ImageUploadField
                    labelledBy="hired-create-project-logo-label"
                    value={{
                      documentId: values.logoDocumentId,
                      externalUrl: values.logoExternalUrl,
                    }}
                    onChange={(v) => {
                      form.setFieldValue('logoDocumentId', v.documentId)
                      form.setFieldValue('logoExternalUrl', v.externalUrl)
                    }}
                    category="LOGO"
                    urlPlaceholder="https://example.com/logo.png"
                    testId="hired-create-project-logo"
                  />
                )}
              </form.Subscribe>
            </div>

            <form.Field
              name="name"
              validators={{
                onBlur: ({ value }) => nameError(value),
              }}
            >
              {(field) => {
                const err = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
                return (
                  <div className="space-y-1.5">
                    <Label
                      htmlFor="hired-create-project-name"
                      className={cn(err && 'text-destructive')}
                    >
                      <Trans>Назва проєкту</Trans>
                    </Label>
                    <Input
                      id="hired-create-project-name"
                      value={field.state.value as string}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                      aria-invalid={err ? true : undefined}
                      aria-describedby={err ? 'hired-create-project-name-error' : undefined}
                      placeholder="AI Platform v2"
                      className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                    />
                    {err && (
                      <p id="hired-create-project-name-error" className="text-xs text-destructive">
                        {err}
                      </p>
                    )}
                  </div>
                )
              }}
            </form.Field>

            <form.Field
              name="companyName"
              validators={{
                onBlur: ({ value }) => nameError(value),
              }}
            >
              {(field) => {
                const err = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
                return (
                  <div className="space-y-1.5">
                    <Label
                      htmlFor="hired-create-project-companyName"
                      className={cn(err && 'text-destructive')}
                    >
                      <Trans>Компанія</Trans>
                    </Label>
                    <Input
                      id="hired-create-project-companyName"
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                      aria-invalid={err ? true : undefined}
                      aria-describedby={err ? 'hired-create-project-companyName-error' : undefined}
                      placeholder="TechCorp AI"
                      className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                    />
                    {err && (
                      <p
                        id="hired-create-project-companyName-error"
                        className="text-xs text-destructive"
                      >
                        {err}
                      </p>
                    )}
                  </div>
                )
              }}
            </form.Field>

            <form.Field name="domain">
              {(field) => (
                <div className="space-y-1.5">
                  <Label htmlFor="hired-create-project-domain">
                    <Trans>Домен</Trans>
                  </Label>
                  <select
                    id="hired-create-project-domain"
                    className="w-full rounded-md border border-input-border bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring"
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value as ItDomain)}
                  >
                    {IT_DOMAINS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </form.Field>

            <form.Field name="rate" validators={{ onSubmit: ({ value }) => rateError(value) }}>
              {(field) => (
                <form.Subscribe selector={(s) => s.values.currency}>
                  {(currency) => (
                    <AmountCurrencyInput
                      amount={field.state.value}
                      currency={currency}
                      onAmountChange={field.handleChange}
                      onCurrencyChange={(v) => form.setFieldValue('currency', v)}
                      label={t`Ставка`}
                      placeholder="5000"
                      wholeNumber
                      error={field.state.meta.errors[0]}
                      errorTestId="hired-create-project-rate-error"
                    />
                  )}
                </form.Subscribe>
              )}
            </form.Field>

            <form.Field
              name="startDate"
              validators={{
                onSubmit: ({ value }) => (value ? undefined : t`Виберіть дату`),
              }}
            >
              {(field) => {
                const err = field.state.meta.errors[0]
                return (
                  <div className="space-y-1.5">
                    <Label
                      htmlFor="hired-create-project-startDate"
                      className={cn(err && 'text-destructive')}
                    >
                      <Trans>Дата початку</Trans>
                    </Label>
                    <Input
                      id="hired-create-project-startDate"
                      type="date"
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      aria-invalid={err ? true : undefined}
                      aria-describedby={err ? 'hired-create-project-startDate-error' : undefined}
                      className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                    />
                    {err && (
                      <p
                        id="hired-create-project-startDate-error"
                        className="text-xs text-destructive"
                      >
                        {err}
                      </p>
                    )}
                  </div>
                )
              }}
            </form.Field>

            {canAddMembers && (
              <div className="border-t border-border pt-3 space-y-3">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  <Trans>Склад</Trans>
                </p>

                <MemberPicker
                  label="HR"
                  roles={['HR']}
                  allUsers={allUsers}
                  selected={hrMembers}
                  onAdd={(u) => setHrMembers((prev) => [...prev, u])}
                  onRemove={(id) => setHrMembers((prev) => prev.filter((u) => u.id !== id))}
                />

                <MemberPicker
                  label={t`Джуніор`}
                  roles={['JUNIOR']}
                  allUsers={allUsers}
                  selected={juniors}
                  onAdd={(u) => setJuniors((prev) => [...prev, u])}
                  onRemove={(id) => setJuniors((prev) => prev.filter((u) => u.id !== id))}
                />
              </div>
            )}

            <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <span className="text-xs text-muted-foreground">{t`Сеньйор:`}</span>
              <Badge variant="senior" className="text-xs">
                {seniorName}
              </Badge>
            </div>
          </div>
        </CrmDialogBody>
        <CrmDialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isPending}>
            <Trans>Скасувати</Trans>
          </Button>
          <Button onClick={() => void form.handleSubmit()} disabled={isPending}>
            {isPending ? t`Створення…` : t`Створити проєкт`}
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
