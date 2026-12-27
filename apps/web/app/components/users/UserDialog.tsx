import { useForm, useStore } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { Pencil, UserPlus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { UserProfileDto } from '@crm/shared'
import {
  adminUpdateUserSchema,
  createDropSchema,
  createUserSchema,
  managerCreateDropSchema,
  managerCreateUserSchema,
} from '@crm/shared'
import { toast } from 'sonner'
import { useAuth } from '@/context/auth'
import {
  CrmDialogBody,
  CrmDialogContent,
  CrmDialogHeader,
  Dialog,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/crm-dialog'
import { translateZodCode, translateZodIssue } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { CreateWizardStepper } from './CreateWizardStepper'
import { WizardStep2 } from './user-dialog/WizardStep2'
import { WizardStep3 } from './user-dialog/WizardStep3'
import { ContactsSection } from './user-dialog/ContactsSection'
import { FinanceSection } from './user-dialog/FinanceSection'
import { PaymentRequisitesSection } from './user-dialog/PaymentRequisitesSection'
import { TeamSection } from './user-dialog/TeamSection'
import { IdentitySection } from './user-dialog/IdentitySection'
import { TechStackSection } from './user-dialog/TechStackSection'
import { ContractDataSection } from './user-dialog/ContractDataSection'
import { EmailChangeWarningDialog } from './user-dialog/EmailChangeWarningDialog'
import { UserDialogFooter } from './user-dialog/UserDialogFooter'
import { useCreateWizard } from './user-dialog/useCreateWizard'
import { useUserDialogMutations } from './user-dialog/useUserDialogMutations'
import { useEditingUser } from './user-dialog/useEditingUser'
import { useUserDialogData } from './user-dialog/useUserDialogData'
import { useTeamSelection } from './user-dialog/useTeamSelection'

// Re-exported so existing test imports from '../UserDialog' keep resolving.
export { WizardStep2 }
import { buildUserDialogDefaults } from './user-dialog/form-defaults'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { hasRealPhone } from '@/lib/format-phone'
import { convertAmount } from '@/routes/_authenticated/finance/constants'
import {
  buildCreateDropPayload,
  buildCreateUserPayload,
  buildEditUpdatePayload,
  buildWizardUpdatePayload,
  managerShareChange,
} from './user-dialog/payloads'

type CommonProps = {
  mode: 'create' | 'edit'
  onClose: () => void
  /** Restrict role choices to SENIOR-only (HR creating senior). create mode. */
  hrOnly?: boolean
}

type CreateProps = CommonProps & { mode: 'create'; open: boolean; user?: never }
type EditProps = CommonProps & { mode: 'edit'; user: UserProfileDto | null; open?: never }

export type UserDialogProps = CreateProps | EditProps

/**
 * Sectioned user CRUD dialog. 6 sections in a single vertical scroll:
 *   1. Identity (email + name + role)
 *   2. Contacts (telegram + phone)
 *   3. Tech stack
 *   4. Finance (SENIOR ShareSlider | non-SENIOR monthly salary with currency)
 *   5. Payment requisites (USDT / Bank UAH FOP)
 *   6. Team (SENIOR HR multiselect; JUNIOR initial project (create) / current projects read-only (edit))
 *
 * Sticky footer: role badge (left) + Cancel/Submit (right).
 *
 * Edit mode now allows email changes (ut-9) — with a confirm dialog warning
 * about Google OAuth breakage. ADMIN cannot edit another ADMIN (ut-10), cannot
 * change their own role (ut-11), and ADMIN is removed from Create's role
 * dropdown (ut-12).
 */
export function UserDialog(props: UserDialogProps) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const { user: me } = useAuth()
  const isCreate = props.mode === 'create'
  const isEdit = props.mode === 'edit'
  const open = isCreate ? props.open : !!props.user
  const listUser = isEdit ? props.user : null

  const { editingUser, fullProfileLoadedId, loadFailed, retryLoad } = useEditingUser({
    isEdit,
    open,
    listUser,
  })
  // The list row lacks the address, the salary and the requisites: a save from it would clear them.
  const profileMissing = isEdit && fullProfileLoadedId === null

  const hrOnly = isCreate ? !!props.hrOnly : false
  const defaultsOf = (user: typeof editingUser) => buildUserDialogDefaults(user, { hrOnly })
  // manager-role plan PR 3: a MANAGER creates through the MANAGER create API — §5 roles, no payout
  // requisites or personal email, and no contract wizard (its endpoints are ADMIN-only).
  const managerViewer = isCreate && me?.role === 'MANAGER'

  // ── Wizard state (create-mode only) ─────────────────────────────────────
  const {
    currentStep,
    setCurrentStep,
    createdUserId,
    setCreatedUserId,
    hasContract,
    setHasContract,
    wizardContractBody,
    setWizardContractBody,
    wizardContractDirty,
    setWizardContractDirty,
    handleWizardSaveDraft,
  } = useCreateWizard({
    isCreate,
    open,
    queryClient,
    onClose: props.onClose,
    draftSavedMessage: t`Користувача створено, контракт збережено як чернетку`,
  })

  // ut-11: SENIOR/ADMIN locked for self-ADMIN edit. We compute it once and
  // reuse in the Role select + footer hint.
  const isSelfAdminEdit =
    isEdit && !!editingUser && !!me && editingUser.id === me.id && editingUser.role === 'ADMIN'

  // ── Auxiliary data: HR / project / team queries + derived lists ──
  const {
    exchangeRates,
    allTeams,
    hrUsers,
    vacantDropTeams,
    juniorActiveProjects,
    availableJuniorProjects,
  } = useUserDialogData({ open, isCreate, isEdit, editingUser, createdUserId })

  // ── Mutations ────────────────────────────────────────────────────────────
  const {
    createMutation,
    createDropMutation,
    wizardUpdateMutation,
    markReadyMutation,
    updateMutation,
  } = useUserDialogMutations({
    queryClient,
    createdUserId,
    setCreatedUserId,
    setCurrentStep,
    setHasContract,
    editingUser,
    onClose: props.onClose,
    closeOnCreate: managerViewer,
  })

  // ── Form ─────────────────────────────────────────────────────────────────
  // SO1 SO-1: after the wizard's first POST, «Далее» PATCHes without `role`, so the API judges the
  // row as created; the salary rule in FinanceSection judges the same row.
  const [createdRow, setCreatedRow] = useState<Pick<
    UserProfileDto,
    'role' | 'monthlySalary'
  > | null>(null)

  // A refused save asked for the rate. The user sees the converted amount before it is saved, so the
  // rate does not send the form by itself; it only says that the save is still to be done.
  // Stryker disable next-line BooleanLiteral: equivalent — the `[open]` effect below clears it at mount, before the effect that reads it.
  const rateAsked = useRef(false)
  const lacksRate = (currency: string) => convertAmount(1, currency, 'USD', exchangeRates) === null

  const form = useForm({
    defaultValues: defaultsOf(editingUser),
    // UX-M-2: after a failed submit, take the user to the first invalid control.
    onSubmitInvalid: ({ value }) => {
      // The salary may be refused for want of a rate: ask for it again before the next try.
      if (lacksRate(value.salaryCurrency)) {
        rateAsked.current = true
        void queryClient.invalidateQueries({ queryKey: ['exchange-rate'] })
      }
      requestAnimationFrame(() => focusFirstInvalid(document.querySelector('[role="dialog"]')))
    },
    onSubmit: async ({ value }) => {
      // The salary passed its check, so a rate that comes later is no news.
      rateAsked.current = false
      const isSenior = value.role === 'SENIOR'
      const isDrop = value.role === 'DROP'
      const hrIds = selectedHrIdsRef.current

      if (isCreate && isDrop) {
        // DROP creation hits the dedicated endpoint which atomically
        // provisions both the user and the drop-team. HR is mandatory (≥1).
        // We surface an inline error under the HR multiselect AND a
        // field-specific toast so the user sees *which* field blocked submit
        // even if their eyes are off the form.
        if (hrIds.length === 0) {
          setHrError(translateZodCode('HR_REQUIRED_MIN'))
          toast.error(translateZodCode('HR_REQUIRED_MIN'))
          return
        }
        const payload = buildCreateDropPayload(value, { hrIds })
        const result = (managerViewer ? managerCreateDropSchema : createDropSchema).safeParse(
          payload,
        )
        if (!result.success) {
          toast.error(translateZodIssue(result.error.issues[0]))
          return
        }
        createDropMutation.mutate(result.data)
        return
      }

      if (isCreate) {
        // Drop role - phase 1 (AC3): when JOIN_DROP_TEAM, HR is
        // sourced from the existing drop-team — local pickers stay hidden
        // and we skip the «HR required» guard. CREATE_NEW retains the
        // legacy validation 1:1.
        const isJoinDropTeam = isSenior && value.teamMode === 'JOIN_DROP_TEAM'
        if (isSenior && !isJoinDropTeam && hrIds.length === 0) {
          // Same inline + toast pair as the DROP branch — see comment above.
          // Toast names the field so the user knows what blocked submit.
          setHrError(translateZodCode('HR_REQUIRED_MIN'))
          toast.error(translateZodCode('HR_REQUIRED_MIN'))
          return
        }

        // A3-3 AC6: if user was already created (createdUserId set after first
        // successful POST), «Далее» from step 1 must PATCH — not POST again.
        // This handles the «Назад» → edit → «Далее» flow without 409 duplicate.
        if (createdUserId !== null) {
          const updatePayload = buildWizardUpdatePayload(value, {
            hrIds,
            exchangeRates,
          })
          const updateResult = adminUpdateUserSchema.safeParse(updatePayload)
          if (!updateResult.success) {
            toast.error(translateZodIssue(updateResult.error.issues[0]))
            return
          }
          wizardUpdateMutation.mutate(updateResult.data)
          return
        }

        if (isJoinDropTeam && !value.dropTeamId) {
          toast.error(translateZodCode('DROP_TEAM_ID_REQUIRED'))
          return
        }

        const payload = buildCreateUserPayload(value, {
          hrIds,
          exchangeRates,
        })
        // The MANAGER schema strips what he may not set (requisites, personal email).
        const result = (managerViewer ? managerCreateUserSchema : createUserSchema).safeParse(
          payload,
        )
        if (!result.success) {
          // Surface the first issue inline + as a single toast — the form
          // fields keep their own per-field error indicators below.
          toast.error(translateZodIssue(result.error.issues[0]))
          return
        }
        setCreatedRow({
          role: result.data.role,
          // Stryker disable next-line ConditionalExpression,StringLiteral: the rule reads the created salary only as set or unset, and a JUNIOR / HR create always carries one, so its spelling cannot be observed
          monthlySalary: String(result.data.monthlySalary ?? '') || null,
        })
        createMutation.mutate(result.data)
      } else {
        // Edit
        const payload = buildEditUpdatePayload(value, {
          editingUser,
          hrIds,
          exchangeRates,
          seededTeam: seededTeamRef.current,
        })
        const result = adminUpdateUserSchema.safeParse(payload)
        if (!result.success) {
          toast.error(translateZodIssue(result.error.issues[0]))
          return
        }
        // The manager share has its own ADMIN-only endpoint; only a changed value is sent. A
        // non-ADMIN viewer never receives the stored share, so `managerShareChange` gives him none.
        updateMutation.mutate({
          ...result.data,
          managerSharePercent: managerShareChange(value, editingUser),
        })
      }
    },
  })

  // A MANAGER has no contract: his create is one step, like a create by a MANAGER viewer.
  const formRole = useStore(form.store, (s) => s.values.role)
  const oneStepCreate = managerViewer || formRole === 'MANAGER'

  // ── Team selection (SENIOR/DROP HR) ─────────────────────────
  // Must stay after `useUserDialogData` (reads its lists).
  const { selectedHrIds, hrError, setHrError, handleHrChange, selectedHrIdsRef, seededTeamRef } =
    useTeamSelection({
      editingUser,
      allTeams,
      hrUsers,
      isCreate,
      isEdit,
      open,
    })

  // ut-9: Email change warning. We delay the form-level update until the admin
  // confirms; cancel reverts the field to the original email.
  const [pendingEmailChange, setPendingEmailChange] = useState<string | null>(null)
  const focusAfterWarning = useRef<HTMLElement | null>(null)
  const originalEmail = editingUser?.email ?? ''

  // Re-seed form when editing user changes (dialog reopens for different user).
  // `form.reset(defaults)` is idiomatic TanStack Form re-seed — clears touched/dirty
  // state between edit sessions, unlike per-field setFieldValue which preserves them.
  // Deps are intentionally limited to `editingUser?.id` + `isEdit`: `form` is
  // stable and re-running on every prop change would clobber user edits in-flight.
  const seededId = useRef<string>(undefined)
  useEffect(() => {
    if (isEdit && editingUser) {
      const slim = defaultsOf(listUser)
      const { values } = form.state
      // The full profile of the user already on the screen: what was typed until now stays.
      const typed = (Object.keys(slim) as (keyof typeof slim)[]).filter(
        (name) =>
          seededId.current === editingUser.id &&
          form.getFieldMeta(name)?.isDirty &&
          values[name] !== slim[name] &&
          // An empty phone field writes the bare dial code into the form by itself.
          (name !== 'phone' || hasRealPhone(values.phone)),
      )
      // QA-M-1 (#1571): the same values as the `useForm` defaults above — a reset that disagrees with
      // them is undone by the next render of the untouched form.
      form.reset(defaultsOf(editingUser))
      for (const name of typed) form.setFieldValue(name, values[name])
    }
    seededId.current = editingUser?.id
    // Re-seed when the edited user changes AND when the full profile finishes
    // loading (slim list → full /:id). `fullProfileLoadedId` flips from null to
    // the user id once GET /api/users/:id resolves, so the requisite / salary /
    // FOP-PII fields (absent from the slim list) get prefilled into the form.
    // `form` is stable and intentionally excluded (re-running on every form
    // change would clobber edits in progress).
  }, [editingUser?.id, isEdit, fullProfileLoadedId])

  useEffect(() => {
    rateAsked.current = false
  }, [open])
  // The question about the email belongs to one user: it goes when that user changes or goes away.
  useEffect(() => {
    setPendingEmailChange(null)
  }, [editingUser?.id])
  useEffect(() => {
    if (!rateAsked.current) return
    if (lacksRate(form.state.values.salaryCurrency)) return
    rateAsked.current = false
    toast.info(
      t`Курс валют завантажено, але дані ще не збережено. Перевірте суму та спробуйте ще раз.`,
    )
  }, [exchangeRates])

  const handleClose = () => {
    if (isCreate) {
      form.reset()
      setCurrentStep(1)
      setCreatedUserId(null)
      setHasContract(false)
    }
    props.onClose()
  }

  // From the moment the create is sent, not answered: a change in between would be lost.
  const createSent = createdUserId !== null || createMutation.isPending
  const isPending =
    createMutation.isPending ||
    updateMutation.isPending ||
    createDropMutation.isPending ||
    wizardUpdateMutation.isPending ||
    markReadyMutation.isPending
  const submitLabel = isCreate
    ? createMutation.isPending || createDropMutation.isPending
      ? t`Створюємо…`
      : // Rendered only for a MANAGER create (one step); other creates show the wizard's buttons.
        t`Створити`
    : updateMutation.isPending
      ? t`Зберігаємо…`
      : profileMissing && !loadFailed
        ? // Without the context the same word is the English "Uploading…".
          // Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's t() macro must read this descriptor as a literal at compile time; an instrumented literal misses the en entry and the dry run fails before any mutant
          t({ message: 'Завантаження…', context: 'job source list' })
        : t`Зберегти`

  // Escape and the corner X leave the focus in the field, and a changed email asks its question on blur.
  const askEmailOrClose = () => {
    const field = document.activeElement
    if (
      isEdit &&
      field instanceof HTMLInputElement &&
      field.type === 'email' &&
      field.value !== '' &&
      field.value !== originalEmail
    ) {
      field.blur()
      // The field lost the focus to nothing: after the answer it goes to the X, one press from closing.
      focusAfterWarning.current = document.querySelector<HTMLElement>(
        '[data-testid="user-dialog"] [data-testid="dialog-close"]',
      )
    } else {
      handleClose()
    }
  }

  // ── Render ───────────────────────────────────────────────────────────────
  return (
    <>
      {/* A click outside also opens the email warning; the dialog under it stays until that is answered. */}
      <Dialog open={open} onOpenChange={(o) => !o && !pendingEmailChange && askEmailOrClose()}>
        <CrmDialogContent maxWidth="sm:max-w-lg" data-testid="user-dialog">
          <CrmDialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {isCreate ? (
                <>
                  <UserPlus className="h-4 w-4" />
                  <Trans>Новий користувач</Trans>
                </>
              ) : (
                <>
                  <Pencil className="h-4 w-4" />
                  <Trans>Редагувати користувача</Trans>
                </>
              )}
            </DialogTitle>
            <DialogDescription className="sr-only">
              <Trans>Створення або редагування користувача</Trans>
            </DialogDescription>
          </CrmDialogHeader>

          <CrmDialogBody>
            {/* ── Wizard Stepper (create-mode only) ─────────────────────── */}
            {isCreate && !oneStepCreate && (
              <div className="px-1 pt-2">
                <CreateWizardStepper current={currentStep} />
              </div>
            )}

            {/* ── Step 2: Contract editor (create wizard) ────────────────── */}
            {isCreate && currentStep === 2 && createdUserId && (
              <WizardStep2
                userId={createdUserId}
                onHasContract={setHasContract}
                body={wizardContractBody}
                onBodyChange={(v) => {
                  setWizardContractBody(v)
                  setWizardContractDirty(true)
                }}
                isDirty={wizardContractDirty}
              />
            )}

            {/* ── Step 3: Confirm (create wizard) ───────────────────────── */}
            {isCreate && currentStep === 3 && (
              <WizardStep3
                hasContract={hasContract}
                onSaveDraft={handleWizardSaveDraft}
                onMarkReady={() => markReadyMutation.mutate()}
                isMarkingReady={markReadyMutation.isPending}
                onBack={() => setCurrentStep(2)}
              />
            )}

            {/* ── Step 1 form (or edit form) — hidden at wizard steps 2/3 ─ */}
            <div className={cn('grid gap-3 py-2', isCreate && currentStep !== 1 && 'hidden')}>
              {/* ── Section 1: Identity ─────────────────────────────────── */}
              <IdentitySection
                form={form}
                isCreate={isCreate}
                locked={createSent}
                accountCreated={createdUserId !== null}
                isEdit={isEdit}
                editingUser={editingUser}
                hrOnly={hrOnly}
                managerViewer={managerViewer}
                isSelfAdminEdit={isSelfAdminEdit}
                originalEmail={originalEmail}
                onEmailChangeIntent={(email, next) => {
                  focusAfterWarning.current = next
                  setPendingEmailChange(email)
                }}
              />

              {/* ── Section 1.5: Contract data (non-ADMIN only) ─────────── */}
              <ContractDataSection form={form} isCreate={isCreate} />

              {/* ── Section 2: Contacts ─────────────────────────────────── */}
              <ContactsSection form={form} />

              {/* ── Section 3: Profession (Tech stack) ──────────────────── */}
              <TechStackSection form={form} editingUser={editingUser} />

              {/* ── Section 4: Finance ──────────────────────────────────── */}
              <FinanceSection
                form={form}
                isCreate={isCreate}
                exchangeRates={exchangeRates}
                canSetManagerShare={me?.role === 'ADMIN'}
                editingUser={
                  editingUser ??
                  (createdUserId && createdRow
                    ? { id: createdUserId, pendingSeniorShare: null, ...createdRow }
                    : null)
                }
              />

              {!managerViewer && <PaymentRequisitesSection form={form} />}

              <TeamSection
                form={form}
                isCreate={isCreate}
                locked={createSent}
                isEdit={isEdit}
                hrUsers={hrUsers}
                selectedHrIds={selectedHrIds}
                handleHrChange={handleHrChange}
                hrError={hrError}
                vacantDropTeams={vacantDropTeams}
                availableJuniorProjects={availableJuniorProjects}
                juniorActiveProjects={juniorActiveProjects}
                onClose={props.onClose}
              />
            </div>
            {/* end step-1 form grid */}
          </CrmDialogBody>

          {loadFailed && (
            <div
              role="alert"
              className="mx-6 mt-3 flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
            >
              <div>
                <p className="font-medium text-destructive">
                  <Trans>Не вдалося завантажити профіль</Trans>
                </p>
                <p>
                  <Trans>Показано лише дані зі списку. Зберегти можна після завантаження.</Trans>
                </p>
              </div>
              <Button size="sm" variant="outline" onClick={retryLoad}>
                <Trans>Повторити</Trans>
              </Button>
            </div>
          )}

          <UserDialogFooter
            form={form}
            // A MANAGER create is one step: the footer shows the plain submit button.
            isCreate={isCreate && !oneStepCreate}
            currentStep={currentStep}
            setCurrentStep={setCurrentStep}
            isPending={isPending || profileMissing}
            submitLabel={submitLabel}
            createPending={createMutation.isPending}
            onClose={handleClose}
          />
        </CrmDialogContent>
      </Dialog>

      {/* ut-9: Email change warning. Confirms or reverts the email field. */}
      <EmailChangeWarningDialog
        pendingEmailChange={pendingEmailChange}
        editingUser={editingUser}
        originalEmail={originalEmail}
        onCancel={() => {
          form.setFieldValue('email', originalEmail)
          setPendingEmailChange(null)
        }}
        // Stryker disable next-line ArrowFunction: equivalent mutant — Radix AlertDialogAction also fires onOpenChange(false), whose onDismiss clears the same state, so no assertion can tell a no-op onConfirm apart (kept verbatim from the pre-extraction handler)
        onConfirm={() => setPendingEmailChange(null)}
        onDismiss={() => setPendingEmailChange(null)}
        // Stryker disable next-line OptionalChaining: the email field is inside the dialog, so there is always a target
        onCloseAutoFocus={() => focusAfterWarning.current?.focus()}
      />
    </>
  )
}
