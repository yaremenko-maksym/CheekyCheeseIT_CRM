import { useForm, useStore } from '@tanstack/react-form'
import { useNavigate } from '@tanstack/react-router'
import { Info } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import type { UserProfileDto } from '@crm/shared'
import { Skeleton } from '@/components/ui/skeleton'
import { useEmployeeContract } from '@/components/user-profile/contract/useEmployeeContract'
import { useAuth } from '@/context/auth'
import { useReloadGuard } from '@/hooks/use-reload-guard'
import { getApiErrorCode, getApiErrorMessage } from '@/lib/axios-utils'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { CreateWizardStepper } from './CreateWizardStepper'
import { FormIssuesContext, type FormIssues } from './form-issues'
import { ContactsSection } from './user-dialog/ContactsSection'
import { ContractDataSection } from './user-dialog/ContractDataSection'
import { ContractStep } from './user-dialog/ContractStep'
import { CreateResult } from './user-dialog/CreateResult'
import { firstBrokenStep, issuesUpTo, type CreateStep } from './user-dialog/create-steps'
import { FinanceSection } from './user-dialog/FinanceSection'
import { FormAlert } from './user-dialog/FormAlert'
import { buildUserDialogDefaults, isFormChanged } from './user-dialog/form-defaults'
import { IdentitySection, RoleField } from './user-dialog/IdentitySection'
import { moneyChanges, type MoneyChange } from './user-dialog/money-changes'
import { PaymentRequisitesSection } from './user-dialog/PaymentRequisitesSection'
import { createRequest, editRequest, type EditRequest } from './user-dialog/requests'
import { TeamSection } from './user-dialog/TeamSection'
import { TechStackSection } from './user-dialog/TechStackSection'
import { useEditingUser } from './user-dialog/useEditingUser'
import { useTeamSelection } from './user-dialog/useTeamSelection'
import { useUserDialogData } from './user-dialog/useUserDialogData'
import {
  ContractNotReadyError,
  createFailure,
  isUnknownOutcome,
  ManagerShareNotSavedError,
  useUserDialogMutations,
} from './user-dialog/useUserDialogMutations'
import { EmailConfirm, LeaveConfirm, MoneyConfirm } from './user-dialog/UserFormConfirms'
import { UserFormPanel, type PanelAction } from './user-dialog/UserFormPanel'

type CommonProps = {
  onClose: () => void
  /** The page leaves room for the form at its right edge (the users list from 1440). */
  docked?: boolean
}

type CreateProps = CommonProps & {
  mode: 'create'
  open: boolean
  /** Restrict role choices to SENIOR-only (HR creating senior). */
  hrOnly?: boolean
  user?: never
}
type EditProps = CommonProps & {
  mode: 'edit'
  user: UserProfileDto | null
  open?: never
  hrOnly?: never
}

export type UserDialogProps = CreateProps | EditProps

/**
 * The user form. Every open, and every other user, starts a fresh one; the last user stays while
 * the container slides out.
 */
export function UserDialog(props: UserDialogProps) {
  const open = props.mode === 'create' ? props.open : props.user !== null
  const [opens, setOpens] = useState(0)
  const [wasOpen, setWasOpen] = useState(false)
  const [lastUser, setLastUser] = useState<UserProfileDto | null>(null)
  if (open !== wasOpen) {
    setWasOpen(open)
    // Stryker disable next-line ConditionalExpression,ArithmeticOperator: equivalent, every open only needs a key of its own, and a closed form shows nothing
    if (open) setOpens(opens + 1)
  }
  if (props.user && props.user !== lastUser) setLastUser(props.user)
  // Stryker disable next-line ConditionalExpression: equivalent, a form that is not open asks for nothing and shows nothing; this saves its mount
  if (opens === 0) return null
  return (
    <UserForm
      key={`${opens}-${lastUser?.id}`}
      open={open}
      listUser={lastUser}
      hrOnly={props.hrOnly ?? false}
      docked={props.docked ?? false}
      onClose={props.onClose}
    />
  )
}

// 44 px controls on a phone and a tablet, whatever the shared component's own height is.
const CONTROLS =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  'min-w-0 space-y-6 max-lg:[&_input:not([type=range])]:h-11 max-lg:[&_[role=combobox]]:h-11 max-lg:[&_[role=radio]]:min-h-11'

type Confirm =
  { kind: 'leave' } | { kind: 'email' | 'money'; request: EditRequest; money: MoneyChange[] }

