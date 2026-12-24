import type {
  AdminUpdateUserDto,
  CreateDropDto,
  CreateUserDto,
  Locale,
  PaymentMethod,
  SeniorSelectableRole,
  TeamMode,
  UserProfileDto,
} from '@crm/shared'
import type { Currency } from '@/components/ui/amount-currency-input'
import { hasRealPhone } from '@/lib/format-phone'
import { parseStrictAmount } from '@/lib/utils'
import { type Role, normalizeTelegram } from '../constants'
import { DEFAULT_DROP_SHARE_PERCENT } from './form-defaults'
import type { SeededTeamSnapshot } from './useTeamSelection'
import { convertAmount } from '@/routes/_authenticated/finance/constants'
import { defaultPaymentMethod, type ExchangeRates } from './validation'

/**
 * Pure payload builders extracted from `UserDialog`'s `onSubmit` closure.
 * They hold NO React state and never read refs: the caller resolves
 * everything (e.g. `selectedHrIdsRef.current`) and passes values in.
 * Gating, `safeParse` and `mutate` stay in `onSubmit`.
 */

/**
 * A SENIOR carries its technical roles and never the stack; every other role carries the stack.
 * `[]` is never sent: `seniorRolesSchema` refuses it, so a SENIOR with no roles sends neither key.
 */
function professionFields<Empty extends null | undefined>(
  value: { role: Role; techStack: string[]; technicalRoles: SeniorSelectableRole[] },
  emptyStack: Empty,
): { technicalRoles?: SeniorSelectableRole[]; techStack?: string[] | Empty } {
  if (value.role === 'SENIOR') {
    return value.technicalRoles.length > 0 ? { technicalRoles: value.technicalRoles } : {}
  }
  return { techStack: value.techStack.length > 0 ? value.techStack : emptyStack }
}

/** The slice of the form's values the normal-CREATE payload reads. */
export type CreateUserFormValue = {
  email: string
  personalEmail: string
  displayName: string
  role: Role
  locale: Locale
  telegram: string
  phone: string
  techStack: string[]
  technicalRoles: SeniorSelectableRole[]
  seniorSharePercent: number
  managerSharePercent: number
  monthlySalary: unknown
  salaryCurrency: Currency
  projectId: string
  paymentMethod: PaymentMethod
  walletUsdtErc20: string
  walletUsdtLabel: string
  bankUahRecipient: string
  bankUahIban: string
  bankUahRnokpp: string
  bankUahBankName: string
  teamMode: TeamMode
  dropTeamId: string
  legalFullName: string
  registrationAddress: string
}

/** Convert the salary field to USD if needed. Backend stores USD numeric. */
export function computeMonthlySalaryUsd(args: {
  monthlySalary: unknown
  salaryCurrency: Currency
  exchangeRates: ExchangeRates | undefined
}): number | null {
  const { monthlySalary, salaryCurrency, exchangeRates } = args
  const num = parseStrictAmount(String(monthlySalary))
  if (!isFinite(num) || num < 0) return null
  // No usable rate: NaN, which the form and the schema refuse. The typed number would be saved as USD,
  // and `null` would clear the salary.
  return Number((convertAmount(num, salaryCurrency, 'USD', exchangeRates) ?? NaN).toFixed(2))
}

/** Does the form hold another salary than `user`? The same amount in other digits is no change. */
export function isSalaryChanged(
  value: { monthlySalary: unknown; salaryCurrency: Currency },
  user: Pick<UserProfileDto, 'monthlySalary' | 'salaryCurrency'> | null,
): boolean {
  const now = String(value.monthlySalary ?? '').trim()
  const was = String(user?.monthlySalary ?? '')
  if (now === '') return was !== ''
  return (
    parseStrictAmount(now) !== parseStrictAmount(was) ||
    // Stryker disable next-line OptionalChaining: without a user the amounts above already differ, so `user` is never null here; `?.` only satisfies the type
    value.salaryCurrency !== (user?.salaryCurrency ?? 'USD')
  )
}

