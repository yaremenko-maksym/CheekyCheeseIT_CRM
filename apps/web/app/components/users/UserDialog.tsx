import { useForm, useStore } from '@tanstack/react-form'
import { useNavigate } from '@tanstack/react-router'
import { Info } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import type { UserProfileDto } from '@crm/shared'
import { Skeleton } from '@/components/ui/skeleton'
import { useEmployeeContract } from '@/components/user-profile/contract/useEmployeeContract'
import { useAuth } from '@/context/auth'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { getApiErrorCode } from '@/lib/axios-utils'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { CreateWizardStepper } from './CreateWizardStepper'
import { FormIssuesContext, type FormIssues } from './form-issues'
import { LockNote } from './section'
import { ContactsSection } from './user-dialog/ContactsSection'
import { ContractDataSection } from './user-dialog/ContractDataSection'
import { ContractStep } from './user-dialog/ContractStep'
import { CreateResult, type CreatedUser } from './user-dialog/CreateResult'
import { firstBrokenStep, issuesUpTo, type CreateStep } from './user-dialog/create-steps'
import { FinanceSection } from './user-dialog/FinanceSection'
import { FormAlert } from './user-dialog/FormAlert'
import { buildUserDialogDefaults, isFormChanged } from './user-dialog/form-defaults'
import {
  addressesOf,
  ContractFailure,
  CreateFailureAlert,
  EditFailureAlert,
  EmailHolderNotice,
} from './user-dialog/FormFailures'
import { IdentitySection, RoleField } from './user-dialog/IdentitySection'
import { moneyChanges, type MoneyChange } from './user-dialog/money-changes'
import { PaymentRequisitesSection } from './user-dialog/PaymentRequisitesSection'
import {
  createRequest,
  editRequest,
  mergeEdits,
  type EditRequest,
  type UserFormValue,
} from './user-dialog/requests'
import { TeamSection } from './user-dialog/TeamSection'
import { TechStackSection } from './user-dialog/TechStackSection'
import { useArchivedHolder } from './user-dialog/useArchivedHolder'
import { useEditingUser } from './user-dialog/useEditingUser'
import { useTeamSelection } from './user-dialog/useTeamSelection'
import { useUserDialogData } from './user-dialog/useUserDialogData'
import {
  createFailure,
  isUnknownOutcome,
  useUserDialogMutations,
} from './user-dialog/useUserDialogMutations'
import {
  EmailConfirm,
  LeaveConfirm,
  MoneyConfirm,
  type LeaveReason,
} from './user-dialog/UserFormConfirms'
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

/** What the server has, as far as this form knows: a change is judged against it (H-1). */
interface Saved {
  user: UserProfileDto | null
  values: UserFormValue
  hrIds: string[]
}

/** The saved values of a user this form created, in the shape an edit is judged by. */
const asStored = (id: string, values: UserFormValue) =>
  ({ ...values, id }) as unknown as UserProfileDto

type Confirm =
  { kind: 'leave' } | { kind: 'email' | 'money'; request: EditRequest; money: MoneyChange[] }

