/**
 * What each creator may set on a new user or drop: the service input built from the parsed body of
 * `POST /users` and `POST /users/drops`. The role checks run in `UsersController` before these.
 */

import type { z } from 'zod'
import type {
  CreateDropDto,
  CreateUserDto,
  HrCreateSeniorDto,
  managerCreateDropSchema,
  managerCreateUserSchema,
  SessionUser,
} from '@crm/shared'
import type { CreateDropInput } from './drop-creation.service'
import type { CreateUserInput } from './user-creation.service'

/** An ADMIN: every field of the schema, payout requisites included, except the retired `accountantId`. */
export function adminCreateUserInput(
  dto: CreateUserDto,
  currentUser: SessionUser,
): CreateUserInput {
  return {
    email: dto.email,
    personalEmail: dto.personalEmail ?? null,
    displayName: dto.displayName,
    role: dto.role,
    telegram: dto.telegram ?? null,
    phone: dto.phone ?? null,
    avatarUrl: dto.avatarUrl ?? null,
    techStack: dto.techStack ?? null,
    technicalRoles: dto.technicalRoles,
    ...(dto.seniorSharePercent !== undefined && { seniorSharePercent: dto.seniorSharePercent }),
    // Owner 2026-12-09: written in the same insert (no create-then-PATCH); ADMIN-only path.
    ...(dto.managerSharePercent !== undefined && {
      managerSharePercent: dto.managerSharePercent,
    }),
    monthlySalary: dto.monthlySalary ?? null,
    ...(dto.salaryCurrency !== undefined && { salaryCurrency: dto.salaryCurrency }),
    hrIds: dto.hrIds ?? [],
    projectId: dto.projectId ?? null,
    // `paymentMethod` is required by createUserSchema — always defined here.
    paymentMethod: dto.paymentMethod,
    walletUsdtErc20: dto.walletUsdtErc20 ?? null,
    walletUsdtLabel: dto.walletUsdtLabel ?? null,
    bankUahRecipient: dto.bankUahRecipient ?? null,
    bankUahIban: dto.bankUahIban ?? null,
    bankUahRnokpp: dto.bankUahRnokpp ?? null,
    bankUahBankName: dto.bankUahBankName ?? null,
    ...(dto.teamMode !== undefined && { teamMode: dto.teamMode }),
    ...(dto.dropTeamId !== undefined && { dropTeamId: dto.dropTeamId }),
    // A MANAGER may be created without a legal name (createUserSchema exempts him); the key is then left out.
    ...(dto.legalFullName !== undefined && { legalFullName: dto.legalFullName }),
    ...(dto.registrationAddress !== undefined && {
      registrationAddress: dto.registrationAddress,
    }),
    // task-i18n-stage2 (Task 3).
    ...(dto.locale !== undefined && { locale: dto.locale }),
    actorRole: currentUser.role,
    actorId: currentUser.id,
    impersonatorId: currentUser.impersonatorId,
  }
}

/** An HR: a SENIOR without salary, requisites, legal name, address or personal e-mail, whatever the body says. */
export function hrCreateUserInput(
  dto: HrCreateSeniorDto,
  currentUser: SessionUser,
): CreateUserInput {
  return {
    email: dto.email,
    // §4.4: the personal address (PII the invite flow emails) is ADMIN-only.
    personalEmail: null,
    displayName: dto.displayName,
    role: dto.role,
    telegram: dto.telegram ?? null,
    phone: dto.phone ?? null,
    avatarUrl: dto.avatarUrl ?? null,
    techStack: dto.techStack ?? null,
    technicalRoles: dto.technicalRoles,
    ...(dto.seniorSharePercent !== undefined && { seniorSharePercent: dto.seniorSharePercent }),
    monthlySalary: null,
    hrIds: dto.hrIds ?? [],
    projectId: dto.projectId ?? null,
    walletUsdtErc20: null,
    walletUsdtLabel: null,
    bankUahRecipient: null,
    bankUahIban: null,
    bankUahRnokpp: null,
    bankUahBankName: null,
    ...(dto.teamMode !== undefined && { teamMode: dto.teamMode }),
    ...(dto.dropTeamId !== undefined && { dropTeamId: dto.dropTeamId }),
    ...(dto.locale !== undefined && { locale: dto.locale }),
    ...(dto.managerId !== undefined && { teamManagerId: dto.managerId }),
    // MED-3 (security-review round 2): lets the service scope
    // teamMode=JOIN_DROP_TEAM to a drop-team the HR actor actually
    // belongs to (see UsersService.createUser's check).
    actorRole: currentUser.role,
    actorId: currentUser.id,
    impersonatorId: currentUser.impersonatorId,
  }
}