/** Everything the CREATE payload closes over beyond the form `value`. */
export type CreateUserPayloadDeps = {
  hrIds: string[]
  exchangeRates: ExchangeRates | undefined
}

/**
 * The create payload before `onSubmit` validates it. The form role is the stored `Role`;
 * `createUserSchema.safeParse` in `onSubmit` refuses any role that is not assignable.
 */
export type CreateUserPayload = Omit<CreateUserDto, 'role'> & { role: Role }

/** Normal (non-DROP, first-POST) CREATE payload. Verbatim move from `onSubmit`. */
export function buildCreateUserPayload(
  value: CreateUserFormValue,
  { hrIds, exchangeRates }: CreateUserPayloadDeps,
): CreateUserPayload {
  const isSenior = value.role === 'SENIOR'
  const isManager = value.role === 'MANAGER'
  const isJoinDropTeam = isSenior && value.teamMode === 'JOIN_DROP_TEAM'
  const computeSalaryUsd = () =>
    computeMonthlySalaryUsd({
      monthlySalary: value.monthlySalary,
      salaryCurrency: value.salaryCurrency,
      exchangeRates,
    })

  // Build payment-requisites slice. SENIOR/ADMIN are USDT-only; other
  // roles use whatever the form's `paymentMethod` field says.
  const paymentMethod: PaymentMethod =
    isSenior || value.role === 'ADMIN' ? 'USDT_ERC20' : value.paymentMethod

  const payload: CreateUserPayload = {
    email: value.email.trim(),
    // §4.4 — optional, ADMIN-entered at creation only. Both `.trim()`
    // calls are defensive-only for `type="email"`: the HTML value
    // sanitization algorithm for the email state (WHATWG HTML §4.10.5.1.4)
    // strips leading/trailing whitespace before `onChange` ever sees the
    // value — confirmed empirically in jsdom, and it is spec behavior,
    // not a jsdom quirk, so real browsers behave the same. No typed
    // input can make `value.personalEmail` differ from its own
    // `.trim()`, so no interaction test can distinguish either call
    // being dropped. Kept for the same reason `email.trim()` above is
    // kept: defense if this value is ever populated from something
    // other than typing into this input (e.g. a future paste-from-
    // clipboard-object path, or a programmatic `setFieldValue`).
    // Stryker disable next-line MethodExpression: see the paragraph above — unreachable via any typed input on a type="email" field
    ...(value.personalEmail.trim() && { personalEmail: value.personalEmail.trim() }),
    displayName: value.displayName.trim(),
    role: value.role,
    telegram: value.telegram.trim() ? normalizeTelegram(value.telegram) : undefined,
    phone: hasRealPhone(value.phone) ? value.phone : undefined,
    ...professionFields(value, undefined),
    // task-i18n-stage2 (Task 3, Step 6) — interface language picked in
    // the "Данные" step below.
    locale: value.locale,
    paymentMethod,
    ...(paymentMethod === 'USDT_ERC20' && {
      walletUsdtErc20: value.walletUsdtErc20.trim(),
      ...(value.walletUsdtLabel.trim() && { walletUsdtLabel: value.walletUsdtLabel.trim() }),
    }),
    ...(paymentMethod === 'BANK_UAH_FOP' && {
      bankUahRecipient: value.bankUahRecipient.trim(),
      bankUahIban: value.bankUahIban.trim(),
      bankUahRnokpp: value.bankUahRnokpp.trim(),
      ...(value.bankUahBankName.trim() && { bankUahBankName: value.bankUahBankName.trim() }),
    }),
    ...(isSenior && {
      seniorSharePercent: value.seniorSharePercent,
      // Drop role - phase 1 (AC3): when JOIN_DROP_TEAM, omit HR —
      // backend reads it from the chosen drop-team.
      // Sending stale arrays would just be ignored, but omitting
      // them keeps the payload truthful.
      ...(!isJoinDropTeam && {
        hrIds,
      }),
      ...(value.teamMode === 'JOIN_DROP_TEAM' && {
        teamMode: 'JOIN_DROP_TEAM' as TeamMode,
        dropTeamId: value.dropTeamId,
      }),
    }),
    // task-manager-share-slider: a MANAGER has no salary; his share of net profit goes in the
    // same create request instead.
    ...(isManager && { managerSharePercent: value.managerSharePercent }),
    ...(!isSenior &&
      !isManager &&
      String(value.monthlySalary).trim() && {
        monthlySalary: computeSalaryUsd() ?? undefined,
        salaryCurrency: 'USD',
      }),
    // ut-13: project optional for JUNIOR. Only attach if explicitly chosen.
    ...(value.role === 'JUNIOR' &&
      value.projectId && {
        projectId: value.projectId,
      }),
    // Contract data — legal full name for MSA contract (optional at create time). A MANAGER signs
    // no contract and his form hides these fields, so text typed under another role is dropped.
    ...(!isManager &&
      value.legalFullName.trim() && {
        legalFullName: value.legalFullName.trim(),
      }),
    ...(!isManager &&
      value.registrationAddress.trim() && {
        registrationAddress: value.registrationAddress.trim(),
      }),
  }
  return payload
}