/**
 * Create: three steps with one POST at the end, then the result and, on demand, the contract. The
 * way back leads to the same steps; from there every «Далі» with changes is one PATCH.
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
  // Whoever opened the form; a later write asks that it is still they who send it.
  const [viewerId] = useState(me?.id)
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
  const [created, setCreated] = useState<CreatedUser | null>(null)
  const createdUserId = created?.id ?? null
  /** After the create: its result, the contract, or the steps again. */
  const [screen, setScreen] = useState<'steps' | 'result' | 'contract'>('steps')
  // Asked once, on purpose: the first load of a contract creates its draft.
  const [contractAsked, setContractAsked] = useState(false)
  const [typedContract, setTypedContract] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)

  const contract = useEmployeeContract(contractAsked && created ? created.id : undefined)
  const noTemplate = getApiErrorCode(contract.error) === 'CONTRACT_TEMPLATE_MISSING'

  const { createMutation, contractMutation, updateMutation } = useUserDialogMutations({
    managerViewer,
    viewerId,
    createdUserId,
    onCreated: (id, { request, values, hrIds }) => {
      setCreated({
        id,
        salaryUsd: 'monthlySalary' in request.body ? request.body.monthlySalary : undefined,
        seniorSharePercent: values.seniorSharePercent,
      })
      markSaved({ user: asStored(id, values), values, hrIds })
      setScreen('result')
    },
    onSaved: ({ seniorSharePercent }, { userId, request, values, hrIds }) => {
      setCreated((was) => ({
        id: userId,
        salaryUsd: request.monthlySalary === undefined ? was?.salaryUsd : request.monthlySalary,
        seniorSharePercent,
      }))
      markSaved({ user: asStored(userId, values), values, hrIds })
      goOn()
    },
    onMaybeSaved: ({ userId, values, hrIds }) =>
      setMaybeSaved((all) => [
        ...all,
        { user: { ...saved.user, ...asStored(userId, values) }, values, hrIds },
      ]),
    onClose,
  })

  const [saved, setSaved] = useState<Saved>(() => ({
    user: editingUser,
    values: buildUserDialogDefaults(editingUser, { hrOnly }),
    hrIds: [],
  }))
  /** What unanswered saves may have written since: a field is unchanged only if it equals all of it. */
  const [maybeSaved, setMaybeSaved] = useState<Saved[]>([])
  const markSaved = (next: Saved) => {
    setSaved(next)
    setMaybeSaved([])
    setHrTouched(false)
  }
  const form = useForm({ defaultValues: saved.values })
  const value = useStore(form.store, (s) => s.values)
  const changed = isFormChanged(value, saved.values) || hrTouched || maybeSaved.length > 0

  // The full profile fills what the list row does not carry (requisites, salary, legal data).
  useEffect(() => {
    if (fullProfileLoadedId === null) return
    const values = buildUserDialogDefaults(editingUser, { hrOnly })
    form.reset(values)
    markSaved({ user: editingUser, values, hrIds: [] })
    // Only when the profile lands: a reset on another change would wipe what was typed since.
  }, [fullProfileLoadedId])

  // ── What blocks the form, and what the last request ended with ────────────
  const body = useRef<HTMLDivElement>(null)
  const rates = { exchangeRates: data.exchangeRates, ratesFailed: data.ratesFailed }
  const checkEdit = () => {
    const against = ({ user, hrIds }: Saved, seededTeam: { hrIds: string[] } | null = { hrIds }) =>
      editRequest(value, {
        ...rates,
        editingUser: user as UserProfileDto,
        hrIds: team.selectedHrIds,
        seededTeam,
        canSetManagerShare: isAdmin,
      })
    if (!saved.user) return null
    return mergeEdits(
      created ? against(saved) : against(saved, team.seededTeamRef.current),
      ...maybeSaved.map((one) => against(one)),
    )
  }
  const checkCreate = (from = value) =>
    createRequest(from, { ...rates, hrIds: team.selectedHrIds, managerViewer })
  /** After the create too the form must stay one that could be created: a PATCH clears nothing. */
  const current = isCreate ? checkCreate() : checkEdit()

  const failure = createMutation.isError
    ? createFailure(createMutation.error, createMutation.variables.afterUnknown)
    : null
  // A refused address is news only while it is the one in the form.
  const otherAddresses =
    createMutation.isError && addressesOf(createMutation.variables.values) !== addressesOf(value)
  const shownFailure =
    otherAddresses && (failure === 'email-taken' || failure === 'address-taken') ? null : failure
  const emailRefused =
    // Stryker disable next-line ConditionalExpression: equivalent, without an error there is no refusal either; it narrows `variables`
    updateMutation.isError &&
    ['email-taken', 'address-taken'].includes(createFailure(updateMutation.error, false)) &&
    updateMutation.variables.request.email === value.email.trim()

  const rateRetry =
    current?.rateMissing && (data.ratesFailed || data.ratesRetried)
      ? { run: data.retryRates, pending: !data.ratesFailed }
      : undefined
  const issues: FormIssues = {
    // Stryker disable next-line OptionalChaining: equivalent, an edit always has its user; the type does not say so
    ...(checkedStep !== 0 && current && issuesUpTo(current.issues, isEdit ? 3 : checkedStep)),
    // Said at once: without the rate the amount in USD beside the field is missing too.
    ...(rateRetry && { monthlySalary: current?.issues.monthlySalary }),
    ...(emailRefused && { email: t`Цей email уже зайнятий. Введіть інший` }),
  }

  const busy = createMutation.isPending || updateMutation.isPending || contractMutation.isPending
  // While nobody knows whether the user exists, a resend must carry exactly what was sent.
  const frozen = busy || !loaded || failure === 'unknown' || failure === 'exists'
  const contractChanged =
    // Stryker disable next-line OptionalChaining: equivalent, there is a typed text only over a loaded one
    typedContract !== null && typedContract !== contract.data?.bodyMarkdown
  const dirty = contractChanged || (changed && failure !== 'exists')
  const leaving = useLeaveGuard(open && (dirty || busy))

  const archived = useArchivedHolder(
    value.email,
    (shownFailure === 'email-taken' && !managerViewer) || emailRefused,
  )
  const holder = archived && {
    name: archived.displayName,
    onOpen: () => void navigate({ to: '/profile/$userId', params: { userId: archived.id } }),
  }

  const showFirstIssue = () => requestAnimationFrame(() => focusFirstInvalid(body.current))

  // ── Actions ───────────────────────────────────────────────────────────────
  const create = (from = value) => {
    const checked = checkCreate(from)
    if (checked.request) {
      createMutation.mutate({
        request: checked.request,
        values: from,
        hrIds: team.selectedHrIds,
        afterUnknown: false,
      })
      return
    }
    setCheckedStep(3)
    setStep(firstBrokenStep(checked.issues) ?? 3)
    showFirstIssue()
  }

  const goOn = () => {
    if (step === 3) setScreen('result')
    else setStep((step + 1) as CreateStep)
  }

  const next = () => {
    setCheckedStep(step)
    if (firstBrokenStep(issuesUpTo(checkCreate().issues, step)) !== null) {
      showFirstIssue()
      return
    }
    // A later step that is still broken is saved from there, together with this one.
    const request = created && changed && checkCreate().request ? checkEdit()?.request : null
    if (request) confirmMoney(request, moneyOf(request))
    else goOn()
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
    if (!request || emailRefused) {
      showFirstIssue()
      return
    }
    const money = moneyOf(request)
    if (request.email !== undefined) setConfirm({ kind: 'email', request, money })
    else confirmMoney(request, money)
  }
  // «Було» is what the server has now, which may be newer than what the form started from.
  const moneyOf = (request: EditRequest) => {
    const user = created ? saved.user : editingUser
    // Stryker disable next-line ConditionalExpression,ArrayDeclaration: equivalent, a request exists only for a user; the type does not say so
    return user ? moneyChanges(request, value, user) : []
  }
  const confirmMoney = (request: EditRequest, money: MoneyChange[]) => {
    if (money.length > 0) {
      setConfirm({ kind: 'money', request, money })
      return
    }
    setConfirm(null)
    // Stryker disable next-line ConditionalExpression: equivalent, a request exists only for a user; it narrows the type
    if (!saved.user) return
    updateMutation.mutate({
      userId: saved.user.id,
      request,
      values: value,
      hrIds: team.selectedHrIds,
      created: created !== null,
      afterUnknown: updateMutation.isError && isUnknownOutcome(updateMutation.error),
    })
  }

  const endContract = (ready: boolean) =>
    contractMutation.mutate({ body: contractChanged ? typedContract : null, ready })

  const requestClose = () => {
    if (busy) return
    if (dirty) setConfirm({ kind: 'leave' })
    else onClose()
  }

  const leaveReason: LeaveReason = busy
    ? 'writing'
    : contractChanged
      ? 'contract'
      : created
        ? 'created'
        : isEdit
          ? 'edit'
          : failure === 'unknown'
            ? 'unknown'
            : 'create'

  const showInList = () => {
    onClose()
    void navigate({ to: '/users', search: { q: value.email, status: 'all' } })
  }

  // ── Footer ────────────────────────────────────────────────────────────────
  const onContract = screen === 'contract' && !noTemplate
  const onResult = screen !== 'steps' && !onContract
  const lastStep = isCreate && (managerViewer || step === 3)
  let primary: PanelAction
  let secondary: PanelAction | undefined
  if (onResult) {
    primary = { label: <Trans>Готово</Trans>, onClick: requestClose, testId: 'user-create-done' }
    if (!noTemplate) {
      secondary = {
        label: <Trans>Додати контракт</Trans>,
        onClick: () => {
          setContractAsked(true)
          setScreen('contract')
        },
        testId: 'user-create-add-contract',
      }
    }
  } else if (onContract) {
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
  } else if (created) {
    primary = {
      label: <Trans>Далі</Trans>,
      onClick: next,
      testId: 'wizard-next-btn',
      pending: updateMutation.isPending,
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
  const goBack = () => {
    if (onContract) setScreen('result')
    else if (onResult) setScreen('steps')
    else setStep((step - 1) as CreateStep)
  }
  const back: PanelAction | undefined =
    // Only a create has steps after the first.
    screen !== 'steps' || (!managerViewer && step > 1 && shownFailure !== 'exists')
      ? {
          label: <Trans>Назад</Trans>,
          onClick: goBack,
          testId: 'wizard-back-btn',
          disabled: busy,
        }
      : undefined

  const on = (at: CreateStep) => isEdit || managerViewer || step === at
  const sections = { form, isCreate }
  const stored = editingUser ?? saved.values

  return (
    <>
      <UserFormPanel
        open={open}
        onRequestClose={requestClose}
        busy={busy}
        docked={docked}
        dirty={dirty}
        title={isCreate ? t`Створення` : t`Редагувати`}
        name={isCreate ? t`Новий користувач` : t`Редагувати користувача`}
        // After a request has been sent there is nothing left to cancel.
        closeLabel={
          created || busy || failure !== null || updateMutation.isError ? t`Закрити` : t`Скасувати`
        }
        status={busy ? (createMutation.isPending ? t`Створюємо` : t`Зберігаємо`) : null}
        back={back}
        secondary={secondary}
        primary={primary}
      >
        <div ref={body}>
          {onResult && created ? (
            <CreateResult
              value={value}
              created={created}
              teams={data.dropTeamsForJoin}
              noTemplate={noTemplate}
            />
          ) : onContract ? (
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
                  holder={holder}
                  onOtherEmail={startWithOtherEmail}
                  onWithoutPersonal={createWithoutPersonal}
                />
              ) : null}
              {updateMutation.isError && !emailRefused ? (
                <EditFailureAlert key={updateMutation.submittedAt} error={updateMutation.error} />
              ) : null}
              {emailRefused && holder ? <EmailHolderNotice holder={holder} /> : null}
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
                {created && step < 3 ? (
                  <LockNote>
                    <Trans>
                      Запит на створення вже надіслано, тому email, роль і команду тут не змінити.
                      Потрібен інший email? Закрийте форму й створіть нового користувача.
                    </Trans>
                  </LockNote>
                ) : null}
                <div hidden={!on(1)} className="space-y-6">
                  <IdentitySection
                    {...sections}
                    hideTitle={isCreate}
                    managerViewer={managerViewer}
                    locked={created !== null}
                  >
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
                    <RoleField
                      {...sections}
                      hrOnly={hrOnly}
                      managerViewer={managerViewer}
                      locked={created !== null}
                    />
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
                        rateRetry={rateRetry}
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
        open={open && (confirm?.kind === 'leave' || leaving.status === 'blocked')}
        reason={leaveReason}
        email={value.email}
        onStay={() => {
          setConfirm(null)
          leaving.reset?.()
        }}
        onLeave={() => {
          onClose()
          leaving.proceed?.()
        }}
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
      locked: created
        ? {
            dropTeam: data.dropTeamsForJoin?.find((one) => one.id === value.dropTeamId)?.name,
            project: projectName(data.projects?.find((one) => one.id === value.projectId)),
          }
        : undefined,
    }
  }
}

const projectName = (project: { companyName: string; name: string } | undefined) =>
  project && `${project.companyName}: ${project.name}`