/**
 * Create: three steps with one POST at the end, then the result and, on demand, the contract.
 * Edit: one form; a changed email and changed money are confirmed before the PATCH.
 */
function UserForm({
  open,
  listUser,
  hrOnly,
  docked,
  onClose,
}: {
  open: boolean
  listUser: UserProfileDto | null
  hrOnly: boolean
  docked: boolean
  onClose: () => void
}) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const { user: me } = useAuth()
  const isEdit = listUser !== null
  const isCreate = !isEdit
  const isAdmin = me?.role === 'ADMIN'
  // manager-role plan PR 3: a MANAGER creates through the MANAGER create API, §5 roles, no payout
  // requisites or personal email, and no contract step (its endpoints are ADMIN-only).
  const managerViewer = isCreate && me?.role === 'MANAGER'

  const { editingUser, fullProfileLoadedId, loadFailed, retryLoad } = useEditingUser({
    isEdit,
    open,
    listUser,
  })
  // Until the full profile is there, a save would write empty requisites over the stored ones.
  const loaded = isCreate || fullProfileLoadedId !== null
  // ut-11: an ADMIN cannot change his own role.
  const isSelfAdminEdit =
    editingUser !== null && editingUser.id === me?.id && editingUser.role === 'ADMIN'

  const data = useUserDialogData({ open, isCreate, isEdit, editingUser })
  const team = useTeamSelection({
    editingUser,
    allTeams: data.allTeams,
    hrUsers: data.hrUsers,
    isCreate,
    isEdit,
    open,
  })
  const [hrTouched, setHrTouched] = useState(false)

  const [step, setStep] = useState<CreateStep>(1)
  /** The last step «Далі» was pressed on; the issues up to it are shown and follow every change. */
  const [checkedStep, setCheckedStep] = useState<0 | CreateStep>(0)
  const [createdUserId, setCreatedUserId] = useState<string | null>(null)
  const [onContract, setOnContract] = useState(false)
  const [typedContract, setTypedContract] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)

  const contract = useEmployeeContract(onContract && createdUserId ? createdUserId : undefined)
  const noTemplate = getApiErrorCode(contract.error) === 'CONTRACT_TEMPLATE_MISSING'

  const { createMutation, contractMutation, updateMutation } = useUserDialogMutations({
    managerViewer,
    editingId: listUser?.id,
    createdUserId,
    onCreated: setCreatedUserId,
    onClose,
  })

  const initial = buildUserDialogDefaults(editingUser, { hrOnly })
  const form = useForm({ defaultValues: initial })
  const value = useStore(form.store, (s) => s.values)
  const changed = isFormChanged(value, initial) || hrTouched

  // The full profile fills what the list row does not carry (requisites, salary, legal data).
  useEffect(() => {
    form.reset(initial)
    // Only when the profile lands: a reset on another change would wipe what was typed since.
  }, [fullProfileLoadedId])

  // ── What blocks the form, and what the last request ended with ────────────
  const body = useRef<HTMLDivElement>(null)
  const checkEdit = () =>
    editingUser &&
    editRequest(value, {
      editingUser,
      hrIds: team.selectedHrIds,
      exchangeRates: data.exchangeRates,
      seededTeam: team.seededTeamRef.current,
      canSetManagerShare: isAdmin,
    })
  const checkCreate = (from = value) =>
    createRequest(from, {
      hrIds: team.selectedHrIds,
      exchangeRates: data.exchangeRates,
      managerViewer,
    })

  const failure = createMutation.isError
    ? createFailure(createMutation.error, createMutation.variables.afterUnknown)
    : null
  // A refused address is news only while it is the one in the form.
  const otherAddresses =
    createMutation.isError && createMutation.variables.addresses !== addressesOf(value)
  const shownFailure =
    otherAddresses && (failure === 'email-taken' || failure === 'address-taken') ? null : failure
  const emailRefused =
    // Stryker disable next-line ConditionalExpression: equivalent, without an error there is no refusal either; it narrows `variables`
    updateMutation.isError &&
    ['email-taken', 'address-taken'].includes(createFailure(updateMutation.error, false)) &&
    updateMutation.variables.email === value.email

  const issues: FormIssues = {
    ...(checkedStep !== 0 &&
      // Stryker disable next-line OptionalChaining: equivalent, an edit always has its user; the type does not say so
      (isCreate ? issuesUpTo(checkCreate().issues, checkedStep) : checkEdit()?.issues)),
    ...(emailRefused && { email: t`Цей email уже зайнятий. Введіть інший` }),
  }

  const busy = createMutation.isPending || updateMutation.isPending || contractMutation.isPending
  // While nobody knows whether the user exists, a resend must carry exactly what was sent.
  const frozen = busy || !loaded || failure === 'unknown' || failure === 'exists'
  const contractChanged =
    // Stryker disable next-line OptionalChaining: equivalent, there is a typed text only over a loaded one
    typedContract !== null && typedContract !== contract.data?.bodyMarkdown
  const dirty = createdUserId ? contractChanged : changed && failure !== 'exists'
  useReloadGuard(open && (dirty || busy), 'dirty-form')

  const showFirstIssue = () => requestAnimationFrame(() => focusFirstInvalid(body.current))

  // ── Actions ───────────────────────────────────────────────────────────────
  const create = (from = value) => {
    const checked = checkCreate(from)
    if (checked.request) {
      createMutation.mutate({
        request: checked.request,
        addresses: addressesOf(from),
        afterUnknown: false,
      })
      return
    }
    setCheckedStep(3)
    setStep(firstBrokenStep(checked.issues) ?? 3)
    showFirstIssue()
  }

  const next = () => {
    setCheckedStep(step)
    if (firstBrokenStep(issuesUpTo(checkCreate().issues, step)) === null) {
      setStep((step + 1) as CreateStep)
    } else {
      showFirstIssue()
    }
  }

  const createWithoutPersonal = () => {
    form.setFieldValue('personalEmail', '')
    create({ ...value, personalEmail: '' })
  }

  const startWithOtherEmail = () => {
    createMutation.reset()
    form.setFieldValue('email', '')
    setCheckedStep(0)
    setStep(1)
    // After the stepper has taken the focus for the new step.
    requestAnimationFrame(() =>
      // Stryker disable next-line OptionalChaining: equivalent, the press comes from the mounted form
      body.current?.querySelector<HTMLElement>('[data-testid="user-dialog-email"]')?.focus(),
    )
  }

  const save = () => {
    setCheckedStep(3)
    // Stryker disable next-line OptionalChaining: equivalent, an edit always has its user; the type does not say so
    const request = checkEdit()?.request
    if (!request || !editingUser || emailRefused) {
      showFirstIssue()
      return
    }
    const money = moneyChanges(request, value, editingUser)
    if (request.email !== undefined) setConfirm({ kind: 'email', request, money })
    else confirmMoney(request, money)
  }
  const confirmMoney = (request: EditRequest, money: MoneyChange[]) => {
    if (money.length > 0) {
      setConfirm({ kind: 'money', request, money })
      return
    }
    setConfirm(null)
    updateMutation.mutate(request)
  }

  const endContract = (ready: boolean) =>
    contractMutation.mutate({ body: contractChanged ? typedContract : null, ready })

  const requestClose = () => {
    if (busy) return
    if (dirty) setConfirm({ kind: 'leave' })
    else onClose()
  }

  const showInList = () => {
    onClose()
    void navigate({ to: '/users', search: { q: value.email, status: 'all' } })
  }

  // ── Footer ────────────────────────────────────────────────────────────────
  const onResult = createdUserId !== null && (!onContract || noTemplate)
  const lastStep = isCreate && (managerViewer || step === 3)
  let primary: PanelAction
  let secondary: PanelAction | undefined
  if (onResult) {
    primary = { label: <Trans>Готово</Trans>, onClick: onClose, testId: 'user-create-done' }
    if (!noTemplate) {
      secondary = {
        label: <Trans>Додати контракт</Trans>,
        onClick: () => setOnContract(true),
        testId: 'user-create-add-contract',
      }
    }
  } else if (createdUserId) {
    const ready = contractMutation.variables?.ready
    const waiting = contract.data === undefined || busy
    primary = {
      label: <Trans>Позначити готовим до підписання</Trans>,
      onClick: () => endContract(true),
      testId: 'wizard-mark-ready-btn',
      pending: contractMutation.isPending && ready,
      disabled: waiting,
    }
    secondary = {
      label: <Trans>Зберегти чернетку</Trans>,
      onClick: () => endContract(false),
      testId: 'wizard-save-draft-btn',
      pending: contractMutation.isPending && !ready,
      disabled: waiting,
    }
  } else if (isEdit) {
    primary = {
      label: <Trans>Зберегти</Trans>,
      onClick: save,
      testId: 'user-dialog-submit',
      pending: updateMutation.isPending,
      disabled: !loaded,
    }
  } else if (shownFailure === 'email-taken') {
    primary = {
      label: <Trans>Почати з іншим email</Trans>,
      onClick: startWithOtherEmail,
      testId: 'user-create-other-email',
    }
  } else if (shownFailure === 'exists') {
    primary = {
      label: <Trans>Показати в списку</Trans>,
      onClick: showInList,
      testId: 'user-create-show-in-list',
    }
  } else if (shownFailure === 'unknown') {
    primary = {
      label: <Trans>Спробувати ще раз</Trans>,
      // The same request: the first one may have been carried out.
      onClick: () =>
        createMutation.variables &&
        createMutation.mutate({ ...createMutation.variables, afterUnknown: true }),
      testId: 'user-create-retry',
    }
  } else if (lastStep) {
    primary = {
      label:
        value.role === 'DROP' ? <Trans>Створити дропа</Trans> : <Trans>Створити користувача</Trans>,
      onClick: () => create(),
      testId: 'user-dialog-submit',
      pending: createMutation.isPending,
      track: 'user-create',
    }
  } else {
    primary = { label: <Trans>Далі</Trans>, onClick: next, testId: 'wizard-next-btn' }
  }
  const back: PanelAction | undefined =
    // Only a create has steps after the first.
    !createdUserId && !managerViewer && step > 1 && shownFailure !== 'exists'
      ? {
          label: <Trans>Назад</Trans>,
          onClick: () => setStep((step - 1) as CreateStep),
          testId: 'wizard-back-btn',
          disabled: busy,
        }
      : undefined

  const on = (at: CreateStep) => isEdit || managerViewer || step === at
  const sections = { form, isCreate }
  // Stryker disable next-line ObjectLiteral,StringLiteral: equivalent, a create asks neither of the two questions that read it
  const stored = editingUser ?? { displayName: '', email: '' }

  return (
    <>
      <UserFormPanel
        open={open}
        onRequestClose={requestClose}
        busy={busy}
        docked={docked}
        dirty={dirty}
        title={isCreate ? t`Створення` : t`Редагувати`}
        description={isCreate ? t`Новий користувач` : t`Редагувати користувача`}
        // After a request has been sent there is nothing left to cancel.
        closeLabel={
          createdUserId || busy || failure !== null || updateMutation.isError
            ? t`Закрити`
            : t`Скасувати`
        }
        status={busy ? (createMutation.isPending ? t`Створюємо` : t`Зберігаємо`) : null}
        back={back}
        secondary={secondary}
        primary={primary}
      >
        <div ref={body}>
          {onResult ? (
            <CreateResult value={value} teams={data.dropTeamsForJoin} noTemplate={noTemplate} />
          ) : createdUserId ? (
            <>
              {contractMutation.isError ? (
                <ContractFailure
                  key={contractMutation.submittedAt}
                  error={contractMutation.error}
                />
              ) : null}
              <ContractStep
                body={typedContract ?? contract.data?.bodyMarkdown ?? null}
                loadFailed={contract.isError}
                onRetry={() => void contract.refetch()}
                onBodyChange={setTypedContract}
                readOnly={busy}
              />
            </>
          ) : (
            <FormIssuesContext value={issues}>
              {shownFailure ? (
                <CreateFailureAlert
                  key={createMutation.submittedAt}
                  failure={shownFailure}
                  error={createMutation.error}
                  drop={value.role === 'DROP'}
                  email={value.email}
                  personalEmail={value.role === 'DROP' ? '' : value.personalEmail}
                  onOtherEmail={startWithOtherEmail}
                  onWithoutPersonal={createWithoutPersonal}
                />
              ) : null}
              {updateMutation.isError && !emailRefused ? (
                <EditFailureAlert key={updateMutation.submittedAt} error={updateMutation.error} />
              ) : null}
              {loadFailed ? (
                <FormAlert
                  testId="user-edit-load-failed"
                  title={<Trans>Не вдалося завантажити профіль</Trans>}
                  actions={[
                    {
                      label: <Trans>Повторити</Trans>,
                      onClick: retryLoad,
                      testId: 'user-edit-retry-load',
                    },
                  ]}
                >
                  <Trans>Показано лише дані зі списку. Зберегти можна після завантаження.</Trans>
                </FormAlert>
              ) : null}
              {isCreate && !managerViewer ? <CreateWizardStepper current={step} /> : null}
              {/* Every step stays mounted, so what was typed and its messages survive «Назад». */}
              <fieldset disabled={frozen} className={CONTROLS}>
                <div hidden={!on(1)} className="space-y-6">
                  <IdentitySection {...sections} hideTitle={isCreate} managerViewer={managerViewer}>
                    {isEdit ? (
                      <RoleField
                        {...sections}
                        editingUser={editingUser}
                        isSelfAdminEdit={isSelfAdminEdit}
                      />
                    ) : null}
                  </IdentitySection>
                  <ContactsSection form={form} />
                </div>
                <div hidden={!on(2)} className="space-y-6">
                  {isCreate ? (
                    <RoleField {...sections} hrOnly={hrOnly} managerViewer={managerViewer} />
                  ) : null}
                  {isCreate && value.role === 'DROP' ? (
                    <p
                      data-testid="user-dialog-drop-note"
                      className="flex gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm"
                    >
                      <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                      <Trans>
                        Дропу не зберігаються особистий email і мова інтерфейсу з кроку «Особа».
                        Якщо обрати іншу роль, вони повернуться.
                      </Trans>
                    </p>
                  ) : null}
                  {isCreate ? <TeamSection {...sections} {...teamProps()} /> : null}
                  <TechStackSection form={form} />
                </div>
                <div hidden={!on(3)} className="space-y-6">
                  {loaded ? (
                    <>
                      <ContractDataSection {...sections} />
                      <FinanceSection
                        {...sections}
                        canSetManagerShare={isAdmin}
                        editingUser={editingUser}
                      />
                      {managerViewer ? null : <PaymentRequisitesSection form={form} />}
                    </>
                  ) : loadFailed ? null : (
                    <div className="space-y-4" data-testid="user-edit-loading">
                      <Skeleton className="h-11 w-full" />
                      <Skeleton className="h-11 w-full" />
                      <Skeleton className="h-11 w-full" />
                    </div>
                  )}
                  {isEdit ? <TeamSection {...sections} {...teamProps()} /> : null}
                </div>
              </fieldset>
            </FormIssuesContext>
          )}
        </div>
      </UserFormPanel>

      <LeaveConfirm
        open={open && confirm?.kind === 'leave'}
        reason={
          createdUserId
            ? 'contract'
            : isEdit
              ? // Stryker disable next-line StringLiteral: equivalent, `edit` is the reason the question falls back to
                'edit'
              : failure === 'unknown'
                ? 'unknown'
                : 'create'
        }
        email={value.email}
        onStay={() => setConfirm(null)}
        onLeave={onClose}
      />
      <EmailConfirm
        open={open && confirm?.kind === 'email'}
        name={stored.displayName}
        was={stored.email}
        now={value.email}
        onCancel={() => setConfirm(null)}
        onConfirm={() =>
          // Stryker disable next-line ConditionalExpression,OptionalChaining: equivalent, this button is there only for that question; it narrows the type
          confirm?.kind === 'email' && confirmMoney(confirm.request, confirm.money)
        }
      />
      <MoneyConfirm
        open={open && confirm?.kind === 'money'}
        name={stored.displayName}
        // Stryker disable next-line ArrayDeclaration: equivalent, the closed question draws no rows
        changes={confirm?.kind === 'money' ? confirm.money : []}
        onCancel={() => setConfirm(null)}
        onConfirm={() =>
          // Stryker disable next-line ConditionalExpression,OptionalChaining: equivalent, this button is there only for that question; it narrows the type
          confirm?.kind === 'money' && confirmMoney(confirm.request, [])
        }
      />
    </>
  )

  function teamProps() {
    return {
      isEdit,
      hrUsers: data.hrUsers,
      selectedHrIds: team.selectedHrIds,
      handleHrChange: (ids: string[]) => {
        setHrTouched(true)
        team.setSelectedHrIds(ids)
      },
      hrError: issues.hrIds,
      vacantDropTeams: data.vacantDropTeams,
      availableJuniorProjects: data.availableJuniorProjects,
      juniorActiveProjects: data.juniorActiveProjects,
      onClose: requestClose,
    }
  }
}

