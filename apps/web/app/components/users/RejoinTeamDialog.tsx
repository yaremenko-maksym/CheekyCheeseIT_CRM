import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Sparkles, Users } from 'lucide-react'
import { useState } from 'react'
import type { ApiErrorCode, TeamHrOptionDto, TeamMode, TeamRejoinOptionDto } from '@crm/shared'
import { rejoinTeamSchema } from '@crm/shared'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import {
  getApiErrorCode,
  getApiErrorMessage,
  translateZodCode,
  translateZodIssue,
} from '@/lib/axios-utils'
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
import { api } from '@/lib/axios'
import { cn } from '@/lib/utils'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'

/**
 * While a failed read is tried again its error text is gone, so a second failure is announced again,
 * and the button stays, so it keeps the focus. With no list held react-query is "pending" then, with
 * a held one it still says "error".
 */
const readState = (query: UseQueryResult) => ({
  loading: query.isPending || (query.isError && query.isFetching),
  canRetry: !query.isSuccess && query.errorUpdateCount > 0,
})

/** The refusals of `POST /users/me/rejoin-team` that are about the chosen drop team. */
const TEAM_REFUSAL_CODES: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  'REJOIN_TEAM_MUST_BE_FORMER_MEMBER',
  'TEAM_NOT_FOUND',
  'TEAM_DROP_TEAMS_ONLY',
  'TEAM_ALREADY_ARCHIVED',
  'TEAM_ALREADY_HAS_SENIOR',
])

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

  // `GET /users` is closed to a SENIOR; this read returns the active HR users, id and name only.
  const hrQuery = useQuery({
    queryKey: ['teams', 'hr-options'],
    queryFn: () => api.get<TeamHrOptionDto[]>('/teams/hr-options').then((r) => r.data),
    enabled: open,
  })
  const hrUsers = hrQuery.data ?? []

  // `GET /teams` holds only the teams the SENIOR is on now; this read returns the drop teams the
  // rejoin accepts from them, id and name only.
  const dropTeamsQuery = useQuery({
    queryKey: ['teams', 'rejoin-options'],
    queryFn: () => api.get<TeamRejoinOptionDto[]>('/teams/rejoin-options').then((r) => r.data),
    enabled: open,
    // A team may have been restored a moment ago: every opening asks again.
    staleTime: 0,
  })
  const vacantDropTeams = dropTeamsQuery.data ?? []

  const hrRead = readState(hrQuery)
  const dropTeamsRead = readState(dropTeamsQuery)

  // Stryker disable next-line ArrayDeclaration: an id that is not in the HR list is filtered out below.
  const [chosenHrIds, setSelectedHrIds] = useState<string[]>([])
  // The only HR is always the choice; a chosen HR who has left the list is not one any more.
  const selectedHrIds = hrUsers
    .map((u) => u.id)
    .filter((id) => hrUsers.length === 1 || chosenHrIds.includes(id))

  const rejoin = useMutation({
    mutationFn: (data: { teamMode: TeamMode; dropTeamId?: string; hrIds?: string[] }) =>
      api.post('/users/me/rejoin-team', data),
    onSuccess: (_, { teamMode }) => {
      void queryClient.invalidateQueries({ queryKey: ['teams'] })
      void queryClient.invalidateQueries({ queryKey: ['team'] })
      void queryClient.invalidateQueries({ queryKey: ['projects'] })
      void queryClient.invalidateQueries({ queryKey: ['interviews'] })
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      void queryClient.invalidateQueries({ queryKey: ['users-admin'] })
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] })
      toast.success(teamMode === 'CREATE_NEW' ? t`Команду створено` : t`Команду оновлено`)
      handleClose()
    },
    onError: (err: unknown) => {
      toast.error(getApiErrorMessage(err, t`Не вдалося приєднатися до команди — спробуйте ще раз`))
      // The refusal may mean that a chosen HR has just been archived.
      void hrQuery.refetch()
      // The team was taken or archived since the list was read: choose from the new list. Any other
      // error (no answer, a limit, a server failure) says nothing about the team: the choice stays.
      const code = getApiErrorCode(err)
      if (code && TEAM_REFUSAL_CODES.has(code)) form.setFieldValue('dropTeamId', '')
      void dropTeamsQuery.refetch()
    },
  })

  const mutation = useOneAtATime(rejoin)

  const form = useForm({
    defaultValues: {
      teamMode: 'CREATE_NEW' as TeamMode,
      dropTeamId: '' as string,
    },
    onSubmit: async ({ value }) => {
      // The button can still be pressed while the dialog closes.
      if (!open) return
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
      mutation.mutate(payload)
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
                        <Trans>Нова команда — оберіть HR нижче.</Trans>
                      </p>
                    </div>
                  </label>
                  <label
                    className={cn(
                      'flex items-start gap-2 rounded-md border px-3 py-2 text-xs cursor-pointer transition-colors',
                      field.state.value === 'JOIN_DROP_TEAM'
                        ? 'border-primary/50 bg-primary/5'
                        : 'border-input hover:bg-muted/40',
                      dropTeamsQuery.isSuccess && vacantDropTeams.length === 0 && 'opacity-60',
                    )}
                    data-testid="rejoin-join-drop-choice"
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
                      <p id="rejoin-drop-teams-status" className="text-muted-foreground mt-0.5">
                        {dropTeamsRead.loading ? (
                          <Trans context="loading data">Завантаження…</Trans>
                        ) : dropTeamsQuery.isError ? (
                          <span role="alert">
                            <Trans>Не вдалося завантажити команди.</Trans>
                          </span>
                        ) : vacantDropTeams.length === 0 ? (
                          <Trans>Немає вільної команди дропа, у якій ви були сеньйором.</Trans>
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
                {dropTeamsRead.canRetry && (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 justify-self-start lg:min-h-9"
                    aria-describedby="rejoin-drop-teams-status"
                    // With a held list a plain refetch cancels the running read and sends another.
                    onClick={() => void dropTeamsQuery.refetch({ cancelRefetch: false })}
                  >
                    <Trans>Спробувати ще раз</Trans>
                  </Button>
                )}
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
                            <SelectValue placeholder={t`— оберіть команду —`} />
                          </SelectTrigger>
                          <SelectContent>
                            {vacantDropTeams.map((dropTeam) => (
                              <SelectItem key={dropTeam.id} value={dropTeam.id}>
                                {dropTeam.name}
                              </SelectItem>
                            ))}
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
                    emptyStateText={
                      <>
                        <span id="rejoin-hr-status">
                          {hrRead.loading ? (
                            <Trans context="loading data">Завантаження…</Trans>
                          ) : hrQuery.isError ? (
                            <span role="alert">
                              <Trans>Не вдалося завантажити список HR.</Trans>
                            </span>
                          ) : (
                            <Trans>HR ще немає — зверніться до адміністратора</Trans>
                          )}
                        </span>{' '}
                        {hrRead.canRetry && (
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-11 lg:min-h-9"
                            aria-describedby="rejoin-hr-status"
                            // As above: an empty list can be held too.
                            onClick={() => void hrQuery.refetch({ cancelRefetch: false })}
                          >
                            <Trans>Спробувати ще раз</Trans>
                          </Button>
                        )}
                      </>
                    }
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
            onClick={() => void form.handleSubmit()}
            disabled={mutation.isPending}
            data-testid="rejoin-team-submit"
          >
            {mutation.isPending ? <Trans>Зберігаємо…</Trans> : <Trans>Зберегти</Trans>}
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}