/** The slice of the form's values the DROP-create payload reads. */
export type CreateDropFormValue = {
  email: string
  displayName: string
  telegram: string
  phone: string
  techStack: string[]
  dropSharePercent: number
  paymentMethod: PaymentMethod
  walletUsdtErc20: string
  walletUsdtLabel: string
  bankUahRecipient: string
  bankUahIban: string
  bankUahRnokpp: string
  bankUahBankName: string
  legalFullName: string
  registrationAddress: string
}

/**
 * DROP-create payload (dedicated provisioning endpoint). Verbatim move from
 * `onSubmit`; the HR-required gate, `createDropSchema.safeParse` and `mutate`
 * stay in the caller.
 */
export function buildCreateDropPayload(
  value: CreateDropFormValue,
  { hrIds }: { hrIds: string[] },
): CreateDropDto {
  const payload: CreateDropDto = {
    email: value.email.trim(),
    displayName: value.displayName.trim(),
    telegram: value.telegram.trim() ? normalizeTelegram(value.telegram) : undefined,
    phone: hasRealPhone(value.phone) ? value.phone : undefined,
    ...(value.techStack.length > 0 && { techStack: value.techStack }),
    dropSharePercent: value.dropSharePercent,
    paymentMethod: value.paymentMethod,
    ...(value.paymentMethod === 'USDT_ERC20' && {
      walletUsdtErc20: value.walletUsdtErc20.trim(),
      ...(value.walletUsdtLabel.trim() && {
        walletUsdtLabel: value.walletUsdtLabel.trim(),
      }),
    }),
    ...(value.paymentMethod === 'BANK_UAH_FOP' && {
      bankUahRecipient: value.bankUahRecipient.trim(),
      bankUahIban: value.bankUahIban.trim(),
      bankUahRnokpp: value.bankUahRnokpp.trim(),
      ...(value.bankUahBankName.trim() && {
        bankUahBankName: value.bankUahBankName.trim(),
      }),
    }),
    hrIds,
    // Данные для контракта — DROP still gets an MSA contract (owner
    // decision). legalFullName is REQUIRED (schema + UI validator);
    // registrationAddress is optional. Previously omitted from this
    // branch → the admin's input was silently lost (legal_full_name=null).
    ...(value.legalFullName.trim() && {
      legalFullName: value.legalFullName.trim(),
    }),
    ...(value.registrationAddress.trim() && {
      registrationAddress: value.registrationAddress.trim(),
    }),
  }
  return payload
}

