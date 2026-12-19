import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { InterviewDto, InterviewStage, MeetingRecorderMediaArtifactDto } from '@crm/shared'

export const ACTIVE_STAGES: InterviewStage[] = [
  // task-sources-07c: HR submitted the senior to a sourced vacancy, no answer yet. First column,
  // matching the `interview_stage` Postgres order (SUBMITTED BEFORE HR_SCREEN).
  'SUBMITTED',
  'HR_SCREEN',
  'ENGLISH_CHECK',
  'TECH_INTERVIEW',
  'FINAL_INTERVIEW',
  'CLIENT_INTERVIEW',
  'OFFER_RECEIVED',
]

export const TERMINAL_STAGES: InterviewStage[] = ['HIRED', 'REJECTED', 'ARCHIVED']

export const ALL_STAGES: InterviewStage[] = [...ACTIVE_STAGES, ...TERMINAL_STAGES]

export const RECORDING_MEDIA_ROLE_LABEL_MESSAGES = {
  'tab-recording': msg`Запис вкладки`,
  'microphone-recording': msg`Запис мікрофона`,
  'self-video': msg`Відео з камери`,
} satisfies Record<MeetingRecorderMediaArtifactDto['role'], MessageDescriptor>

// Canon terms — CONTEXT.md «Волна c — web-projects». satisfies WITHOUT
// `as const` (урок #707): `as const satisfies …` disables Stryker for the
// whole block (0 mutants).
export const STAGE_LABEL_MESSAGES: Record<InterviewStage, MessageDescriptor> = {
  // Reads as a state, not an action: nobody has screened anybody yet, HR has only sent the senior
  // in. Kept to one word so it fits the fixed w-44 Kanban column (same constraint as OFFER_RECEIVED).
  SUBMITTED: msg`Надіслано`, // en: Submitted
  HR_SCREEN: msg`HR-скринінг`, // en: HR screen
  ENGLISH_CHECK: msg`Англійська`, // en: English
  TECH_INTERVIEW: msg`Технічна`, // en: Technical
  FINAL_INTERVIEW: msg`Фінальна`, // en: Final
  CLIENT_INTERVIEW: msg`З клієнтом`, // en: Client
  // uk shortened to one word (UX-M-1, fix-round B): "Оффер отримано" truncated
  // to "ОФФЕР ОТРИМА…" in the fixed w-44 (176px) Kanban column at every width
  // — the column is not fluid. Anglicism kept per owner decision; only the
  // length changed. en unaffected, already fits.
  OFFER_RECEIVED: msg`Оффер`, // en: Offer received
  HIRED: msg`Найнято`, // en: Hired
  REJECTED: msg`Відмова`, // en: Rejected
  ARCHIVED: msg`Архів`, // en: Archived
} satisfies Record<InterviewStage, MessageDescriptor>

// Stage colors — semantic, harmonised palette (owner verdict 2026-06-23).
// Active stages: vivid enough to distinguish, not "acid".
// Terminal stages (HIRED / REJECTED / ARCHIVED): subdued — they recede relative
// to the active pipeline. Brand yellow is NOT used here (reserved for CTA/shell).
export const STAGE_COLORS: Record<InterviewStage, string> = {
  // Active pipeline — clear semantic hues, harmonised intensity
  SUBMITTED: 'border-l-teal-400',
  HR_SCREEN: 'border-l-blue-400',
  ENGLISH_CHECK: 'border-l-violet-400',
  TECH_INTERVIEW: 'border-l-amber-400',
  FINAL_INTERVIEW: 'border-l-orange-400',
  CLIENT_INTERVIEW: 'border-l-sky-400',
  OFFER_RECEIVED: 'border-l-emerald-400',
  // Terminal — muted (darker/lower chroma)
  HIRED: 'border-l-emerald-600',
  REJECTED: 'border-l-rose-700',
  ARCHIVED: 'border-l-zinc-500',
}

export const STAGE_BADGE_COLORS: Record<InterviewStage, string> = {
  SUBMITTED: 'bg-teal-500/10 text-teal-300 border-teal-500/20',
  HR_SCREEN: 'bg-blue-500/10 text-blue-300 border-blue-500/20',
  ENGLISH_CHECK: 'bg-violet-500/10 text-violet-300 border-violet-500/20',
  TECH_INTERVIEW: 'bg-amber-500/10 text-amber-300 border-amber-500/20',
  FINAL_INTERVIEW: 'bg-orange-500/10 text-orange-300 border-orange-500/20',
  CLIENT_INTERVIEW: 'bg-sky-500/10 text-sky-300 border-sky-500/20',
  OFFER_RECEIVED: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20',
  HIRED: 'bg-emerald-900/40 text-emerald-500 border-emerald-700/30',
  REJECTED: 'bg-rose-900/30 text-rose-500 border-rose-800/30',
  ARCHIVED: 'bg-zinc-800/50 text-zinc-400 border-zinc-700/30',
}

// Column header — stage label + count badge
export const COLUMN_HEADER_BG: Record<InterviewStage, string> = {
  SUBMITTED: 'bg-teal-500/10 text-teal-300',
  HR_SCREEN: 'bg-blue-500/10 text-blue-300',
  ENGLISH_CHECK: 'bg-violet-500/10 text-violet-300',
  TECH_INTERVIEW: 'bg-amber-500/10 text-amber-300',
  FINAL_INTERVIEW: 'bg-orange-500/10 text-orange-300',
  CLIENT_INTERVIEW: 'bg-sky-500/10 text-sky-300',
  OFFER_RECEIVED: 'bg-emerald-500/10 text-emerald-300',
  // Terminal — muted backgrounds
  HIRED: 'bg-emerald-900/30 text-emerald-500',
  REJECTED: 'bg-rose-900/20 text-rose-500',
  ARCHIVED: 'bg-zinc-800/40 text-zinc-400',
}

// Column background — very subtle tint for spatial grouping
export const COLUMN_BG: Record<InterviewStage, string> = {
  SUBMITTED: 'bg-teal-500/[0.03]',
  HR_SCREEN: 'bg-blue-500/[0.03]',
  ENGLISH_CHECK: 'bg-violet-500/[0.03]',
  TECH_INTERVIEW: 'bg-amber-500/[0.03]',
  FINAL_INTERVIEW: 'bg-orange-500/[0.03]',
  CLIENT_INTERVIEW: 'bg-sky-500/[0.03]',
  OFFER_RECEIVED: 'bg-emerald-500/[0.03]',
  HIRED: 'bg-emerald-950/[0.04]',
  REJECTED: 'bg-rose-950/[0.04]',
  ARCHIVED: 'bg-zinc-900/[0.05]',
}

export function getNextStage(stage: InterviewStage): InterviewStage | null {
  const activeIdx = ACTIVE_STAGES.indexOf(stage)
  if (activeIdx < 0 || activeIdx >= ACTIVE_STAGES.length - 1) return null
  return ACTIVE_STAGES[activeIdx + 1] ?? null
}

/** Backlog 468: HR submitted the vacancy again while its senior kept the card in the archive. */
export function isResubmitted(interview: InterviewDto): boolean {
  return interview.stage === 'ARCHIVED' && Boolean(interview.resubmittedAt)
}

export function getPrevStage(stage: InterviewStage): InterviewStage | null {
  const activeIdx = ACTIVE_STAGES.indexOf(stage)
  if (activeIdx <= 0) return null
  return ACTIVE_STAGES[activeIdx - 1] ?? null
}
