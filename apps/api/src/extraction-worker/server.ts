import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, timingSafeEqual } from 'node:crypto'
import {
  MAX_HOSTED_BUDGET_MS,
  routerCallCeilingMs,
  type ExtractionPort,
  type RouteStatePort,
  type RouterEvent,
  type RouterReadiness,
} from '@crm/inference'
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify'
import { stripContacts } from '../job-sourcing/structuring/contact-strip'
import { modelReplySchema } from '../job-sourcing/structuring/extraction-result-guard'
import { EXTRACTION_SYSTEM_PROMPT } from '../job-sourcing/structuring/prompt-envelope'
import { classifyRolesWorkerInput, classifyVacancyRoles } from './classify-roles'
import {
  classifyRolesBodySchema,
  EXTRACTION_TABLE_VERSION,
  pickBlocksBodySchema,
  tailorBodySchema,
} from './link-contract'
import { blockPickWorkerInput, pickBlocks } from './pick-blocks'
import { tailorResume, tailorWorkerInput } from './resume-tailor'
import { resumeWriteInput, writeResume } from './resume-write'
import {
  MAX_WORKER_INPUT_CHARS,
  extractBodySchema,
  healthFlags,
  preflightBodySchema,
  refusalCategory,
  resumeWriteBodySchema,
  VISUAL_CHECK_BODY_LIMIT,
  visualCheckBodySchema,
} from './schema'
import { checkVisual } from './visual-check'

/** A log line carries codes and counts only — never the secret, a key, input or model text (AC9). */
export type WorkerLogLine = { event: string } & Record<string, string | number | boolean | object>

export type WorkerEvent = RouterEvent | { type: 'INPUT_CONTACTS_STRIPPED'; count: number }

export type ExtractionWorkerOptions = {
  secret: string
  /** Defaults to the version of the module this image was built with. */
  tableVersion?: string
  routeState: RouteStatePort
  log: (line: WorkerLogLine) => void
  /**
   * The router adapter, built with the worker's own event sink, and the readiness answer (H.3): a
   * read of the worker's own route state that sends no model request and reserves no own-cap unit.
   */
  buildPorts: (onEvent: (e: RouterEvent) => void) => {
    extract: ExtractionPort
    readiness: () => Promise<RouterReadiness>
  }
}

/** No configured router call outlasts this: the package maximum, as on the collection side. */
const CALL_CEILING_MS = routerCallCeilingMs({ hostedBudgetMs: MAX_HOSTED_BUDGET_MS })
const MARGIN_MS = 10_000
/** How long a client may take to send its whole request. */
export const WORKER_REQUEST_TIMEOUT_MS = CALL_CEILING_MS + MARGIN_MS
/**
 * Socket inactivity. A socket is silent for the whole model call, so this must outlast the slowest
 * client (`WORKER_ADAPTER_TIMEOUT_MS`, the ceiling plus two margins), or it would cut a live answer.
 */
export const WORKER_CONNECTION_TIMEOUT_MS = CALL_CEILING_MS + 3 * MARGIN_MS
/**
 * Requests served at once; one more is refused with 503 before its body is read (backlog 354). Far
 * above what the API and the collection worker send, so only a faulty or compromised peer meets it.
 */
export const MAX_WORKER_REQUESTS_IN_FLIGHT = 32

const digest = (value: string) => createHash('sha256').update(value).digest()

/**
 * The extraction worker (ADR §2.4): the only process that holds provider keys. It answers seven
 * routes and builds every request itself from checked-in prompts and schemas: `/extract` takes the
 * input text and the table version, `/preflight` takes nothing, `/resume-write` takes the task, the
 * caller-redacted facts payload and the gate feedback lines, `/visual-check` takes rendered pages,
 * `/classify-roles` takes a vacancy's public title, description and board categories, `/resume-tailor`
 * takes the caller-redacted facts payload, the posting and the gate feedback lines, `/pick-blocks`
 * takes a page's visible text blocks with the table version.
 */
