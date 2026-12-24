import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { Sparkles, Users } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { TeamDto, TeamMode, UserProfileDto } from '@crm/shared'
import { rejoinTeamSchema } from '@crm/shared'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { getApiErrorMessage, translateZodCode, translateZodIssue } from '@/lib/axios-utils'
import { mayStillRun } from '@/lib/user-writes'
import { isUnknownOutcome } from './user-dialog/useUserDialogMutations'
import { useSectionSave } from '@/components/user-profile/SectionEditPanel'
import { isStillSignedInAs, useAuth } from '@/context/auth'
import { Button } from '@/components/ui/button'
import {
  CrmDialogBody,
  CrmDialogContent,
  CrmDialogFooter,
  CrmDialogHeader,
  Dialog,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Field } from './section'
import { HrChipsField } from './HrChipsField'
import { PendingLabel } from '@/components/users/PendingLabel'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { api } from '@/lib/axios'
import { cn } from '@/lib/utils'

/**
 * Drop role - phase 1 (AC7) — «Создать/выбрать команду» dialog for a
 * teamless SENIOR. Mirrors the create-senior team-mode picker from
 * UserDialog (CREATE_NEW vs JOIN_DROP_TEAM) but submits to:
 *
 *   POST /api/users/me/rejoin-team { teamMode, dropTeamId?, hrIds? }
 *
 * Only SENIORs can land here — the backend rejects other roles with 403.
 */
