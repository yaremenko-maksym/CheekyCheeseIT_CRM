import { createProjectSchema } from '@crm/shared'
import { translateZodIssue } from '@/lib/axios-utils'
import { parseStrictAmount } from '@/lib/utils'

const parseRateText = (text: string) =>
  createProjectSchema.shape.rate.safeParse(parseStrictAmount(text))

/** The typed rate as a number the API takes, or `undefined`. The forms keep the typed text: `Number('45.')` made 455 of 45.5. */
export const parseRate = (text: string): number | undefined => parseRateText(text).data

type Issue = Parameters<typeof translateZodIssue>[0]
const firstIssueText = (error: { issues: Issue[] } | undefined) =>
  error && translateZodIssue(error.issues[0])

export const rateError = (text: string): string | undefined =>
  firstIssueText(parseRateText(text).error)

/** For the project name and the company name: the API has one rule for both. */
export const nameError = (text: string): string | undefined =>
  firstIssueText(createProjectSchema.shape.name.safeParse(text.trim()).error)
