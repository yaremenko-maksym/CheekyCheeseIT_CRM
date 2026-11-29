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
import { assembleFull, jevBlockBody, pickComplete } from '../structuring/jev-structuring'
import { buildManualStructurer } from '../structuring/model-extraction-wiring'
import { field } from './block-assembly'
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
 *    contact-stripped text, one block per line. A complete pick (`pickComplete`: a title and a
 *    description, neither a fragment nor cut short) answers without a hosted call; otherwise (Jev
 *    unset, failed, or the pick incomplete) the hosted extraction runs, its fields win, and Jev
 *    fills only the fields hosted left empty.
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
    let jevDown = false
    const unavailable = () => {
      jevDown = true
      this.logger.warn('manual parse: jev unavailable')
    }
    if (!(await isVacancyText(this.ports.decision, text, unavailable))) {
      done('NOT_VACANCY')
      return { isVacancy: false }
    }
    // Jev already failed in this request: do not wait on it a second time.
    const fromJev = jevDown ? null : await this.jevPick(text)
    if (fromJev?.complete) {
      done('FILLED_JEV')
      return toParseResponse(fromJev.fields)
    }
    const outcome = await this.extract(text)
    if (outcome.kind !== 'EXTRACTED') {
      this.logger.warn(`manual parse: chars=${text.length} outcome=UNAVAILABLE:${outcome.kind}`)
      // Degrade, never break: Jev's partial pick still reaches the HR; 503 only when both gave nothing.
      const partial = fromJev && toParseResponse(fromJev.fields)
      if (partial && Object.keys(partial).length > 1) {
        done('FILLED_JEV_PARTIAL')
        return partial
      }
      throw apiError('JOB_QUEUE_PARSE_UNAVAILABLE', HttpStatus.SERVICE_UNAVAILABLE)
    }
    const [record] = outcome.records
    if (record === undefined) {
      done('NO_RECORD')
      return { isVacancy: false }
    }
    done('FILLED')
    // Hosted ran because Jev's pick was missing or incomplete: hosted wins, Jev fills only its gaps.
    // Trimmed first, so an empty or whitespace hosted value does not beat Jev's.
    const jevFields = fromJev?.fields
    return toParseResponse({
      title: field(record.title, MANUAL_TITLE_MAX) ?? jevFields?.title ?? null,
      company: field(record.company, MANUAL_COMPANY_MAX) ?? jevFields?.company ?? null,
      description: field(record.description, DESCRIPTION_MD_MAX) ?? jevFields?.description ?? null,
    })
  }

  /**
   * Jev's block pick over the contact-stripped text as one-line blocks (`jevPickReply`, the
   * bookmarklet's chain), with whether it answers alone (`pickComplete`); null with no Jev, on any
   * Jev failure, or for a text with no block, so the hosted extraction answers instead
   * (interactive: the HR is waiting, so the fallback stays).
   */
  private async jevPick(text: string): Promise<{
    fields: { title: string | null; company: string | null; description: string | null }
    complete: boolean
  } | null> {
    const page = jevBlockBody(text)
    if (this.ports.decision === undefined || page === null) return null
    const reply = await jevPickReply(this.ports.decision, page.body)
    if (reply === null) {
      this.logger.warn('manual parse: jev pick failed, hosted fallback')
      return null
    }
    // From the full lines: Jev reads cut blocks, the HR gets the text whole.
    const { title, company, description } = assembleFull(page, reply)
    return {
      fields: { title: title ?? null, company: company ?? null, description: description ?? null },
      complete: pickComplete(page, reply, { title, description }),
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
