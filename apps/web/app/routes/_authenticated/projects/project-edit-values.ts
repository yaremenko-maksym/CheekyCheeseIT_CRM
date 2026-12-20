import type { ProjectDetailDto, UpdateProjectDto } from '@crm/shared'
import { IT_DOMAINS, type ItDomain } from '@crm/shared'
import type { Currency } from '@/components/ui/amount-currency-input'

/**
 * Defensive coercion: if a project row has a `domain` value that is not
 * a member of the current `IT_DOMAINS` enum (legacy seed data, or
 * external/manual writes that bypass the API validator), fall back to
 * `'Other'`, so the select shows a valid option. The save sends `domain` only
 * when the user changed it, so a legacy value is not rewritten silently.
 */
function coerceDomain(value: string | null | undefined): ItDomain {
  return (IT_DOMAINS as readonly string[]).includes(value ?? '') ? (value as ItDomain) : 'Other'
}

/** What the edit form shows for a project. */
export function toFormValues(project: ProjectDetailDto) {
  return {
    name: project.name ?? '',
    companyName: project.companyName ?? '',
    domain: coerceDomain(project.domain),
    logoDocumentId: project.logoDocumentId ?? null,
    logoExternalUrl: project.logoExternalUrl ?? null,
    rate: (project.rate ?? '') as unknown as number,
    currency: (project.currency ?? 'USDT') as Currency,
    seniorSharePercentOverride: project.seniorSharePercentOverride ?? null,
    // task-drop-share-override-and-receiver (Surface A). Same null-default
    // convention as seniorSharePercentOverride above.
    dropSharePercentOverride: project.dropSharePercentOverride ?? null,
    techStack: project.techStack ?? '',
    teamSize: project.teamSize ?? '',
    benefits: project.benefits ?? '',
    // task-drop-share-override-and-receiver (Surface C). paymentType is now a
    // 3-value enum Select — default to the backend's own default ('FOP') so a
    // legacy/never-set project still shows a valid, disabled-for-non-editors
    // selection instead of an empty Select.
    paymentType: project.paymentType ?? 'FOP',
    salaryReview: project.salaryReview ?? '',
    corpTech: project.corpTech ?? '',
    notesGeneral: project.notesGeneral ?? '',
  }
}

export type ProjectFormValues = ReturnType<typeof toFormValues>
type FormKey = keyof ProjectFormValues

/** Fields that are one value for the user: an amount with its currency, a logo file or a logo link. */
const LINKED: readonly (readonly FormKey[])[] = [
  ['rate', 'currency'],
  ['logoDocumentId', 'logoExternalUrl'],
]

/** The fields the user has not touched: the form still shows what `baseline` put there. */
export function untouchedKeys(values: ProjectFormValues, baseline: ProjectFormValues): FormKey[] {
  return (Object.keys(baseline) as FormKey[]).filter((key) =>
    (LINKED.find((group) => group.includes(key)) ?? [key]).every((k) => values[k] === baseline[k]),
  )
}

function toUpdate(values: ProjectFormValues): UpdateProjectDto {
  return {
    name: values.name.trim() || undefined,
    companyName: values.companyName.trim() || undefined,
    domain: values.domain,
    logoDocumentId: values.logoDocumentId,
    logoExternalUrl: values.logoExternalUrl,
    rate: Number(values.rate) || undefined,
    currency: values.currency,
    seniorSharePercentOverride: values.seniorSharePercentOverride ?? null,
    dropSharePercentOverride: values.dropSharePercentOverride ?? null,
    techStack: values.techStack.trim() || null,
    teamSize: values.teamSize.trim() || null,
    benefits: values.benefits.trim() || null,
    paymentType: values.paymentType,
    salaryReview: values.salaryReview.trim() || null,
    corpTech: values.corpTech.trim() || null,
    notesGeneral: values.notesGeneral.trim() || null,
  }
}

/** The API refuses these keys from a caller who may not edit them, even with an unchanged value. */
const FINANCE_ONLY_KEYS: readonly string[] = [
  'seniorSharePercentOverride',
  'dropSharePercentOverride',
  'paymentType',
]

/**
 * The PATCH body: only the fields the user changed, so a save does not write old data over a change
 * somebody else made meanwhile. `undefined` (an emptied name or rate) is never sent. A changed rate
 * or currency sends both, as shown: 50 typed beside EUR must not become 50 of a newer currency.
 */
export function changedFields(
  values: ProjectFormValues,
  baseline: ProjectFormValues,
  canEditOverride: boolean,
): UpdateProjectDto {
  const next = toUpdate(values)
  const before = toUpdate(baseline)
  const changed = (key: keyof UpdateProjectDto) =>
    next[key] !== undefined && next[key] !== before[key]
  const amountChanged = changed('rate') || changed('currency')
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => {
      if (FINANCE_ONLY_KEYS.includes(key) && !canEditOverride) return false
      if (key === 'rate' || key === 'currency') return amountChanged && value !== undefined
      return changed(key as keyof UpdateProjectDto)
    }),
  )
}