function CreateFailureAlert({
  failure,
  error,
  drop,
  email,
  personalEmail,
  onOtherEmail,
  onWithoutPersonal,
}: {
  failure: NonNullable<ReturnType<typeof createFailure>>
  error: unknown
  drop: boolean
  email: string
  personalEmail: string
  onOtherEmail: () => void
  onWithoutPersonal: () => void
}) {
  const { t } = useLingui()
  if (failure === 'exists') {
    return (
      <FormAlert
        tone="notice"
        testId="user-create-exists"
        title={<Trans>Схоже, цього користувача вже створено</Trans>}
      >
        <Trans>
          Користувач з email {email} уже є в списку. Перевірте його, перш ніж створювати ще раз.
        </Trans>
      </FormAlert>
    )
  }
  if (failure === 'unknown') {
    return (
      <FormAlert
        testId="user-create-unknown"
        title={
          drop ? (
            <Trans>Невідомо, чи дропа створено</Trans>
          ) : (
            <Trans>Невідомо, чи користувача створено</Trans>
          )
        }
      >
        <Trans>
          Відповідь не надійшла. Введене залишилось у формі. Другого користувача з цим email
          створити не можна: якщо його вже створено, «Спробувати ще раз» це покаже.
        </Trans>
      </FormAlert>
    )
  }
  if (failure === 'email-taken') {
    return (
      <FormAlert testId="user-create-email-taken" title={<Trans>Цей email уже зайнятий</Trans>}>
        <Trans>
          Нічого не створено: користувач з email {email} уже є. Введене залишилось у формі.
        </Trans>
      </FormAlert>
    )
  }
  if (failure === 'address-taken') {
    return (
      <FormAlert
        testId="user-create-address-taken"
        title={<Trans>Адреса вже належить іншому користувачу</Trans>}
        actions={[
          {
            label: <Trans>Почати з іншим email</Trans>,
            onClick: onOtherEmail,
            testId: 'user-create-other-email',
          },
          ...(personalEmail
            ? [
                {
                  label: <Trans>Створити без особистого email</Trans>,
                  onClick: onWithoutPersonal,
                  testId: 'user-create-without-personal',
                },
              ]
            : []),
        ]}
      >
        {personalEmail ? (
          <Trans>
            Нічого не створено. {email} або особистий email {personalEmail} уже використовує інший
            користувач. Введене залишилось у формі.
          </Trans>
        ) : (
          <Trans>
            Нічого не створено. {email} уже використовує інший користувач. Введене залишилось у
            формі.
          </Trans>
        )}
      </FormAlert>
    )
  }
  return (
    <FormAlert
      testId="user-create-failed"
      title={
        drop ? (
          <Trans>Не вдалося створити дропа</Trans>
        ) : (
          <Trans>Не вдалося створити користувача</Trans>
        )
      }
    >
      {getApiErrorMessage(error, t`Сервер відхилив запит.`)}{' '}
      <Trans>Нічого не створено, введене залишилось у формі.</Trans>
    </FormAlert>
  )
}