/** The slice of the form's values the wizard createdUserId-PATCH payload reads. */
export type WizardUpdateFormValue = {
  role: Role
  displayName: string
  telegram: string
  phone: string
  techStack: string[]
  technicalRoles: SeniorSelectableRole[]
  seniorSharePercent: number
  monthlySalary: unknown
  salaryCurrency: Currency
  paymentMethod: PaymentMethod
  walletUsdtErc20: string
  walletUsdtLabel: string
  bankUahRecipient: string
  bankUahIban: string
  bankUahRnokpp: string
  bankUahBankName: string
  legalFullName: string
  registrationAddress: string
}

/**
 * Wizard «Назад» → edit → «Далее» PATCH-on-create payload (A3-3 AC6). Verbatim
 * move from `onSubmit`; `adminUpdateUserSchema.safeParse` and `mutate` stay in
 * the caller.
 */
export function buildWizardUpdatePayload(
  value: WizardUpdateFormValue,
  { hrIds, exchangeRates }: CreateUserPayloadDeps,
): AdminUpdateUserDto {
  const isSenior = value.role === 'SENIOR'
  const paymentMethodUpdate: PaymentMethod =
    isSenior || value.role === 'ADMIN' ? 'USDT_ERC20' : value.paymentMethod
  const updatePayload: AdminUpdateUserDto = {
    displayName: value.displayName.trim(),
    telegram: value.telegram.trim() ? normalizeTelegram(value.telegram) : null,
    phone: hasRealPhone(value.phone) ? value.phone : null,
    ...professionFields(value, null),
    paymentMethod: paymentMethodUpdate,
    ...(paymentMethodUpdate === 'USDT_ERC20' && {
      walletUsdtErc20: value.walletUsdtErc20.trim() || null,
      walletUsdtLabel: value.walletUsdtLabel.trim() || null,
    }),
    ...(paymentMethodUpdate === 'BANK_UAH_FOP' && {
      bankUahRecipient: value.bankUahRecipient.trim() || null,
      bankUahIban: value.bankUahIban.trim() || null,
      bankUahRnokpp: value.bankUahRnokpp.trim() || null,
      bankUahBankName: value.bankUahBankName.trim() || null,
    }),
    ...(isSenior && {
      seniorSharePercent: value.seniorSharePercent,
      hrIds,
    }),
    ...(!isSenior && {
      monthlySalary: value.monthlySalary
        ? computeMonthlySalaryUsd({
            monthlySalary: value.monthlySalary,
            salaryCurrency: value.salaryCurrency,
            exchangeRates,
          })
        : null,
      salaryCurrency: 'USD',
    }),
    ...(value.legalFullName.trim() && {
      legalFullName: value.legalFullName.trim(),
    }),
    ...(value.registrationAddress.trim() && {
      registrationAddress: value.registrationAddress.trim(),
    }),
  }
  return updatePayload
}

/** The slice of the form's values the normal-EDIT payload reads. */
export type EditUserFormValue = {
  email: string
  role: Role
  displayName: string
  telegram: string
  phone: string
  techStack: string[]
  technicalRoles: SeniorSelectableRole[]
  seniorSharePercent: number
  dropSharePercent: number
  managerSharePercent: number
  monthlySalary: unknown
  salaryCurrency: Currency
  paymentMethod: PaymentMethod
  walletUsdtErc20: string
  walletUsdtLabel: string
  bankUahRecipient: string
  bankUahIban: string
  bankUahRnokpp: string
  bankUahBankName: string
  legalFullName: string
  registrationAddress: string
}

/** Everything the EDIT payload closes over beyond the form `value`. */
export type EditUserPayloadDeps = CreateUserPayloadDeps & {
  /** The user as last fetched; only its stored role is read. */
  editingUser: UserProfileDto | null
  /**
   * The user the form was filled from. Money, payout details and the email that still equal it stay
   * off the wire, so a save does not undo a value someone else stored while the form was open.
   */
  seededUser: UserProfileDto | null
  /** The person moved the drop share, even if back to where it was. */
  dropShareTouched: boolean
  /** The senior's team as seeded from the server (`useTeamSelection`); null until seeded. */
  seededTeam: SeededTeamSnapshot | null
}

