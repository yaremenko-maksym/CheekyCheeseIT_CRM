import { createHash } from 'node:crypto'

import { RESUME_TEMPLATE_NAMES, type ResumeTemplateName } from '@crm/shared'

/**
 * The template for a new resume: the catalog name least used among the
 * senior's team members, ties broken by `sha256(userId) mod 4` (spec §6) —
 * the walk starts at that catalog index, so neighbours differ deterministically.
 */
export function pickTemplateName(
  counts: Partial<Record<ResumeTemplateName, number>>,
  userId: string,
): ResumeTemplateName {
  const hash = createHash('sha256').update(userId).digest('hex')
  const start = Number(BigInt(`0x${hash}`) % BigInt(RESUME_TEMPLATE_NAMES.length))
  const order = [
    ...RESUME_TEMPLATE_NAMES.slice(start),
    // Stryker disable next-line MethodExpression: equivalent — only the first least-used name is read, and a whole catalog after the tail repeats names already met
    ...RESUME_TEMPLATE_NAMES.slice(0, start),
  ]
  const least = Math.min(...order.map((name) => counts[name] ?? 0))
  return order.find((name) => (counts[name] ?? 0) === least) ?? 'classic'
}