/** Both addresses of a request: a refusal of them is over once either is changed. */
function addressesOf(value: { email: string; personalEmail: string }): string {
  return `${value.email} ${value.personalEmail}`
}

function EditFailureAlert({ error }: { error: unknown }) {
  const { t } = useLingui()
  if (error instanceof ManagerShareNotSavedError) {
    return (
      <FormAlert
        testId="user-edit-share-failed"
        title={<Trans>Профіль збережено, але частку менеджера не збережено</Trans>}
      >
        {getApiErrorMessage(error.original, t`Спробуйте зберегти частку ще раз`)}
      </FormAlert>
    )
  }
  if (isUnknownOutcome(error)) {
    return (
      <FormAlert testId="user-edit-unknown" title={<Trans>Невідомо, чи зміни збережено</Trans>}>
        <Trans>Відповідь не надійшла. Введене залишилось у формі, збережіть ще раз.</Trans>
      </FormAlert>
    )
  }
  return (
    <FormAlert testId="user-edit-failed" title={<Trans>Не вдалося зберегти зміни</Trans>}>
      {getApiErrorMessage(error, t`Дані залишилися у формі, спробуйте ще раз.`)}
    </FormAlert>
  )
}

function ContractFailure({ error }: { error: unknown }) {
  const { t } = useLingui()
  return error instanceof ContractNotReadyError ? (
    <FormAlert
      testId="user-contract-ready-failed"
      title={<Trans>Не вдалося позначити контракт готовим до підписання</Trans>}
    >
      {getApiErrorMessage(error.original, t`Текст збережено як чернетку. Спробуйте ще раз.`)}
    </FormAlert>
  ) : (
    <FormAlert
      testId="user-contract-save-failed"
      title={<Trans>Не вдалося зберегти контракт</Trans>}
    >
      {getApiErrorMessage(error, t`Текст залишився в редакторі. Спробуйте ще раз.`)}
    </FormAlert>
  )
}
