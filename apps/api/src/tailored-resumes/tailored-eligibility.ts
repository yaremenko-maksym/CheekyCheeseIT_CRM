import { isLatinScript, type ResumeContent, type TailoredEligibility } from '@crm/shared'

export type EligibilityInput = {
  /**
   * `textLatin` is `isTextLatin` of the base's content; it matters only for a VERIFIED base.
   * `undefined`: the base stopped being VERIFIED before its text was read.
   */
  base: { verificationStatus: string; textLatin: boolean | undefined } | null
  displayName: string
  /** True only while a DETAIL_FETCH for the posting is queued (an open 404 or a manual card is not). */
  detailPending: boolean
}

/** The text a tailored run sends to a model; languages, education and links are never sent. */
function sentTexts(c: ResumeContent): string[] {
  return [
    c.summary,
    ...c.skills,
    ...c.experience.flatMap((e) => [e.role, e.company, e.period, ...e.bullets]),
  ]
}

/**
 * Whether every text a tailored run sends is Latin-script; a base that fails is NON_ENGLISH.
 * The answer is stored per verification: a change of this rule (`sentTexts`, `isLatinScript`) must
 * also clear `senior_resumes.verified_text_latin_at`, or the old answers stay in use.
 */
export function isTextLatin(content: ResumeContent): boolean {
  return sentTexts(content).every(isLatinScript)
}

/** Whether a tailored resume can start, in the order the senior must fix things. */
export function eligibilityOf(input: EligibilityInput): TailoredEligibility {
  const { base } = input
  if (base === null || base.verificationStatus !== 'VERIFIED') return 'NO_VERIFIED_RESUME'
  if (base.textLatin === undefined) return 'NO_VERIFIED_RESUME'
  if (!isLatinScript(input.displayName)) return 'NON_LATIN_NAME'
  if (!base.textLatin) return 'NON_ENGLISH'
  if (input.detailPending) return 'POSTING_PENDING'
  return 'READY'
}
