import { Link } from '@tanstack/react-router'
import type { ReactFormExtendedApi } from '@tanstack/react-form'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import type { ProjectDto, TeamDto, TeamMode, UserProfileDto } from '@crm/shared'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SegmentedToggle } from '@/components/ui/segmented-toggle'
import { translateZodCode } from '@/lib/axios-utils'
import { HrChipsField } from '../HrChipsField'
import { Field, LockedField, Section } from '../section'

// TanStack Form render props require many generics — same suppression as
// ContactsSection (the form instance is owned by UserDialog).
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyForm = ReactFormExtendedApi<any, any, any, any, any, any, any, any, any, any, any, any>
/* eslint-enable @typescript-eslint/no-explicit-any */

interface TeamSectionProps {
  form: Pick<AnyForm, 'Field' | 'Subscribe'>
  isCreate: boolean
  isEdit: boolean
  hrUsers: UserProfileDto[]
  selectedHrIds: string[]
  handleHrChange: (next: string[]) => void
  hrError: string | undefined
  vacantDropTeams: TeamDto[]
  availableJuniorProjects: ProjectDto[]
  juniorActiveProjects: ProjectDto[]
  /** The user is created: the team type, the drop team and the project can no longer change here. */
  locked?: { dropTeam: string | undefined; project: string | undefined } | undefined
}

/**
 * Team section of UserDialog: DROP team provisioning (create), SENIOR team
 * mode / HR picker / drop-team join, and JUNIOR project
 * assignment. SECURITY-SENSITIVE (RBAC team assignment). Pure move out of
 * UserDialog — role gates, filters and validators unchanged. State and the
 * useMemo derivations stay in the parent; payload building stays in the parent
 * `onSubmit`.
 */