export function RejoinTeamDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const section = useSectionSave()
  const { user: me } = useAuth()
  /** Whoever opened it: the choice in it is theirs, not of an account signed in since. */
  const openedBy = useRef<string>(undefined)
  useEffect(() => {
    if (open) openedBy.current = me?.id
  }, [open])
  const target = `rejoin-team ${me?.id}`

  const { data: allUsers } = useQuery({
    queryKey: ['users-admin'],
    queryFn: () => api.get<UserProfileDto[]>('/users').then((r) => r.data),
    enabled: open,
  })
  const hrUsers = useMemo(
    () => allUsers?.filter((u) => u.role === 'HR' && !u.archivedAt) ?? [],
    [allUsers],
  )

  const { data: dropTeams } = useQuery({
    queryKey: ['teams', { type: 'DROP', vacant: true }],
    queryFn: () => api.get<TeamDto[]>('/teams').then((r) => r.data),
    enabled: open,
    staleTime: 30_000,
  })
  const vacantDropTeams = useMemo(() => {
    if (!dropTeams) return []
    return dropTeams.filter(
      (t) =>
        t.type === 'DROP' &&
        !t.archivedAt &&
        !t.members.some((m) => m.role === 'SENIOR' && !m.leftAt),
    )
  }, [dropTeams])

  const [selectedHrIds, setSelectedHrIds] = useState<string[]>([])

  useEffect(() => {
    if (!open) return
    const initialHr = hrUsers.length === 1 && hrUsers[0] ? [hrUsers[0].id] : []
    setSelectedHrIds(initialHr)
  }, [open, hrUsers.length])

  const mutation = useOneAtATime(
    useMutation({
      // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
      networkMode: 'always',
      mutationFn: (data: { teamMode: TeamMode; dropTeamId?: string; hrIds?: string[] }) =>
        section.save({
          target,
          // `me` is whoever the cookie names: another tab may have signed in someone else.
          mayGo: () => isStillSignedInAs(queryClient, openedBy.current),
          send: () => api.post('/users/me/rejoin-team', data),
          saved: msg`Команду оновлено`,
          refresh: [
            ['teams'],
            ['team'],
            ['projects'],
            ['interviews'],
            ['users'],
            ['users-admin'],
            ['auth', 'me'],
          ],
        }),
      onSuccess: () => handleClose(),
      onError: (err: unknown) => {
        if (isUnknownOutcome(err)) section.sayUnknown()
        else {
          toast.error(
            getApiErrorMessage(err, t`Не вдалося приєднатися до команди. Спробуйте ще раз`),
          )
        }
      },
    }),
  )

  const form = useForm({
    defaultValues: {
      teamMode: 'CREATE_NEW' as TeamMode,
      dropTeamId: '' as string,
    },
    onSubmit: async ({ value }) => {
      const isJoin = value.teamMode === 'JOIN_DROP_TEAM'

      if (isJoin && !value.dropTeamId) {
        toast.error(translateZodCode('DROP_TEAM_ID_REQUIRED'))
        return
      }
      if (!isJoin && selectedHrIds.length === 0) {
        toast.error(translateZodCode('HR_REQUIRED_MIN'))
        return
      }

      const payload = isJoin
        ? { teamMode: 'JOIN_DROP_TEAM' as TeamMode, dropTeamId: value.dropTeamId }
        : {
            teamMode: 'CREATE_NEW' as TeamMode,
            hrIds: selectedHrIds,
          }

      const result = rejoinTeamSchema.safeParse(payload)
      if (!result.success) {
        // fix-round 1 (SR-M-1): this branch is latent today (the two local
        // checks above catch the same two conditions first) but IS the
        // defense-in-depth layer for whatever the schema's `superRefine`
        // guards next — without `translateZodMessage` it would show the raw
        // `zod.<CODE>` key verbatim.
        toast.error(translateZodIssue(result.error.issues[0]))
        return
      }
      if (mayStillRun(target)) section.sayUnknown()
      else mutation.mutate(payload)
    },
  })

  const handleClose = () => {
    form.reset()
    setSelectedHrIds([])
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <CrmDialogContent data-testid="rejoin-team-dialog">
        <CrmDialogHeader>
          <DialogTitle>
            <Trans>Створити або обрати команду</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>Вибір команди</Trans>
          </DialogDescription>
          <p className="text-xs text-muted-foreground mt-1">
            <Trans>
              У вас немає активної команди. Створіть свою або приєднайтеся до команди дропа.
            </Trans>
          </p>
        </CrmDialogHeader>
        <CrmDialogBody className="space-y-3">
          <form.Field name="teamMode">
            {(field) => (
              <Field label={t`Команда`} required>
                <RadioGroup
                  value={field.state.value}
                  onValueChange={(v) => field.handleChange(v as TeamMode)}
                  className="grid gap-2"
                  data-testid="rejoin-team-mode"
                >
                  <label
                    className={cn(
                      'flex items-start gap-2 rounded-md border px-3 py-2 text-xs cursor-pointer transition-colors',
                      field.state.value === 'CREATE_NEW'
                        ? 'border-primary/50 bg-primary/5'
                        : 'border-input hover:bg-muted/40',
                    )}
                  >
                    <RadioGroupItem
                      value="CREATE_NEW"
                      className="mt-0.5"
                      data-testid="rejoin-team-mode-create-new"
                    />
                    <div className="flex-1">
                      <div className="font-medium inline-flex items-center gap-1">
                        <Sparkles className="h-3 w-3" />
                        <Trans>Створити свою команду</Trans>
                      </div>
                      <p className="text-muted-foreground mt-0.5">
                        <Trans>Нова команда: оберіть HR нижче.</Trans>
                      </p>
                    </div>
                  </label>
                  <label
                    className={cn(
                      'flex items-start gap-2 rounded-md border px-3 py-2 text-xs cursor-pointer transition-colors',
                      field.state.value === 'JOIN_DROP_TEAM'
                        ? 'border-primary/50 bg-primary/5'
                        : 'border-input hover:bg-muted/40',
                      vacantDropTeams.length === 0 && 'opacity-60',
                    )}
                  >
                    <RadioGroupItem
                      value="JOIN_DROP_TEAM"
                      className="mt-0.5"
                      disabled={vacantDropTeams.length === 0}
                      data-testid="rejoin-team-mode-join-drop"
                    />
                    <div className="flex-1">
                      <div className="font-medium inline-flex items-center gap-1">
                        <Users className="h-3 w-3" />
                        <Trans>Приєднатися до команди дропа</Trans>
                      </div>
                      <p className="text-muted-foreground mt-0.5">
                        {vacantDropTeams.length === 0 ? (
                          <Trans>Немає команд дропа без активного сеньйора.</Trans>
                        ) : (
                          <Plural
                            value={vacantDropTeams.length}
                            one="Доступна # команда."
                            few="Доступно # команди."
                            many="Доступно # команд."
                            other="Доступно # команди."
                          />
                        )}
                      </p>
                    </div>
                  </label>
                </RadioGroup>
              </Field>
            )}
          </form.Field>

          <form.Subscribe selector={(s) => s.values.teamMode}>
            {(teamMode) =>
              teamMode === 'JOIN_DROP_TEAM' ? (
                <form.Field name="dropTeamId">
                  {(field) => (
                    <Field label={t`Команда дропа`} required>
                      {vacantDropTeams.length === 0 ? (
                        <p className="text-xs text-muted-foreground italic">
                          <Trans>Немає доступних команд дропа.</Trans>
                        </p>
                      ) : (
                        <Select
                          value={field.state.value || ''}
                          onValueChange={(v) => field.handleChange(v)}
                        >
                          <SelectTrigger data-testid="rejoin-drop-team-trigger">
                            <SelectValue placeholder={t`Оберіть команду`} />
                          </SelectTrigger>
                          <SelectContent>
                            {vacantDropTeams.map((dropTeam) => {
                              const drop = dropTeam.members.find(
                                (m) => m.role === 'DROP' && !m.leftAt,
                              )
                              return (
                                <SelectItem key={dropTeam.id} value={dropTeam.id}>
                                  <div className="flex flex-col items-start">
                                    <span className="font-medium">{dropTeam.name}</span>
                                    <span className="text-[10px] text-muted-foreground">
                                      {drop?.displayName ?? t`Дропа не призначено`}
                                    </span>
                                  </div>
                                </SelectItem>
                              )
                            })}
                          </SelectContent>
                        </Select>
                      )}
                    </Field>
                  )}
                </form.Field>
              ) : (
                <>
                  <HrChipsField
                    hrUsers={hrUsers}
                    selectedIds={selectedHrIds}
                    onChange={setSelectedHrIds}
                    required
                    onlyHr={hrUsers.length === 1}
                    // COPY-M-10: this dialog is SENIOR-facing — only ADMIN
                    // can create users, so the empty state must not tell
                    // the SENIOR reader to add one themselves.
                    emptyStateText={<Trans>HR ще немає. Зверніться до адміністратора</Trans>}
                  />
                </>
              )
            }
          </form.Subscribe>
        </CrmDialogBody>
        <CrmDialogFooter>
          <Button variant="ghost" onClick={handleClose}>
            <Trans>Скасувати</Trans>
          </Button>
          <Button
            onClick={() => !mutation.isPending && void form.handleSubmit()}
            aria-disabled={mutation.isPending || undefined}
            aria-busy={mutation.isPending || undefined}
            data-testid="rejoin-team-submit"
          >
            <PendingLabel pending={mutation.isPending}>
              <Trans>Зберегти</Trans>
            </PendingLabel>
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
