import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { Sparkles, Users } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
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
import { RetryButton } from '@/components/RetryButton'
import { useLoadError } from '@/hooks/use-load-error'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { api } from '@/lib/axios'
import { cn } from '@/lib/utils'
import { NEVER_PARKED } from '@/lib/never-parked'

/**
 * While a failed read is tried again its error text is gone, so a second failure is announced again,
 * and the button stays, so it keeps the focus. With no list held react-query is "pending" then, with
 * a held one it still says "error".
 */
const useReadState = (query: UseQueryResult, open: boolean) => ({
  loading: query.isPending || (query.isError && query.isFetching),
  canRetry: useLoadError(query, open) !== null,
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
  const section = useSectionSave()
  const { user: me } = useAuth()
  /** Whoever opened it: the choice in it is theirs, not of an account signed in since. */
  const openedBy = useRef<string>(undefined)
  useEffect(() => {
    openedBy.current = me?.id
  }, [open])
  const target = `rejoin-team ${me?.id}`

  // `GET /users` is closed to a SENIOR; this read returns the active HR users, id and name only.
  const hrQuery = useQuery({
    queryKey: ['teams', 'hr-options'],
    queryFn: () => api.get<TeamHrOptionDto[]>('/teams/hr-options').then((r) => r.data),
    enabled: open,
    // 'always': offline it fails with a text. The default would wait without one.
    // Stryker disable next-line StringLiteral: equivalent, every mode but the default asks offline too
    networkMode: 'always',
    refetchOnReconnect: true,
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
    // As above.
    // Stryker disable next-line StringLiteral: equivalent, every mode but the default asks offline too
    networkMode: 'always',
    refetchOnReconnect: true,
  })
  const vacantDropTeams = dropTeamsQuery.data ?? []

  const hrRead = useReadState(hrQuery, open)
  const dropTeamsRead = useReadState(dropTeamsQuery, open)

  // Stryker disable next-line ArrayDeclaration: an id that is not in the HR list is filtered out below.
  const [chosenHrIds, setSelectedHrIds] = useState<string[]>([])
  // The only HR is always the choice; a chosen HR who has left the list is not one any more.
  const selectedHrIds = hrUsers
    .map((u) => u.id)
    .filter((id) => hrUsers.length === 1 || chosenHrIds.includes(id))

  const mutation = useOneAtATime(
    useMutation({
      ...NEVER_PARKED,
      mutationFn: (data: { teamMode: TeamMode; dropTeamId?: string; hrIds?: string[] }) =>
        section.save({
          target,
          // `me` is whoever the cookie names: another tab may have signed in someone else.
          mayGo: () => isStillSignedInAs(queryClient, openedBy.current),
          send: () => api.post('/users/me/rejoin-team', data),
          saved: data.teamMode === 'CREATE_NEW' ? msg`Команду створено` : msg`Команду оновлено`,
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
            getApiErrorMessage(
              err,
              t`Не вдалося приєднатися до команди. Спробуйте ще раз трохи пізніше.`,
            ),
          )
          // The team was taken or archived since the list was read, and the save has asked for both
          // lists again: choose from the new one. Any other error says nothing about the team.
          const code = getApiErrorCode(err)
          if (code && TEAM_REFUSAL_CODES.has(code)) form.setFieldValue('dropTeamId', '')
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
      if (mayStillRun(target)) section.sayUnknown()
      else mutation.mutate(payload)
    },
  })

  // The last free team is gone: an option that cannot be picked does not stay picked.
  const { data: dropTeams } = dropTeamsQuery
  useEffect(() => {
    if (dropTeams?.length === 0) form.setFieldValue('teamMode', 'CREATE_NEW')
  }, [dropTeams, form])

  const handleClose = () => {
    form.reset()
    setSelectedHrIds([])
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <CrmDialogContent
        data-testid="rejoin-team-dialog"
        // The cross of the shared dialog is 24 px: a finger gets 44 px around the same place.
        className="max-lg:[&>[data-testid=dialog-close]]:top-0.5 max-lg:[&>[data-testid=dialog-close]]:right-0.5 max-lg:[&>[data-testid=dialog-close]]:size-11"
      >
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
                          <Trans context="loading data">Завантаження</Trans>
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
                  {/* Beside the choice, not in its label: a press here chooses nothing. */}
                  {dropTeamsRead.canRetry ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <p>
                        {/* An own team needs an HR. */}
                        {hrUsers.length > 0 ? (
                          <Trans>Спробуйте ще раз. Створити свою команду можна й зараз.</Trans>
                        ) : (
                          <Trans>Спробуйте ще раз.</Trans>
                        )}
                      </p>
                      <RetryButton
                        variant="secondary"
                        className="h-11 lg:pointer-fine:h-9"
                        aria-busy={dropTeamsQuery.isFetching || undefined}
                        aria-describedby="rejoin-drop-teams-status"
                        // With a held list a plain refetch cancels the running read and sends another.
                        onClick={() => void dropTeamsQuery.refetch({ cancelRefetch: false })}
                        data-testid="rejoin-drop-teams-retry"
                      >
                        <Trans>Повторити</Trans>
                      </RetryButton>
                    </div>
                  ) : null}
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
                      <Select
                        value={field.state.value || ''}
                        onValueChange={(v) => field.handleChange(v)}
                      >
                        <SelectTrigger
                          className="h-11 lg:pointer-fine:h-9"
                          data-testid="rejoin-drop-team-trigger"
                        >
                          <SelectValue placeholder={t`Оберіть команду`} />
                        </SelectTrigger>
                        <SelectContent>
                          {vacantDropTeams.map((dropTeam) => (
                            <SelectItem key={dropTeam.id} value={dropTeam.id}>
                              {dropTeam.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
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
                            <Trans context="loading data">Завантаження</Trans>
                          ) : hrQuery.isError ? (
                            <span role="alert">
                              <Trans>Не вдалося завантажити список HR.</Trans>
                            </span>
                          ) : (
                            <Trans>HR ще немає. Зверніться до адміністратора</Trans>
                          )}
                        </span>{' '}
                        {hrRead.canRetry ? (
                          <RetryButton
                            variant="secondary"
                            className="h-11 not-italic lg:pointer-fine:h-9"
                            aria-busy={hrQuery.isFetching || undefined}
                            aria-describedby="rejoin-hr-status"
                            // As above: an empty list can be held too.
                            onClick={() => void hrQuery.refetch({ cancelRefetch: false })}
                            data-testid="rejoin-hr-retry"
                          >
                            <Trans>Повторити</Trans>
                          </RetryButton>
                        ) : null}
                      </>
                    }
                  />
                </>
              )
            }
          </form.Subscribe>
        </CrmDialogBody>
        <CrmDialogFooter>
          <Button variant="ghost" className="h-11 lg:pointer-fine:h-9" onClick={handleClose}>
            <Trans>Скасувати</Trans>
          </Button>
          <Button
            className="h-11 lg:pointer-fine:h-9"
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