/** A MANAGER: share and salary, but no requisites and no personal e-mail. */
export function managerCreateUserInput(
  dto: z.infer<typeof managerCreateUserSchema>,
  currentUser: SessionUser,
): CreateUserInput {
  return {
    email: dto.email,
    personalEmail: null,
    displayName: dto.displayName,
    role: dto.role,
    telegram: dto.telegram ?? null,
    phone: dto.phone ?? null,
    avatarUrl: dto.avatarUrl ?? null,
    techStack: dto.techStack ?? null,
    technicalRoles: dto.technicalRoles,
    ...(dto.seniorSharePercent !== undefined && { seniorSharePercent: dto.seniorSharePercent }),
    monthlySalary: dto.monthlySalary ?? null,
    ...(dto.salaryCurrency !== undefined && { salaryCurrency: dto.salaryCurrency }),
    hrIds: dto.hrIds ?? [],
    projectId: dto.projectId ?? null,
    walletUsdtErc20: null,
    walletUsdtLabel: null,
    bankUahRecipient: null,
    bankUahIban: null,
    bankUahRnokpp: null,
    bankUahBankName: null,
    ...(dto.teamMode !== undefined && { teamMode: dto.teamMode }),
    ...(dto.dropTeamId !== undefined && { dropTeamId: dto.dropTeamId }),
    ...(dto.legalFullName !== undefined && { legalFullName: dto.legalFullName }),
    ...(dto.registrationAddress !== undefined && {
      registrationAddress: dto.registrationAddress,
    }),
    ...(dto.locale !== undefined && { locale: dto.locale }),
    actorRole: currentUser.role,
    actorId: currentUser.id,
    impersonatorId: currentUser.impersonatorId,
  }
}

/** An ADMIN: the drop with its payout requisites. */
export function adminCreateDropInput(dto: CreateDropDto): CreateDropInput {
  return {
    email: dto.email,
    displayName: dto.displayName,
    telegram: dto.telegram ?? null,
    phone: dto.phone ?? null,
    avatarUrl: dto.avatarUrl ?? null,
    techStack: dto.techStack ?? null,
    ...(dto.dropSharePercent !== undefined && { dropSharePercent: dto.dropSharePercent }),
    paymentMethod: dto.paymentMethod,
    walletUsdtErc20: dto.walletUsdtErc20 ?? null,
    walletUsdtLabel: dto.walletUsdtLabel ?? null,
    bankUahRecipient: dto.bankUahRecipient ?? null,
    bankUahIban: dto.bankUahIban ?? null,
    bankUahRnokpp: dto.bankUahRnokpp ?? null,
    bankUahBankName: dto.bankUahBankName ?? null,
    // Contract data — persist so the drop's MSA contract renders the legal
    // full name / registration address the admin typed (previously dropped).
    legalFullName: dto.legalFullName ?? null,
    registrationAddress: dto.registrationAddress ?? null,
    ...(dto.locale !== undefined && { locale: dto.locale }),
    hrIds: dto.hrIds,
  }
}

/** A MANAGER: the drop without payout requisites. */
export function managerCreateDropInput(
  dto: z.infer<typeof managerCreateDropSchema>,
): CreateDropInput {
  return {
    email: dto.email,
    displayName: dto.displayName,
    telegram: dto.telegram ?? null,
    phone: dto.phone ?? null,
    avatarUrl: dto.avatarUrl ?? null,
    techStack: dto.techStack ?? null,
    ...(dto.dropSharePercent !== undefined && { dropSharePercent: dto.dropSharePercent }),
    legalFullName: dto.legalFullName ?? null,
    registrationAddress: dto.registrationAddress ?? null,
    ...(dto.locale !== undefined && { locale: dto.locale }),
    hrIds: dto.hrIds,
  }
}
