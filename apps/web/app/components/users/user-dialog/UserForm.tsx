import { useForm, useStore } from '@tanstack/react-form'
import { useNavigate } from '@tanstack/react-router'
import { Info } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { UserProfileDto } from '@crm/shared'
import { HeldFieldset } from '@/components/users/HeldFieldset'
import { Skeleton } from '@/components/ui/skeleton'
import { useEmployeeContract } from '@/components/user-profile/contract/useEmployeeContract'
import { useAuth } from '@/context/auth'
import { useDoublePress } from '@/hooks/use-double-press'
import { useOpenForm } from '@/components/users/open-form'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
import { getApiErrorCode } from '@/lib/axios-utils'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { useDeviceClass } from '@/hooks/use-device-class'
import { checkWrite, dropWrite, mayStillRun, useContainerWrite } from '@/lib/user-writes'
import { CreateWizardStepper } from '../CreateWizardStepper'
import {
  FieldNotesContext,
  FormIssuesContext,
  type FieldNotes,
  type FormIssues,
} from '../form-issues'
import { ContactsSection } from './ContactsSection'
import { ContractDataSection } from './ContractDataSection'
import { ContractStep } from './ContractStep'
import { CreateResult, type CreatedUser } from './CreateResult'
import { firstBrokenStep, issuesUpTo, type CreateStep } from './create-steps'
import { conflictNotes } from './edit-outcome'
import { FinanceSection } from './FinanceSection'
import { FormAlert } from './FormAlert'
import { buildUserDialogDefaults, isFormChanged } from './form-defaults'
import { isPhoneEmpty } from './validation'
import {
  addressesOf,
  ContractFailure,
  CreateFailureAlert,
  EditFailureAlert,
  ConflictNotice,
  EmailHolderNotice,
  HeldNotice,
} from './FormFailures'
import { IdentitySection, RoleField } from './IdentitySection'
import { moneyChanges, type MoneyChange } from './money-changes'
import { PaymentRequisitesSection } from './PaymentRequisitesSection'
import {
  createRequest,
  editRequest,
  mergeEdits,
  type EditRequest,
  type UserFormValue,
} from './requests'
import { TeamSection } from './TeamSection'
import { TechStackSection } from './TechStackSection'
import { useArchivedHolder } from './useArchivedHolder'
import { useEditingUser } from './useEditingUser'
import { useTeamSelection } from './useTeamSelection'
import { fieldRefusals } from './server-issues'
import { useUserDialogData } from './useUserDialogData'
import {
  createFailure,
  ManagerShareNotSavedError,
  useUserDialogMutations,
  type EditSubmit,
} from './useUserDialogMutations'
import { EmailConfirm, LeaveConfirm, MoneyConfirm, type LeaveReason } from './UserFormConfirms'
import { TOUCH_CONTROLS } from '../section'
import { UserFormPanel, type PanelAction } from './UserFormPanel'

const CONTROLS = `min-w-0 space-y-6 ${TOUCH_CONTROLS}`

/** What the server has, as far as this form knows: a change is judged against it (H-1). */
interface Saved {
  user: UserProfileDto | null
  values: UserFormValue
  hrIds: string[]
  /** What the server had: only what differs from it is sent (R4-H-3). */
}

/** What the request carried, in the shape an edit is judged by: nothing else can have landed. */
/** Leads to a group; on a phone and a tablet the focus would open the keyboard. */
function showGroup(form: HTMLElement | null, group: EditGroup, focuses: boolean): void {
  const at = form?.querySelector(`[data-group="${group}"]`)
  if (focuses) {
    at?.querySelector<HTMLElement>('input, button')!.focus({ preventScroll: true })
  }
  at?.scrollIntoView({ block: 'start' })
}

const asStored = ({ request, values }: Pick<EditSubmit, 'request' | 'values'>) =>
  Object.fromEntries(
    Object.entries(values).filter(([field]) => request[field as keyof EditRequest] !== undefined),
  ) as Partial<UserProfileDto>

type Confirm =
  | { kind: 'leave'; go: () => void }
  | { kind: 'email' | 'money'; request: EditRequest; money: MoneyChange[] }

/**
 * Create: three steps with one POST at the end, then the result and, on demand, the contract.
 * Edit: one form; a changed email and changed money are confirmed before the PATCH.
 */