export function buildExtractionWorker(opts: ExtractionWorkerOptions): FastifyInstance {
  const tableVersion = opts.tableVersion ?? EXTRACTION_TABLE_VERSION
  const expected = digest(`Bearer ${opts.secret}`)
  const callEvents = new AsyncLocalStorage<WorkerEvent[]>()
  const ports = opts.buildPorts((e) => {
    callEvents.getStore()?.push(e)
    opts.log({ event: 'ROUTER', ...e })
  })

  // Fastify's defaults are the policy for the rest: no logger (AC9) and a 1 MiB body limit.
  const app = Fastify({
    requestTimeout: WORKER_REQUEST_TIMEOUT_MS,
    connectionTimeout: WORKER_CONNECTION_TIMEOUT_MS,
  })

  /**
   * `extra` carries closed-set categories only — never a key or a value out of the body: the
   * `resume-write` payload is the caller-redacted facts, and the worker logs no text of it (R16).
   */
  const refuse = (
    reply: FastifyReply,
    status: number,
    error: string,
    extra: Record<string, string> = {},
  ) => {
    opts.log({ event: 'REFUSED', status, ...extra })
    return reply.code(status).send({ error })
  }

  app.removeAllContentTypeParsers()
  // Fastify's own default poisoning policy: a `__proto__` or `constructor.prototype` key is an error.
  // Stryker disable next-line StringLiteral: equivalent — secure-json-parse reads an empty action as its default, 'error'
  const json = app.getDefaultJsonParser('error', 'error')
  // An empty JSON body is "no body": `preflight` takes nothing, `extract` refuses it in its schema.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) =>
    body === '' ? done(null, undefined) : json(req, body.toString(), done),
  )

  let inFlight = 0
  // Before the body is read: an unauthenticated caller costs nothing and reaches nothing.
  app.addHook('onRequest', async (req, reply) => {
    const given = req.headers.authorization
    if (given === undefined || !timingSafeEqual(digest(given), expected)) {
      return refuse(reply, 401, 'UNAUTHORIZED')
    }
    if (inFlight >= MAX_WORKER_REQUESTS_IN_FLIGHT) return refuse(reply, 503, 'BUSY')
    inFlight += 1
    // 'close' follows a sent reply and a lost client alike, once.
    reply.raw.once('close', () => (inFlight -= 1))
  })

  app.setNotFoundHandler((_req, reply) => refuse(reply, 404, 'NOT_FOUND'))
  // Fixed bodies only: a parser or route error message may quote the input.
  app.setErrorHandler((err: { statusCode?: number }, _req, reply) => {
    const status = err.statusCode ?? 500
    if (status === 415) return refuse(reply, 415, 'UNSUPPORTED_MEDIA_TYPE')
    if (status < 500) return refuse(reply, 400, 'BAD_REQUEST')
    return refuse(reply, 500, 'INTERNAL')
  })

  /** Runs one route call with its own event list and a signal tied to the client connection. */
  function call<T>(
    reply: FastifyReply,
    events: WorkerEvent[],
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController()
    // After a sent reply the call is over, so the abort is a no-op there.
    reply.raw.on('close', () => controller.abort())
    // 'close' fires once: a client gone during the body read, check or strip never fires it here.
    if (reply.raw.destroyed) controller.abort()
    return callEvents.run(events, () => run(controller.signal))
  }

  /** The strip count as the reply's first event and a log line, both without text; none for 0. */
  function strippedEvents(count: number): WorkerEvent[] {
    if (count === 0) return []
    opts.log({ event: 'INPUT_CONTACTS_STRIPPED', count })
    return [{ type: 'INPUT_CONTACTS_STRIPPED', count }]
  }

  app.post('/extract', async (req, reply) => {
    const body = extractBodySchema.safeParse(req.body)
    if (!body.success) return refuse(reply, 400, 'BAD_REQUEST')
    if (body.data.tableVersion !== tableVersion) {
      return refuse(reply, 409, 'TABLE_VERSION_MISMATCH')
    }
    // The second strip (§2.4): the worker does not trust the API's strip to have run.
    const stripped = stripContacts(body.data.input)
    const events = strippedEvents(Object.values(stripped.removed).reduce((a, b) => a + b, 0))
    const result = await call(reply, events, (signal) =>
      ports.extract.extract({
        input: stripped.text,
        instruction: EXTRACTION_SYSTEM_PROMPT,
        schema: modelReplySchema,
        signal,
        ...(body.data.priority && { priority: body.data.priority }),
      }),
    )
    return { result, events, health: healthFlags(opts.routeState.snapshot()) }
  })

  // The caller redacts every field before it builds `payload` (R16); the worker logs no text of it.
  app.post('/resume-write', async (req, reply) => {
    const body = resumeWriteBodySchema.safeParse(req.body)
    // A refusal says which category of payload defect it was, and nothing more (item 460).
    if (!body.success) {
      return refuse(reply, 400, 'BAD_REQUEST', { reason: refusalCategory(body.error) })
    }
    // The port cuts a longer input without a word, so an input over the cap is refused, not cut.
    if (resumeWriteInput(body.data.payload, body.data.feedback).length > MAX_WORKER_INPUT_CHARS) {
      return refuse(reply, 400, 'BAD_REQUEST', { reason: 'too long' })
    }
    const { task, payload, feedback } = body.data
    // Stryker disable next-line ArrayDeclaration: equivalent — this reply carries no events, so the list is never read
    const result = await call(reply, [], (signal) => writeResume(ports.extract, body.data, signal))
    opts.log({
      event: 'RESUME_WRITE',
      task,
      payloadChars: payload.length,
      feedbackCount: feedback.length,
      outcome: result.kind === 'ok' ? 'OK' : result.reason,
    })
    return result
  })

  // Tailored resume (plan D2): the `/resume-write` shape plus the posting; no text of either is logged.
  app.post('/resume-tailor', async (req, reply) => {
    const body = tailorBodySchema.safeParse(req.body)
    if (!body.success) {
      return refuse(reply, 400, 'BAD_REQUEST', { reason: refusalCategory(body.error) })
    }
    // The port cuts a longer input without a word, so an input over the cap is refused, not cut.
    if (tailorWorkerInput(body.data).length > MAX_WORKER_INPUT_CHARS) {
      return refuse(reply, 400, 'BAD_REQUEST', { reason: 'too long' })
    }
    const { payload, posting, feedback } = body.data
    // Stryker disable next-line ArrayDeclaration: equivalent — this reply carries no events, so the list is never read
    const result = await call(reply, [], (signal) => tailorResume(ports.extract, body.data, signal))
    opts.log({
      event: 'RESUME_TAILOR',
      payloadChars: payload.length,
      postingChars: posting.text.length,
      feedbackCount: feedback.length,
      outcome: result.kind === 'ok' ? 'OK' : result.reason,
    })
    return result
  })

  // Senior roles PR 3: public vacancy text only, contacts stripped again; the worker logs no text of it.
  app.post('/classify-roles', async (req, reply) => {
    const body = classifyRolesBodySchema.safeParse(req.body)
    if (!body.success) return refuse(reply, 400, 'BAD_REQUEST')
    const input = classifyRolesWorkerInput(body.data)
    // The port cuts a longer input without a word, so an input over the cap is refused, not cut.
    if (input.length > MAX_WORKER_INPUT_CHARS) return refuse(reply, 400, 'BAD_REQUEST')
    // Stryker disable next-line ArrayDeclaration: equivalent — this reply carries no events, so the list is never read
    const result = await call(reply, [], (signal) =>
      classifyVacancyRoles(ports.extract, input, signal),
    )
    opts.log({
      event: 'CLASSIFY_ROLES',
      titleChars: body.data.title.length,
      descriptionChars: body.data.description.length,
      outcome: result.kind === 'ok' ? 'OK' : result.reason,
    })
    return result
  })

  // Bookmarklet block map: the reply holds block ids only; no block text is logged.
  app.post('/pick-blocks', async (req, reply) => {
    const body = pickBlocksBodySchema.safeParse(req.body)
    if (!body.success) return refuse(reply, 400, 'BAD_REQUEST')
    if (body.data.tableVersion !== tableVersion) {
      return refuse(reply, 409, 'TABLE_VERSION_MISMATCH')
    }
    // The second strip (§2.4), on every block, the URL and the title; the input fits the port cap.
    const { input, contactsStripped } = blockPickWorkerInput(body.data)
    const events = strippedEvents(contactsStripped)
    const result = await call(reply, events, (signal) => pickBlocks(ports.extract, input, signal))
    opts.log({
      event: 'PICK_BLOCKS',
      blocks: body.data.blocks.length,
      outcome: result.ok ? 'OK' : result.code,
    })
    return { result, events, health: healthFlags(opts.routeState.snapshot()) }
  })

  // Pages arrive rendered from the placeholder copy (R18); no image byte, prompt or model text is logged.
  app.post('/visual-check', { bodyLimit: VISUAL_CHECK_BODY_LIMIT }, async (req, reply) => {
    const body = visualCheckBodySchema.safeParse(req.body)
    if (!body.success) return refuse(reply, 400, 'BAD_REQUEST')
    const { pages } = body.data
    // Stryker disable next-line ArrayDeclaration: equivalent — this reply carries no events, so the list is never read
    const result = await call(reply, [], (signal) => checkVisual(ports.extract, pages, signal))
    opts.log({
      event: 'VISUAL_CHECK',
      pages: pages.length,
      findings: result.kind === 'ok' ? result.findings.length : 0,
      outcome: result.kind === 'ok' ? 'OK' : result.reason,
    })
    return result
  })

  app.post('/preflight', async (req, reply) => {
    if (!preflightBodySchema.safeParse(req.body).success) {
      return refuse(reply, 400, 'BAD_REQUEST')
    }
    // No model request, so no router event: the reply's list is always empty.
    const readiness = await ports.readiness()
    opts.log({ event: 'PREFLIGHT', readiness })
    return { readiness, events: [], health: healthFlags(opts.routeState.snapshot()) }
  })

  return app
}
