import type { Value as PhoneValue } from 'react-phone-number-input'
import type {
  Locale,
  PaymentMethod,
  SeniorSelectableRole,
  TeamMode,
  UserProfileDto,
} from '@crm/shared'
import { type Currency } from '@/components/ui/amount-currency-input'
import { type Role } from '../constants'
import { defaultPaymentMethod, isPhoneEmpty } from './validation'

/**
 * The share pre-filled when a NEW senior is created (owner decision 2026-11-28), and the
 * `users.seniorSharePercent` default since 2026-12-06. An existing user keeps the share stored
 * on the row; legacy income rows without a snapshot stay at 26 (`company-share.ts`).
 */
export const NEW_SENIOR_SHARE_PERCENT = 40

/** The share a new DROP starts with; a stored NULL shows as this too. */
export const DEFAULT_DROP_SHARE_PERCENT = 5

/**
 * Single source of the UserDialog form default values. Used by BOTH the
 * initial `useForm({ defaultValues })` (create, or edit before the re-seed
 * effect runs) and the edit-mode `form.reset(...)` re-seed, so the two can
 * never drift apart.
 *
 * `editingUser === null` -> blank create defaults (role falls back to SENIOR
 * for HR-only creation, JUNIOR otherwise).
 */
export function buildUserDialogDefaults(
  editingUser: UserProfileDto | null,
  opts: { hrOnly: boolean },
) {
  const role: Role = (editingUser?.role as Role) ?? (opts.hrOnly ? 'SENIOR' : 'JUNIOR')
  const paymentMethod: PaymentMethod =
    (editingUser?.paymentMethod as PaymentMethod | null) ?? defaultPaymentMethod(role)

  return {
    email: editingUser?.email ?? '',
    // §4.4 — ADMIN-entered at creation only (no edit-mode default: the
    // spec's decision 7 restricts this field to the create flow).
    // §4.4 — create-only field, always blank on re-seed for Edit mode.
    // This instance is mounted with `mode="edit"` HARDCODED at its call
    // site (routes/_authenticated/users/index.tsx renders a SEPARATE
    // `<UserDialog mode="create" .../>` for creation) — `isCreate` is
    // therefore always false for the lifetime of this component, the
    // personalEmail `form.Field` above is gated on `isCreate &&` and so
    // never renders here, and the only reader of `value.personalEmail`
    // is the CREATE submit handler's payload builder, which this
    // instance's onSubmit branch never reaches either. The VALUE here
    // cannot become observable through any path — kept only because
    // `form.reset()`'s argument is the full form-values shape.
    personalEmail: '',
    displayName: editingUser?.displayName ?? '',
    role,
    // task-i18n-stage2 (Task 3, Step 6) — create-wizard-only field (this
    // dialog's Edit mode never sends it: `adminUpdateUserSchema` has no
    // `locale`, matching the profile-view/create-wizard scope decision
    // recorded in `profile-view.util.ts`'s `FilteredUser` comment). Default
    // 'uk' matches `createUserSchema`'s own server-side default.
    // Same reasoning as `personalEmail` immediately above: the
    // `locale` `form.Field` is gated on `isCreate &&` and this
    // mode="edit"-locked instance's onSubmit branch never reads
    // `value.locale`. Kept only because `form.reset()`'s argument is
    // the full form-values shape.
    locale: 'uk' as Locale,
    telegram: editingUser?.telegram ?? '',
    phone: ((editingUser?.phone as PhoneValue | undefined) ?? '') as PhoneValue | '',
    techStack: (editingUser?.techStack ?? []) as string[],
    technicalRoles: (editingUser?.technicalRoles ?? []) as SeniorSelectableRole[],
    seniorSharePercent: editingUser?.seniorSharePercent ?? NEW_SENIOR_SHARE_PERCENT,
    monthlySalary: editingUser?.monthlySalary ?? '',
    salaryCurrency: ((editingUser?.salaryCurrency as Currency | undefined) ?? 'USD') as Currency,
    projectId: '' as string,
    // Payment requisites (ut-14)
    paymentMethod,
    walletUsdtErc20: editingUser?.walletUsdtErc20 ?? '',
    walletUsdtLabel: editingUser?.walletUsdtLabel ?? '',
    bankUahRecipient: editingUser?.bankUahRecipient ?? '',
    bankUahIban: editingUser?.bankUahIban ?? '',
    bankUahRnokpp: editingUser?.bankUahRnokpp ?? '',
    bankUahBankName: editingUser?.bankUahBankName ?? '',
    // Drop role - phase 1 (AC3): senior create mode picker. Default
    // `CREATE_NEW` preserves the legacy senior-team auto-create path
    // 1:1 — backend service also defaults to CREATE_NEW when this
    // field is omitted (defense-in-depth). In edit mode the field is
    // ignored — re-seed to default for safety.
    teamMode: 'CREATE_NEW' as TeamMode,
    dropTeamId: '' as string,
    // DROP role — share % the drop keeps from each payout. The default
    // matches the spec and `createDropSchema` default.
    dropSharePercent: editingUser?.dropSharePercent ?? DEFAULT_DROP_SHARE_PERCENT,
    // task-manager-share-slider: a MANAGER's share of net profit starts at 0 (refused on submit);
    // edit shows the stored percent, a stored NULL as 0.
    managerSharePercent: editingUser?.managerSharePercent ?? 0,
    // Данные для контракта — юридическое ФИО (задаётся ADMIN, используется в MSA)
    legalFullName: editingUser?.legalFullName ?? '',
    // ФОП юридические данные для контракта
    registrationAddress: editingUser?.registrationAddress ?? '',
  }
}

type FormValues = ReturnType<typeof buildUserDialogDefaults>

/** Is there input to lose? The phone input writes its country code on mount; that is not input. */
export function isFormChanged(value: FormValues, initial: FormValues): boolean {
  const comparable = (v: FormValues) =>
    // Stryker disable next-line StringLiteral: equivalent, any one mark for «no number» on both sides
    JSON.stringify({ ...v, phone: isPhoneEmpty(v.phone) ? '' : v.phone })
  return comparable(value) !== comparable(initial)
}
