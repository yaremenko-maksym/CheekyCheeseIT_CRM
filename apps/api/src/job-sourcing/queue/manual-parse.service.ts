import { createJevDecisionAdapter, type DecisionPort, type FetchLike } from '@crm/inference'
import {
  DESCRIPTION_MD_MAX,
  jobQueueManualParseResponseSchema,
  MANUAL_COMPANY_MAX,
  MANUAL_TITLE_MAX,
  type JobQueueManualParseResponse,
  type SessionUser,
} from '@crm/shared'
import { ForbiddenException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import { apiError } from '../../common/api-error'
import type { Env } from '../../config/env'
import { DatabaseService } from '../../database/database.service'
import { stripContacts } from '../structuring/contact-strip'
import { descriptionOf, jevBlockBody } from '../structuring/jev-structuring'
import { buildManualStructurer } from '../structuring/model-extraction-wiring'
import { jevPickReply } from './jev-block-pick'
import type { ModelStructurer } from '../structuring/model-structurer'
import { JobQueueScopeService } from './queue-scope.service'

/** The hosted extraction may take this long; the dialog waits for it, so it is short. */
export const PARSE_TIMEOUT_MS = 30_000
/** Jev's own HTTP timeout here: a slow answer is treated as "Jev is down", never a hang. */
export const JEV_TIMEOUT_MS = 10_000
export const VACANCY_QUESTION = 'Does this text describe one job vacancy?'
const VACANCY_QUESTION_ID = 'vacancy'
/** Jev's `probability` is P(true): at or above this the text is a vacancy. */
const VACANCY_THRESHOLD = 0.5
// Stryker disable next-line StringLiteral: equivalent — the version is echoed in the outcome, which the answer never carries
const EXTRACTION_VERSION = 'manual-parse-1'

export const MANUAL_PARSE_PORTS = Symbol('MANUAL_PARSE_PORTS')

export type ManualParsePorts = {
  /** Jev (`JEV_API_KEY`); absent = "Jev is down", so the text is treated as a vacancy. */
  readonly decision: DecisionPort | undefined
  /**
   * A fresh structurer over the extraction worker's `/extract` (the collector's hosted client), with
   * its own one-call budget and the 30 s timeout (`buildManualStructurer`); absent = the 503.
   */
  readonly structurer: (() => ModelStructurer) | undefined
}

/** Jev from `JEV_API_KEY`; absent when the key is unset. Shared with the block pick. */
export function createVacancyDecision(
  config: ConfigService<Env, true> | undefined,
  fetchImpl?: FetchLike,
): DecisionPort | undefined {
  // Stryker disable next-line ObjectLiteral,BooleanLiteral: equivalent — `infer` only types the return
  const apiKey = config?.get('JEV_API_KEY', { infer: true })
  return apiKey
    ? createJevDecisionAdapter({
        apiKey,
        timeoutMs: JEV_TIMEOUT_MS,
        ...(fetchImpl && { fetchImpl }),
      })
    : undefined
}

/** The ports from env. */
export function createManualParsePorts(
  config: ConfigService<Env, true> | undefined,
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl?: FetchLike,
): ManualParsePorts {
  return {
    decision: createVacancyDecision(config, fetchImpl),
    structurer: buildManualStructurer(rawEnv, {
      timeoutMs: PARSE_TIMEOUT_MS,
      ...(fetchImpl && { fetchImpl }),
    }),
  }
}

/** Trimmed and cut to `max`; blank is absent. */
export function field(value: string | null, max: number): string | undefined {
  const cut = value?.trim().slice(0, max).trim()
  return cut ? cut : undefined
}

/** The guarded record as the wire answer: every field trimmed and capped to the response schema. */
export function toParseResponse(record: {
  title: string | null
  company: string | null
  description: string | null
}): JobQueueManualParseResponse {
  const title = field(record.title, MANUAL_TITLE_MAX)
  const companyName = field(record.company, MANUAL_COMPANY_MAX)
  const descriptionMd = field(record.description, DESCRIPTION_MD_MAX)
  return jobQueueManualParseResponseSchema.parse({
    isVacancy: true,
    ...(title && { title }),
    ...(companyName && { companyName }),
    ...(descriptionMd && { descriptionMd }),
  })
}

/**
 * The Jev vacancy gate, shared by the manual parse and the block pick: one `noul` question about the
 * contact-stripped text. Jev down, unset or answering off-contract counts as "yes" (degrade, never
 * break); a throw calls `onUnavailable`, so an outage shows in the logs without the text.
 */
export async function isVacancyText(
  port: DecisionPort | undefined,
  text: string,
  onUnavailable: () => void,
): Promise<boolean> {
  if (port === undefined) return true
  try {
    const res = await port.decide({
      state: { text: stripContacts(text).text },
      questions: [{ id: VACANCY_QUESTION_ID, kind: 'noul', instructions: VACANCY_QUESTION }],
    })
    if (!res.ok || res.answers.length !== 1) return true
    const [answer] = res.answers
    // Stryker disable next-line OptionalChaining: equivalent — the length check above makes `answer` defined
    if (answer?.kind !== 'noul' || answer.id !== VACANCY_QUESTION_ID) return true
    return answer.probability >= VACANCY_THRESHOLD
  } catch {
    onUnavailable()
    return true
  }
}

/**
 * `POST /job-queue/manual/parse` (external vacancy intake, spec §D): the text an HR pasted, or the
 * page text the bookmarklet read in the HR's own browser, in; the vacancy fields out. Nothing is
 * stored, and the text is never logged — only its length and the outcome.
 *
 * 1. The role and scope are re-checked here (`JobQueueScopeService.resolve`), before any model call.
 * 2. Jev answers one `noul` question; below the threshold the answer is `{ isVacancy: false }` and
 *    no hosted call is made. Jev down, unset or answering off-contract counts as "yes": the HR
 *    still gets the fields (degrade, never break).
 * 3. Jev first (rule `jev-first.md`): the bookmarklet's block pick (`jevPickReply`) over the
 *    contact-stripped text, one block per line. A pick with a title and a description answers
 *    without a hosted call; otherwise (Jev unset, failed, or a field left) the hosted extraction
 *    runs and fills only what Jev left.
 * 4. The hosted extraction is the collector's `ModelStructurer` over the worker's `/extract`, with
 *    its own one-call budget per request (never the collector's per-cycle budget) and a 30 s
 *    timeout; the reply passes `guardExtractionResult` inside it. Any outcome but EXTRACTED is
 *    `JOB_QUEUE_PARSE_UNAVAILABLE` (503).
 *
 * `assertModelAllowed` (the robots `ai-input` gate) is a per-SOURCE policy and does not apply: the
 * text comes from the HR, not from a source, so the request states `aiInput: 'yes'`.
 */
@Injectable()
export class ManualParseService {
  private readonly logger = new Logger(ManualParseService.name)

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(JobQueueScopeService) private readonly scopes: JobQueueScopeService,
    @Inject(MANUAL_PARSE_PORTS) private readonly ports: ManualParsePorts,
  ) {}

  async parse(user: SessionUser, text: string): Promise<JobQueueManualParseResponse> {
    const scope = await this.scopes.resolve(user, undefined, this.database.db)
    if (scope.kind === 'NONE') throw new ForbiddenException()
    const done = (outcome: string) =>
      this.logger.log(`manual parse: chars=${text.length} outcome=${outcome}`)

    // Never the text: only that Jev could not answer, so an outage shows in the logs.
    const unavailable = () => this.logger.warn('manual parse: jev unavailable')
    if (!(await isVacancyText(this.ports.decision, text, unavailable))) {
      done('NOT_VACANCY')
      return { isVacancy: false }
    }
    const fromJev = await this.jevPick(text)
    if (fromJev?.title && fromJev.description) {
      done('FILLED_JEV')
      return toParseResponse(fromJev)
    }
    const outcome = await this.extract(text)
    if (outcome.kind !== 'EXTRACTED') {
      this.logger.warn(`manual parse: chars=${text.length} outcome=UNAVAILABLE:${outcome.kind}`)
      throw apiError('JOB_QUEUE_PARSE_UNAVAILABLE', HttpStatus.SERVICE_UNAVAILABLE)
    }
    const [record] = outcome.records
    if (record === undefined) {
      done('NO_RECORD')
      return { isVacancy: false }
    }
    done('FILLED')
    // What Jev picked wins; the hosted reply fills only what Jev left.
    return toParseResponse({
      title: fromJev?.title ?? record.title,
      company: fromJev?.company ?? record.company,
      description: fromJev?.description ?? record.description,
    })
  }

  /**
   * Jev's block pick over the contact-stripped text as one-line blocks (`jevPickReply`, the
   * bookmarklet's chain); null with no Jev, on any Jev failure, or for a text with no block, so the
   * hosted extraction answers instead (interactive: the HR is waiting, so the fallback stays).
   */
  private async jevPick(
    text: string,
  ): Promise<{ title: string | null; company: string | null; description: string | null } | null> {
    const body = jevBlockBody(text)
    if (this.ports.decision === undefined || body === null) return null
    const reply = await jevPickReply(this.ports.decision, body)
    if (reply === null) {
      this.logger.warn('manual parse: jev pick failed, hosted fallback')
      return null
    }
    const pick = (id: number | null) => (id === null ? null : (body.blocks[id]?.t ?? null))
    return {
      title: pick(reply.title),
      company: pick(reply.company),
      description: descriptionOf(body.blocks, reply.description) ?? null,
    }
  }

  private async extract(text: string) {
    const build = this.ports.structurer
    if (build === undefined) return { kind: 'NOT_CONFIGURED' as const }
    return build().structure({
      aiInput: 'yes',
      // Stryker disable next-line ObjectLiteral,StringLiteral: equivalent — with aiInput 'yes' the policy is never read
      policy: { onUnspecified: 'block' },
      // No verified URL: the text is not a fetched page, so the guard proves URLs from the text only.
      // Stryker disable next-line StringLiteral: equivalent — the id and the URL shape only the URL facts and issue ids, which the answer never carries
      records: [{ id: 'manual', url: '', text }],
      extractionVersion: EXTRACTION_VERSION,
    })
  }
}