/**
 * The payout part of an edit. The method and the details it requires describe one destination, so a
 * change of any of them sends the complete set. A lone change of the optional field goes alone: the
 * details next to it may be older than the stored ones. Fields of the method not chosen are hidden
 * and never count. A SENIOR or an ADMIN sees the wallet fields only, whatever method is stored: only
 * a changed wallet replaces a stored bank method (with the method the API clears the bank details).
 * The form's role decides, as it does for the fields on screen.
 */
function paymentChange(
  value: EditUserFormValue,
  seededUser: UserProfileDto | null,
): AdminUpdateUserDto {
  if (!seededUser) return {}
  const usdtOnly = defaultPaymentMethod(value.role) === 'USDT_ERC20'
  const paymentMethod = usdtOnly ? 'USDT_ERC20' : value.paymentMethod
  // the form was filled from the stored role, so a missing method falls back to that role's default
  const methodChanged =
    !usdtOnly &&
    paymentMethod !== (seededUser.paymentMethod ?? defaultPaymentMethod(seededUser.role))
  const changed = (
    key:
      | 'walletUsdtErc20'
      | 'walletUsdtLabel'
      | 'bankUahRecipient'
      | 'bankUahIban'
      | 'bankUahRnokpp'
      | 'bankUahBankName',
  ) => value[key].trim() !== (seededUser[key] ?? '').trim()

  if (paymentMethod === 'USDT_ERC20') {
    const label = { walletUsdtLabel: value.walletUsdtLabel.trim() || null }
    if (methodChanged || changed('walletUsdtErc20')) {
      return { paymentMethod, walletUsdtErc20: value.walletUsdtErc20.trim() || null, ...label }
    }
    return changed('walletUsdtLabel') ? label : {}
  }
  const bankName = { bankUahBankName: value.bankUahBankName.trim() || null }
  if (
    methodChanged ||
    changed('bankUahRecipient') ||
    changed('bankUahIban') ||
    changed('bankUahRnokpp')
  ) {
    return {
      paymentMethod,
      bankUahRecipient: value.bankUahRecipient.trim() || null,
      bankUahIban: value.bankUahIban.trim() || null,
      bankUahRnokpp: value.bankUahRnokpp.trim() || null,
      ...bankName,
    }
  }
  return changed('bankUahBankName') ? bankName : {}
}

/**
 * Normal EDIT (PATCH) payload. Verbatim move from `onSubmit`, including the
 * change-detection against `seededUser` (`paymentChange`, `shareChanged`, email);
 * `adminUpdateUserSchema.safeParse` and `mutate` stay in the caller.
 */