/** A group of the edit form that «Змінити» of a profile section leads to. */
export type EditGroup = 'work' | 'money' | 'requisites'

export function UserForm({
  id,
  open,
  listUser,
  hrOnly,
  docked,
  startAt,
  onClose: closeContainer,
  onReopen,
}: {
  /** Names the form among the unsettled writes (`lib/user-writes.ts`). */
  id: string
  open: boolean
  listUser: UserProfileDto | null
  hrOnly: boolean
  docked: boolean
  startAt?: EditGroup | undefined
  onClose: () => void
  /** Brings this same form back, with everything typed in it. */
  onReopen: () => void
}) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const device = useDeviceClass()
  const { user: me } = useAuth()
  // Whoever opened the form; a later write asks that it is still they who send it.
  const [viewerId] = useState(me?.id)
  const isEdit = listUser !== null
  const isCreate = !isEdit
  const isAdmin = me?.role === 'ADMIN'
  // manager-role plan PR 3: a MANAGER creates through the MANAGER create API, §5 roles, no payout
  // requisites or personal email, and no contract step (its endpoints are ADMIN-only).
  const managerViewer = isCreate && me?.role === 'MANAGER'

  // Its unsettled write. The form can close while one runs; then it waits hidden for the outcome.
  const { write, isOpen } = useContainerWrite(id, open)
  // A write that ends after the form was closed must not close what is open by then.
  const onClose = () => {
    if (isOpen.current) closeContainer()
  }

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

  const [created, setCreated] = useState<CreatedUser | null>(null)
  const createdUserId = created?.id ?? null
  const data = useUserDialogData({ open, isCreate, isEdit, editingUser, createdUserId })
  const team = useTeamSelection({
    editingUser,
    allTeams: data.allTeams,
    hrUsers: data.hrUsers,
    isCreate,
    isEdit,
    // Mounted once per opening: a form that comes back keeps the HR picked in it.
    open: true,
  })
  const [hrTouched, setHrTouched] = useState(false)

  const [step, setStep] = useState<CreateStep>(1)
  /** The last step «Далі» was pressed on; the issues up to it are shown and follow every change. */
  const [checkedStep, setCheckedStep] = useState<0 | CreateStep>(0)
  /** Once created: the contract in place of the result. */
  const [contractShown, setContractShown] = useState(false)
  // Asked once, on purpose: the first load of a contract creates its draft.
  const [contractAsked, setContractAsked] = useState(false)
  const [typedContract, setTypedContract] = useState<string | null>(null)
  const [confirm, showConfirm] = useState<Confirm | null>(null)
  const presses = useDoublePress()
  const setConfirm = (next: Confirm | null) => {
    presses.changed()
    showConfirm(next)
  }

  const contract = useEmployeeContract(contractAsked && created ? created.id : undefined)
  const noTemplate = getApiErrorCode(contract.error) === 'CONTRACT_TEMPLATE_MISSING'

  const { createMutation, contractMutation, updateMutation } = useUserDialogMutations({
    writeId: id,
    isOpen: () => isOpen.current,
    onReopen,
    managerViewer,
    viewerId,
    createdUserId,
    onUnchanged: () => setChecked(true),
    onConflict: (submit, user, payout = false) => setNow({ submit, user, payout }),
    onStartAgain: () => {
      createMutation.reset()
      setStep(1)
    },
    onCreated: (id, { request, values, hrIds }) => {
      setCreated({
        id,
        salaryUsd: 'monthlySalary' in request.body ? request.body.monthlySalary : undefined,
        seniorSharePercent: values.seniorSharePercent,
      })
      markSaved({ user: null, values, hrIds })
    },
    onProfileSaved: (answer, { request, values, hrIds }, share) => {
      const { managerSharePercent } = values
      // Without an answer the server has what was sent, the share only if that was saved too.
      const sent = asStored({ request, values })
      if (share !== 'saved') delete sent.managerSharePercent
      const user = { ...(saved.user as UserProfileDto), ...(answer ?? sent) }
      const stored = answer
        ? // Stryker disable next-line ObjectLiteral: equivalent, `hrOnly` picks a role only for a user who has none yet
          buildUserDialogDefaults(user, { hrOnly })
        : {
            ...values,
            managerSharePercent:
              share === 'saved' ? managerSharePercent : saved.values.managerSharePercent,
          }
      form.reset(stored)
      // A touched field keeps its value when the defaults of the form change with the next render.
      form.setFieldValue('managerSharePercent', managerSharePercent)
      markSaved({ user, values: stored, hrIds })
      team.hrIdsSaved(hrIds)
      if (share === 'unanswered') {
        setMaybeSaved([{ user: { ...user, managerSharePercent }, values, hrIds }])
      }
    },
    onMaybeSaved: ({ request, values, hrIds }) =>
      setMaybeSaved((all) => [
        ...all,
        {
          user: { ...(saved.user as UserProfileDto), ...asStored({ request, values }) },
          values,
          hrIds,
        },
      ]),
    onClose,
  })

  const [saved, setSaved] = useState<Saved>(() => ({
    user: editingUser,
    values: buildUserDialogDefaults(editingUser, { hrOnly }),
    // Stryker disable next-line ArrayDeclaration: equivalent, before the first save the seeded team is asked, not this
    hrIds: [],
  }))
  /** What unanswered saves may have written since: a field is unchanged only if it equals all of it. */
  const [maybeSaved, setMaybeSaved] = useState<Saved[]>([])
  const markSaved = (next: Saved) => {
    setSaved(next)
    setMaybeSaved([])
    setHrTouched(false)
  }
  /** «Перевірити» found that nothing was saved. */
  // Stryker disable next-line BooleanLiteral: equivalent, every save sets it before anything reads it
  const [checked, setChecked] = useState(false)
  /** What was typed and is not what the server has now, by field (R7-02). */
  const [notes, setNotes] = useState<FieldNotes | null>(null)
  /** The notes come from the look at the payout details before the send. */
  // Stryker disable next-line BooleanLiteral: equivalent, whatever sets the notes sets it too
  const [payoutMoved, setPayoutMoved] = useState(false)
  /** How often a save was pressed while the last request may still run: each press says why. */
  const [held, setHeld] = useState(0)
  const form = useForm({ defaultValues: saved.values })
  const value = useStore(form.store, (s) => s.values)
  /** Stored nothing, shown as the default: only the move tells that the default is meant. */
  const dropShareMoved = useStore(form.store, (s) => s.fieldMeta.dropSharePercent?.isDirty === true)
  const changed =
    isFormChanged(value, saved.values) ||
    hrTouched ||
    maybeSaved.length > 0 ||
    // Stryker disable next-line OptionalChaining: equivalent, a create with a drop share has another role than the empty form
    (dropShareMoved && saved.user?.dropSharePercent == null)

  // The full profile fills what the list row does not carry (requisites, salary, legal data).
  const filled = useRef(false)
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression: equivalent, before the profile this resets an untouched form to the values it has
    if (fullProfileLoadedId === null) return
    // A later answer fills only a form nobody has changed.
    if (filled.current && changed) return
    filled.current = true
    // Stryker disable next-line ObjectLiteral: equivalent, `hrOnly` picks a role only for a user who has none yet
    const values = buildUserDialogDefaults(editingUser, { hrOnly })
    // What was typed over the list row stays.
    const now = form.state.values
    const typed = (Object.keys(now) as (keyof UserFormValue)[]).filter(
      (field) =>
        form.getFieldMeta(field)?.isDirty &&
        now[field] !== saved.values[field] &&
        // An empty phone field writes the bare dial code into the form by itself.
        (field !== 'phone' || !isPhoneEmpty(now.phone)),
    )
    form.reset(values)
    for (const field of typed) form.setFieldValue(field, now[field])
    // Nothing was sent yet: `markSaved` would forget the HR picked meanwhile.
    // Stryker disable next-line ArrayDeclaration: equivalent, before the first save the seeded team is asked, not this
    setSaved({ user: editingUser, values, hrIds: [] })
  }, [fullProfileLoadedId, editingUser])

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
        dropShareMoved,
        canSetManagerShare: isAdmin,
      })
    // Stryker disable next-line ConditionalExpression: equivalent, asked only for an edit; it narrows the type
    if (!saved.user) return null
    return mergeEdits(
      against(saved, team.seededTeamRef.current),
      ...maybeSaved.map((one) => against(one)),
    )
  }
  const checkCreate = (from = value) =>
    createRequest(from, { ...rates, hrIds: team.selectedHrIds, managerViewer })
  const current = isCreate ? checkCreate() : checkEdit()

  /** The current values in the fields, the person's own ones under them; nothing is sent by itself. */
  const compare = (
    { userId, request, before, values, hrIds }: EditSubmit,
    now: UserProfileDto,
    payout: boolean,
  ) => {
    // Stryker disable next-line ObjectLiteral: equivalent, `hrOnly` picks a role only for a user who has none yet
    const current = buildUserDialogDefaults(now, { hrOnly })
    setNotes(conflictNotes(request, values, now, before))
    setPayoutMoved(payout)
    form.reset(current)
    markSaved({ user: now, values: current, hrIds })
    // It may still land over what is shown now, so what it changed goes with the next save.
    if (mayStillRun(userId)) {
      const { managerSharePercent } = values
      const lost =
        updateMutation.error instanceof ManagerShareNotSavedError
          ? { managerSharePercent }
          : asStored({ request, values })
      setMaybeSaved([{ user: { ...now, ...lost }, values, hrIds }])
    }
    updateMutation.reset()
    dropWrite(id)
  }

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
    // Stryker disable next-line MethodExpression: equivalent, an email input drops the blanks around its value itself
    updateMutation.variables.request.email === value.email.trim()

  const rateRetry =
    // Stryker disable next-line OptionalChaining: equivalent, there is always something to check; the type does not say so
    current?.rateMissing && (data.ratesFailed || data.ratesRetried)
      ? { run: data.retryRates, pending: !data.ratesFailed }
      : undefined
  // What the server refused by field, until that field is changed.
  const refused = createMutation.isError
    ? fieldRefusals(createMutation.error, createMutation.variables, value, team.selectedHrIds)
    : updateMutation.isError
      ? fieldRefusals(updateMutation.error, updateMutation.variables, value, team.selectedHrIds)
      : null
  const issues: FormIssues = {
    ...refused?.issues,
    // Stryker disable next-line OptionalChaining: equivalent, an edit always has its user; the type does not say so
    ...(checkedStep !== 0 && current && issuesUpTo(current.issues, isEdit ? 3 : checkedStep)),
    // Said at once: without the rate the amount in USD beside the field is missing too.
    // Stryker disable next-line OptionalChaining: equivalent, the retry comes from the same check
    ...(rateRetry && { monthlySalary: current?.issues.monthlySalary }),
    ...(emailRefused && { email: t`Цей email уже зайнятий. Введіть інший` }),
  }

  const busy = createMutation.isPending || updateMutation.isPending || contractMutation.isPending
  /** An edit or a contract without an answer: the next step is to ask the server, not to resend. */
  const unsure = write?.state === 'unknown' && write.kind !== 'create'
  // While nobody knows whether the user exists, a resend must carry exactly what was sent.
  const frozen = busy || unsure || failure === 'unknown' || failure === 'exists'
  const contractChanged =
    // Stryker disable next-line OptionalChaining: equivalent, there is a typed text only over a loaded one
    typedContract !== null && typedContract !== contract.data?.bodyMarkdown
  const dirty = contractChanged || (changed && failure !== 'exists') || notes !== null
  // Hidden, it still holds the page while its write is not settled.
  const leaving = useLeaveGuard(open ? dirty || busy : write?.holdsValues === true)

  const archived = useArchivedHolder(
    value.email,
    (shownFailure === 'email-taken' && !managerViewer) || emailRefused,
  )
  const holder = archived && {
    name: archived.displayName,
    onOpen: () => void navigate({ to: '/profile/$userId', params: { userId: archived.id } }),
  }

  const [now, setNow] = useState<{
    submit: EditSubmit
    user: UserProfileDto
    payout: boolean
  } | null>(null)
  useEffect(() => {
    if (!open || !now) return
    setNow(null)
    compare(now.submit, now.user, now.payout)
  }, [open, now])

  const showFirstIssue = () => requestAnimationFrame(() => focusFirstInvalid(body.current))

  // A refusal by field leads to its field, on whatever step it is.
  const refusalAt = createMutation.isError ? createMutation.submittedAt : updateMutation.submittedAt
  useEffect(() => {
    const broken = firstBrokenStep(refused?.issues ?? {})
    if (broken === null) return
    if (isCreate) setStep(broken)
    setRefusals((n) => n + 1)
    // Once for every answer; the fields may change after it.
  }, [refusalAt, createMutation.isError, updateMutation.isError])
  // In a commit of its own: a new step takes the focus for its title first.
  const [refusals, setRefusals] = useState(0)
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression,EqualityOperator: equivalent, a form just opened has no message to go to
    if (refusals > 0) showFirstIssue()
  }, [refusals])

  // The groups are whole only with the full profile.
  useEffect(() => {
    if (!loaded) return
    if (startAt) {
      // Someone is typing already: the form stays where it is.
      if (changed) return
      requestAnimationFrame(() => showGroup(body.current, startAt, device === 'desktop'))
      return
    }
    // At the opening the focus went to «Закрити» (DS-M-5).
    const at = document.activeElement
    if (device === 'desktop' && at!.matches('body, [data-testid="dialog-close"]')) {
      body.current?.querySelector<HTMLElement>('input:not(:disabled)')?.focus()
    }
  }, [loaded])

  // ── Actions ───────────────────────────────────────────────────────────────
  const create = (from = value) => {
    // As in `save`: the rest of a double tap on «Залишитися» creates nobody.
    if (presses.tooSoon()) return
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

  const next = () => {
    // The second press of a double one finds the next step under it.
    if (presses.tooSoon()) return
    setCheckedStep(step)
    if (firstBrokenStep(issuesUpTo(checkCreate().issues, step)) !== null) {
      showFirstIssue()
      return
    }
    // «Створити» comes under the pointer that has just pressed «Далі».
    presses.changed()
    setStep((step + 1) as CreateStep)
  }

  const createWithoutPersonal = () => {
    form.setFieldValue('personalEmail', '')
    create({ ...value, personalEmail: '' })
  }

  const startWithOtherEmail = () => {
    if (presses.tooSoon()) return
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
    // On a phone «Зберегти» lies under the way back of a question: the rest of a double tap on that
    // is not a save.
    if (presses.tooSoon()) return
    setCheckedStep(3)
    // Stryker disable next-line OptionalChaining: equivalent, an edit always has its user; the type does not say so
    const request = checkEdit()?.request
    if (!request || emailRefused) {
      showFirstIssue()
      return
    }
    // A second PATCH must not race one the server may still carry out (R4-H-6).
    // Stryker disable next-line ConditionalExpression: equivalent, a request exists only for a user; it narrows the type
    if (saved.user && mayStillRun(saved.user.id)) {
      setHeld(held + 1)
      return
    }
    const money = moneyOf(request)
    if (request.email !== undefined) setConfirm({ kind: 'email', request, money })
    else confirmMoney(request, money)
  }
  // «Було» is what the server has now, which may be newer than what the form started from.
  const moneyOf = (request: EditRequest) =>
    // Stryker disable next-line ConditionalExpression,ArrayDeclaration: equivalent, a request exists only for a user; the type does not say so
    editingUser ? moneyChanges(request, value, editingUser) : []
  const confirmMoney = (request: EditRequest, money: MoneyChange[]) => {
    if (money.length > 0) {
      setConfirm({ kind: 'money', request, money })
      return
    }
    setConfirm(null)
    // Stryker disable next-line ConditionalExpression: equivalent, a request exists only for a user; it narrows the type
    if (!saved.user) return
    setChecked(false)
    setNotes(null)
    setHeld(0)
    updateMutation.mutate({
      userId: saved.user.id,
      request,
      before: saved.user,
      values: value,
      hrIds: team.selectedHrIds,
    })
  }

  const endContract = (ready: boolean) => {
    // «Зберегти чернетку» stands where «Додати контракт» was pressed, and both buttons lie under
    // «Залишитися»: a double press is not a save.
    if (presses.tooSoon()) return
    setChecked(false)
    contractMutation.mutate({
      body: contractChanged ? typedContract : null,
      ready,
      name: value.displayName,
    })
  }

  // The page a MANAGER creates from has no banners and drops a closed form with its outcome (H-5).
  const closeHeld = managerViewer && busy
  /** `go`: what comes in the place of the form; without it the form only closes. */
  const requestClose = (go: () => void = onClose) => {
    // One question stands over the form at a time.
    if (confirm) return
    // Closing cancels nothing and loses nothing: the outcome comes to the list.
    if (dirty && !busy) setConfirm({ kind: 'leave', go })
    else go()
  }
  // With an unsettled write it stays mounted with all that was typed, and its banner brings it back.
  useOpenForm(open, (go) => (write ? go() : requestClose(go)))

  const leaveReason: LeaveReason = busy
    ? 'writing'
    : failure === 'unknown'
      ? 'unknown'
      : unsure
        ? 'unsaved'
        : contractChanged
          ? 'contract'
          : isEdit
            ? // Stryker disable next-line StringLiteral: equivalent, the question has one text for every other reason
              'edit'
            : 'create'

  const showInList = () => {
    if (presses.tooSoon()) return
    dropWrite(id)
    onClose()
    void navigate({ to: '/users', search: { q: value.email, status: 'all' } })
  }

  // ── Footer ────────────────────────────────────────────────────────────────
  const onContract = contractShown && !noTemplate
  const onResult = created !== null && !onContract
  // Somebody may have marked the contract ready meanwhile: then nothing in it is to change here.
  const final = (contract.data?.status ?? 'DRAFT') !== 'DRAFT' && !busy
  // What comes in the place of «Створити» is not for the second press of a double one.
  useLayoutEffect(() => {
    if (isCreate && (onResult || shownFailure || final)) presses.changed()
  }, [isCreate, onResult, shownFailure, final, presses])
  const lastStep = isCreate && (managerViewer || step === 3)
  let primary: PanelAction
  let secondary: PanelAction | undefined
  if (unsure) {
    primary = {
      label: <Trans>Перевірити</Trans>,
      onClick: () => void checkWrite(id),
      testId: 'user-dialog-check',
      pending: write.checking,
    }
  } else if (onResult || final) {
    primary = {
      label: <Trans>Готово</Trans>,
      onClick: () => {
        if (!presses.tooSoon()) requestClose()
      },
      testId: 'user-create-done',
    }
    if (onResult && !noTemplate) {
      secondary = {
        label: <Trans>Додати контракт</Trans>,
        onClick: () => {
          if (presses.tooSoon()) return
          presses.changed()
          setContractAsked(true)
          setContractShown(true)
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
      onClick: () => {
        if (presses.tooSoon() || !createMutation.variables) return
        createMutation.mutate({ ...createMutation.variables, afterUnknown: true })
      },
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
    // The user is there: from the result and the contract nothing leads back (frames create-result-*,
    // create-4-*); only a create has later steps.
    created === null && !managerViewer && step > 1 && shownFailure !== 'exists'
      ? {
          label: <Trans>Назад</Trans>,
          onClick: () => setStep((step - 1) as CreateStep),
          testId: 'wizard-back-btn',
          disabled: busy || unsure,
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
        docked={docked}
        dirty={dirty}
        title={isCreate ? t`Створення` : t`Редагувати`}
        name={isCreate ? t`Новий користувач` : t`Редагувати користувача`}
        // After a request has been sent there is nothing left to cancel.
        closeLabel={
          created || busy || failure !== null || updateMutation.isError ? t`Закрити` : t`Скасувати`
        }
        closeDisabled={closeHeld}
        status={busy ? (createMutation.isPending ? t`Створюємо` : t`Зберігаємо`) : null}
        back={back}
        secondary={secondary}
        primary={primary}
      >
        <div ref={body}>
          {
            // Stryker disable next-line ConditionalExpression: equivalent, a result is there only for a created user; it narrows the type
            onResult && created ? (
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
                    key={String(checked)}
                    error={contractMutation.error}
                    checked={checked}
                    checkFailed={write?.checkFailed}
                    stillRunning={write?.stillRunning}
                    final={final && contractChanged}
                  />
                ) : null}
                <ContractStep
                  body={typedContract ?? contract.data?.bodyMarkdown ?? null}
                  loadFailed={contract.isError}
                  onRetry={() => void contract.refetch()}
                  onBodyChange={setTypedContract}
                  readOnly={busy || unsure || final}
                  final={final}
                  unsaved={contractChanged}
                />
              </>
            ) : (
              <FormIssuesContext value={issues}>
                <FieldNotesContext value={notes ?? {}}>
                  {shownFailure && !refused?.all ? (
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
                  {notes ? <ConflictNotice payout={payoutMoved} /> : null}
                  {held > 0 ? <HeldNotice key={held} /> : null}
                  {updateMutation.isError && !emailRefused && !refused?.all ? (
                    <EditFailureAlert
                      // What the check found is news of its own, and takes the focus.
                      key={String(checked)}
                      error={updateMutation.error}
                      checked={checked}
                      checkFailed={write?.checkFailed}
                      stillRunning={write?.stillRunning}
                      onRetry={save}
                    />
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
                      <Trans>
                        Показано лише дані зі списку. Зберегти можна після завантаження.
                      </Trans>
                    </FormAlert>
                  ) : null}
                  {isCreate && !managerViewer ? <CreateWizardStepper current={step} /> : null}
                  {/* Every step stays mounted, so what was typed and its messages survive «Назад». */}
                  <HeldFieldset held={busy} disabled={frozen && !busy} className={CONTROLS}>
                    <div hidden={!on(1)} className="space-y-6">
                      <IdentitySection
                        {...sections}
                        hideTitle={isCreate}
                        managerViewer={managerViewer}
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
                        <RoleField {...sections} hrOnly={hrOnly} managerViewer={managerViewer} />
                      ) : null}
                      {isCreate && value.role === 'DROP' ? (
                        <p
                          data-testid="user-dialog-drop-note"
                          className="flex gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm"
                        >
                          <Info
                            aria-hidden
                            className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                          />
                          <Trans>
                            Для дропа не зберігаються особистий email і мова інтерфейсу з кроку
                            «Особа». Якщо обрати іншу роль, вони повернуться.
                          </Trans>
                        </p>
                      ) : null}
                      <TeamSection {...sections} {...teamProps()} />
                      <div data-group="work">
                        <TechStackSection form={form} />
                      </div>
                    </div>
                    {/* Last: what waits for the full profile pushes nothing down when it comes. */}
                    <div hidden={!on(3)} className="space-y-6">
                      {loaded ? (
                        <>
                          <ContractDataSection {...sections} />
                          <div data-group="money">
                            <FinanceSection
                              {...sections}
                              canSetManagerShare={isAdmin}
                              editingUser={editingUser}
                              exchangeRates={data.exchangeRates}
                              rateRetry={rateRetry}
                            />
                          </div>
                          {managerViewer ? null : (
                            <div data-group="requisites">
                              <PaymentRequisitesSection form={form} />
                            </div>
                          )}
                        </>
                      ) : loadFailed ? null : (
                        <div className="space-y-4" data-testid="user-edit-loading">
                          <Skeleton className="h-11 w-full" />
                          <Skeleton className="h-11 w-full" />
                          <Skeleton className="h-11 w-full" />
                        </div>
                      )}
                    </div>
                  </HeldFieldset>
                </FieldNotesContext>
              </FormIssuesContext>
            )
          }
        </div>
      </UserFormPanel>

      <LeaveConfirm
        open={(open && confirm?.kind === 'leave') || leaving.status === 'blocked'}
        reason={leaveReason}
        email={value.email}
        onStay={() => {
          setConfirm(null)
          leaving.reset?.()
        }}
        onLeave={() => {
          // Only what may still have happened keeps its place above the list.
          if (write?.state !== 'pending' && write?.state !== 'unknown') dropWrite(id)
          setConfirm(null)
          if (confirm?.kind === 'leave') confirm.go()
          else onClose()
          leaving.proceed?.()
        }}
      />
      <EmailConfirm
        open={open && confirm?.kind === 'email'}
        name={stored.displayName}
        was={stored.email}
        now={value.email}

        onCancel={() => {
          // Not confirmed: it must not wait in the form for a later save.
          form.setFieldValue('email', saved.values.email)
          setConfirm(null)
        }}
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
        team.pickHrIds(ids)
      },
      hrError: issues.hrIds,
      teamsWait: data.teamsWait,
      vacantDropTeams: data.vacantDropTeams,
      availableJuniorProjects: data.availableJuniorProjects,
      juniorActiveProjects: data.juniorActiveProjects,
    }
  }
}
