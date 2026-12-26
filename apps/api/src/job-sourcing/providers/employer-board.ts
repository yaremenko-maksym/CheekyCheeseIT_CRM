import type { JobSourceType } from '@crm/shared'

/** An employer-board ATS (Greenhouse/Lever/Ashby/Recruitee/…): the `_ATS` provider family. */
export function isEmployerBoard(type: JobSourceType): boolean {
  return type.endsWith('_ATS')
}