export function buildEditUpdatePayload(
  value: EditUserFormValue,
  {
    editingUser,
    seededUser,
    dropShareTouched,
    hrIds,
    exchangeRates,
    seededTeam,
  }: EditUserPayloadDeps,
): AdminUpdateUserDto {
  const isSenior = value.role === 'SENIOR'
  const isDrop = value.role === 'DROP'

  // task-648-fix-round-2 (SR-M-5): see the payload comment below. With
  // no seeded user to compare against there is no evidence the
  // operator changed anything, so the field stays off the wire.
  // `seniorSharePercent` is a non-nullable `number` on `UserProfileDto`,
  // so no `?? 26` fallback: it would be unreachable.
  const shareChanged = !!seededUser && value.seniorSharePercent !== seededUser.seniorSharePercent

  // CR5-L-1 (manager-role plan PR 3): the team HRs go on the wire only when they differ from the
  // seeded team. An untouched save would otherwise re-send them and trip the API's team-scope check
  // (a MANAGER editing a senior whose edit team he cannot write). No seeded team: no evidence, omit.
  const seededHrIds = new Set(seededTeam?.hrIds)
  const hrIdsChanged =
    !!seededTeam &&
    (hrIds.length !== seededTeam.hrIds.length || hrIds.some((id) => !seededHrIds.has(id)))

  const payload: AdminUpdateUserDto = {
    ...(seededUser &&
      value.email.trim() !== seededUser.email && {
        email: value.email.trim(),
      }),
    displayName: value.displayName.trim(),
    telegram: value.telegram.trim() ? normalizeTelegram(value.telegram) : null,
    phone: hasRealPhone(value.phone) ? value.phone : null,
    ...professionFields(value, null),
    // task-648-fix-round-2 (SR-M-5 / QA-HIGH-3): the share % goes on
    // the wire ONLY when the operator actually moved it. It used to be
    // included on every save of a SENIOR — so an admin editing a phone
    // number sent `seniorSharePercent` too, and the backend's
    // "requested == active" branch (removed this round) read that as an
    // explicit "cancel the live proposal". Manual QA reproduced the
    // full path: one phone edit, `PENDING → CANCELLED`, no signal.
    // Same rule the project form has always used (`overrideChanged` in
    // `$projectId.tsx`): compare against the stored values the
    // form was seeded with, so a value typed and typed back also counts
    // as unchanged.
    ...(isSenior && {
      ...(shareChanged && { seniorSharePercent: value.seniorSharePercent }),
      ...(hrIdsChanged && { hrIds }),
    }),
    // Prod bug fix: DROP's «Доля дропа (%)» edit was silently dropped —
    // this branch was missing entirely, unlike the isSenior one above.
    // The field renders and submits fine, but nothing carried the new
    // value to the PATCH body, so admin edits never persisted.
    ...(isDrop &&
      // no stored share is shown as the default: chosen on purpose, the default is a change too
      (value.dropSharePercent !== (seededUser?.dropSharePercent ?? DEFAULT_DROP_SHARE_PERCENT) ||
        (seededUser?.dropSharePercent === null && dropShareTouched)) && {
        dropSharePercent: value.dropSharePercent,
      }),
    // DROP has no salary field in the finance section (Section 4 renders
    // SENIOR-slider / DROP-slider / salary-field, mutually exclusive) —
    // exclude it here so the payload doesn't re-send/clamp salaryCurrency
    // for a role that never had a salary to begin with.
    ...(!isSenior &&
      value.role !== 'DROP' &&
      // the PATCH sends no role, so the stored role decides (a MANAGER has no salary)
      (editingUser?.role ?? value.role) !== 'MANAGER' &&
      isSalaryChanged(value, seededUser) && {
        monthlySalary: value.monthlySalary
          ? computeMonthlySalaryUsd({
              monthlySalary: value.monthlySalary,
              salaryCurrency: value.salaryCurrency,
              exchangeRates,
            })
          : null,
        salaryCurrency: 'USD',
      }),
    // Contract data — legal full name for MSA contract. Empty string → omit
    // (backend treats absence as "no change").
    ...(value.legalFullName.trim() && {
      legalFullName: value.legalFullName.trim(),
    }),
    // ФОП юридические данные — передаём null при очистке поля.
    registrationAddress: value.registrationAddress.trim() || null,
    ...paymentChange(value, seededUser),
  }
  return payload
}

/**
 * task-manager-share-slider (AC 3): the new manager share for `PATCH users/:id/manager-share`, or
 * undefined when nothing is to be sent. Compares against the user the form was seeded with, where a
 * stored NULL counts as 0. No loaded snapshot value (a non-ADMIN viewer, or the full profile still loading)
 * means no evidence of a change, so nothing is sent.
 */
export function managerShareChange(
  value: { role: string; managerSharePercent: number },
  editingUser: Pick<UserProfileDto, 'role'> | null,
  seededUser: Pick<UserProfileDto, 'managerSharePercent'> | null,
): number | undefined {
  // the user PATCH sends no role, so the stored role decides
  const role = editingUser?.role ?? value.role
  if (role !== 'MANAGER' || seededUser?.managerSharePercent === undefined) return undefined
  return value.managerSharePercent === (seededUser.managerSharePercent ?? 0)
    ? undefined
    : value.managerSharePercent
}