export function TeamSection({
  form,
  isCreate,
  isEdit,
  hrUsers,
  selectedHrIds,
  handleHrChange,
  hrError,
  vacantDropTeams,
  availableJuniorProjects,
  juniorActiveProjects,
  locked,
}: TeamSectionProps) {
  const { t } = useLingui()
  return (
    <form.Subscribe selector={(s) => s.values.role}>
      {(role) => {
        // DROP role - phase 1 fix: drop-team is provisioned
        // atomically with the drop user via POST /api/users/drops.
        // The team section is mandatory and identical in shape to
        // the senior CREATE_NEW flow, minus the RadioGroup (no
        // «join existing» option for a drop). Only renders in
        // create-mode: editing a DROP user keeps the role lock
        // and routes through PATCH /api/users/:id.
        if (role === 'DROP' && isCreate) {
          const onlyHr = hrUsers.length === 1
          return (
            <Section title={t`Команда дропа`}>
              <HrChipsField
                hrUsers={hrUsers}
                selectedIds={selectedHrIds}
                onChange={handleHrChange}
                required
                onlyHr={onlyHr}
                error={hrError}
              />
            </Section>
          )
        }

        if (role === 'SENIOR') {
          const onlyHr = hrUsers.length === 1

          return (
            <Section title={t`Команда`}>
              {/* CREATE_NEW: a team of his own. JOIN_DROP_TEAM: a vacant drop team, with its HR. */}
              {isCreate && (
                <form.Field name="teamMode">
                  {(field) =>
                    locked ? (
                      <LockedField
                        label={t`Тип команди`}
                        value={
                          field.state.value === 'CREATE_NEW' ? t`Своя команда` : t`Команда дропа`
                        }
                        testId="user-dialog-team-mode"
                      />
                    ) : (
                      <Field label={t`Тип команди`} name="teamMode">
                        <SegmentedToggle<TeamMode>
                          value={field.state.value}
                          onChange={field.handleChange}
                          options={[
                            {
                              value: 'CREATE_NEW',
                              label: t`Своя команда`,
                              testId: 'user-dialog-team-mode-create-new',
                            },
                            {
                              value: 'JOIN_DROP_TEAM',
                              label: t`Команда дропа`,
                              testId: 'user-dialog-team-mode-join-drop',
                              disabled: vacantDropTeams.length === 0,
                            },
                          ]}
                          ariaLabel={t`Тип команди`}
                          testId="user-dialog-team-mode"
                        />
                        <p className="text-xs text-muted-foreground">
                          {vacantDropTeams.length === 0 ? (
                            <Trans>Немає команд дропа без активного сеньйора.</Trans>
                          ) : field.state.value === 'CREATE_NEW' ? (
                            <Trans>Нова команда сеньйора. Оберіть склад нижче.</Trans>
                          ) : (
                            <Plural
                              value={vacantDropTeams.length}
                              one="# команда доступна."
                              few="# команди доступні."
                              many="# команд доступно."
                              other="# команди доступно."
                            />
                          )}
                        </p>
                      </Field>
                    )
                  }
                </form.Field>
              )}

              {/* CREATE_NEW branch: legacy HR / channel pickers. */}
              <form.Subscribe selector={(s) => s.values.teamMode}>
                {(teamMode) => {
                  // Edit mode: teamMode field doesn't apply — keep
                  // the original SENIOR edit form unchanged (renders
                  // the legacy CREATE_NEW pickers so admin can swap
                  // HR for the existing team).
                  if (isEdit || teamMode === 'CREATE_NEW')
                    return (
                      <>
                        {/* ut-16: HR as chips + searchable add popover. */}
                        <HrChipsField
                          hrUsers={hrUsers}
                          selectedIds={selectedHrIds}
                          onChange={handleHrChange}
                          required={isCreate}
                          onlyHr={onlyHr}
                          error={hrError}
                        />
                      </>
                    )
                  if (locked) {
                    return (
                      <LockedField
                        label={t`Команда дропа`}
                        value={locked.dropTeam ?? ''}
                        testId="user-dialog-drop-team-trigger"
                      />
                    )
                  }
                  // JOIN_DROP_TEAM branch: pick the drop-team to attach to.
                  // HR is inherited from that team — no local
                  // pickers, no channel input.
                  return (
                    <form.Field
                      name="dropTeamId"
                      validators={{
                        onBlur: ({ value, fieldApi }) => {
                          if (!fieldApi.state.meta.isDirty) return undefined
                          if (!value) return translateZodCode('DROP_TEAM_ID_REQUIRED')
                          return undefined
                        },
                      }}
                    >
                      {(field) => {
                        const showError = field.state.meta.isTouched && field.state.meta.isDirty
                        const err = showError ? field.state.meta.errors[0] : undefined
                        return (
                          <Field label={t`Команда дропа`} name="dropTeamId" error={err} required>
                            {(control) =>
                              vacantDropTeams.length === 0 ? (
                                <p className="text-xs text-muted-foreground italic">
                                  <Trans>
                                    Немає команд дропа без активного сеньйора. Створіть дропа або
                                    оберіть «Своя команда».
                                  </Trans>
                                </p>
                              ) : (
                                <Select
                                  value={field.state.value || ''}
                                  onValueChange={(v) => field.handleChange(v)}
                                >
                                  <SelectTrigger
                                    {...control}
                                    data-testid="user-dialog-drop-team-trigger"
                                  >
                                    <SelectValue placeholder={t`Оберіть команду дропа`} />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {vacantDropTeams.map((team) => {
                                      const drop = team.members.find(
                                        (m) => m.role === 'DROP' && !m.leftAt,
                                      )
                                      const hrs = team.members
                                        .filter((m) => m.role === 'HR' && !m.leftAt)
                                        .map((m) => m.displayName)
                                        .join(', ')
                                      return (
                                        <SelectItem key={team.id} value={team.id}>
                                          <div className="flex flex-col items-start">
                                            <span className="font-medium">{team.name}</span>
                                            <span className="text-[10px] text-muted-foreground">
                                              {drop?.displayName ?? t`Дропа не призначено`}
                                              {hrs ? `, HR: ${hrs}` : ''}
                                            </span>
                                          </div>
                                        </SelectItem>
                                      )
                                    })}
                                  </SelectContent>
                                </Select>
                              )
                            }
                          </Field>
                        )
                      }}
                    </form.Field>
                  )
                }}
              </form.Subscribe>
            </Section>
          )
        }

        if (role === 'JUNIOR') {
          if (locked) {
            return (
              <Section title={t`Команда`}>
                <LockedField
                  label={t`Проєкт (необов’язково)`}
                  value={locked.project ?? t`Без проєкту`}
                  testId="user-dialog-junior-project-trigger"
                />
              </Section>
            )
          }
          if (isCreate) {
            return (
              <Section title={t`Команда`}>
                <form.Field name="projectId">
                  {(field) => (
                    <Field
                      label={t`Проєкт (необов’язково)`}
                      name="projectId"
                      hint={t`Можна прикріпити пізніше в розділі «Проєкти»`}
                    >
                      {(control) =>
                        availableJuniorProjects.length === 0 ? (
                          <p className="text-xs text-muted-foreground italic">
                            <Trans>Немає проєктів без активного джуніора</Trans>
                          </p>
                        ) : (
                          <Select
                            value={field.state.value || 'none'}
                            onValueChange={(v) => field.handleChange(v === 'none' ? '' : v)}
                          >
                            <SelectTrigger
                              {...control}
                              data-testid="user-dialog-junior-project-trigger"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">{t`Без проєкту`}</SelectItem>
                              {availableJuniorProjects.map((p) => (
                                <SelectItem key={p.id} value={p.id}>
                                  {p.companyName}: {p.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )
                      }
                    </Field>
                  )}
                </form.Field>
              </Section>
            )
          }
          // Edit JUNIOR: read-only project list + link
          return (
            <Section title={t`Команда`}>
              <Field label={t`Активні проєкти`}>
                {juniorActiveProjects.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">
                    <Trans>Немає активних проєктів</Trans>
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1" data-testid="user-dialog-junior-projects">
                    {juniorActiveProjects.map((p) => (
                      <Badge key={p.id} variant="outline" className="text-[11px]">
                        {p.companyName}: {p.name}
                      </Badge>
                    ))}
                  </div>
                )}
                <Link
                  to="/projects"
                  className="text-xs text-primary hover:underline mt-1 inline-block"
                >
                  <Trans>Керувати в розділі «Проєкти» →</Trans>
                </Link>
              </Field>
            </Section>
          )
        }

        // ADMIN / HR — no team section (HR manages assignments via Teams page)
        return null
      }}
    </form.Subscribe>
  )
}
