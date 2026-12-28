import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common'
import { BaseExceptionFilter } from '@nestjs/core'
import type { FastifyRequest } from 'fastify'
import type { SessionUser } from '@crm/shared'
import { dbErrorLogSuffix, safeErrorStack } from '../database/pg-errors'
import { toPathname } from './route'
import { TelemetryErrorsService } from './telemetry-errors.service'

/**
 * TelemetryExceptionFilter — task-telemetry-api contract: "Global
 * exception catcher for API errors: a Nest filter/interceptor on 5xx and unhandled
 * → a direct upsert (source=API, endpoint as route, userId from the request if
 * present). HARD recursion guard: errors inside the telemetry module are NOT
 * tracked (a flag/path marker); a failed write never affects the response to the
 * client."
 *
 * Extends `BaseExceptionFilter` (Nest's own default filter) instead of
 * building a custom response shape — `super.catch()` reproduces the EXACT
 * SAME response body every OTHER exception in the app already gets
 * (HttpException status/message, or 500 for unknown errors). Only the SIDE
 * EFFECT (recording to `telemetry_errors`) is new; the HTTP contract for
 * every existing endpoint is untouched (AC4: "does not break the response").
 *
 * Registration order matters (NestJS docs, "Catch everything": a catch-all
 * filter combined with a type-specific one must be registered FIRST so the
 * specific one still wins for its type) — see `main.ts`, registered BEFORE
 * `ZodExceptionFilter`.
 *
 * Recursion guard (AC4): requests to `/api/telemetry/*` are NEVER recorded
 * here, by URL prefix — this is the ONE thing that would otherwise create a
 * feedback loop (a bug in the ingest/digest endpoints themselves generating
 * telemetry_errors rows about telemetry itself).
 *
 * `super()` is called with NO arguments (no eagerly-captured `httpAdapter`)
 * deliberately — `BaseExceptionFilter` itself declares an `@Optional()
 * @Inject() httpAdapterHost: HttpAdapterHost` PROPERTY and, inside its own
 * `catch()`, resolves the adapter LAZILY (`this.applicationRef ||
 * this.httpAdapterHost.httpAdapter`) at CALL time, not construction time.
 * `HttpAdapterHost.httpAdapter` is only populated once `createNestApplication()`
 * runs — which can happen AFTER this filter is instantiated (Nest eagerly
 * constructs providers during module bootstrap, in both `NestFactory.create()`
 * and, more visibly, `@nestjs/testing`'s two-phase `.compile()` →
 * `createNestApplication()` flow). Capturing `httpAdapterHost.httpAdapter`
 * in the constructor (an earlier version of this file did) freezes that
 * still-`undefined` value forever and crashes every response with "Cannot
 * read properties of undefined (reading 'isHeadersSent')" — reproduced by
 * `telemetry.integration.spec.ts`'s real Nest DI lifecycle (a plain
 * hand-rolled unit-test mock of `ArgumentsHost`/`HttpAdapterHost` can't catch
 * this class of bug, which is exactly why that integration spec exists).
 */
@Injectable()
@Catch()
export class TelemetryExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(TelemetryExceptionFilter.name)

  constructor(
    @Inject(TelemetryErrorsService) private readonly telemetryErrors: TelemetryErrorsService,
  ) {
    super()
  }

  catch(rawException: unknown, host: ArgumentsHost): void {
    const exception = withoutDatabaseParameters(rawException)
    // Fire-and-forget — recording must NEVER delay or break the real
    // response, which `super.catch()` below produces exactly as before.
    this.recordIfEligible(exception, host).catch((err: unknown) => {
      this.logger.error(
        `telemetry error recording failed (swallowed, does not affect the response): ${
          err instanceof Error ? err.message : String(err)
        }`,
      )
    })
    super.catch(exception, host)
  }

  private async recordIfEligible(exception: unknown, host: ArgumentsHost): Promise<void> {
    const ctx = host.switchToHttp()
    const request = ctx.getRequest<FastifyRequest & { user?: SessionUser }>()
    const url = request.url ?? ''

    if (isTelemetryInternalRoute(url)) return

    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR
    if (status < 500) return

    const message = exception instanceof Error ? exception.message : String(exception)
    const stack = exception instanceof Error ? exception.stack : undefined

    await this.telemetryErrors.recordError({
      source: 'API',
      message,
      stack,
      // sec HIGH (review round 1): `request.url` on Fastify carries the FULL
      // query string (e.g. `/api/auth/google/callback?code=...&state=...`).
      // Stored verbatim this would leak an OAuth code/state — or any future
      // token-in-URL — into the digest, which files issues in a PRIVATE repository
      // (telemetry-digest.yml, PRIVATE_REPO): still no place for a secret.
      // `toPathname` is the single shared strip helper (see `route.ts`),
      // reused at every telemetry route-write site.
      route: toPathname(url),
      userId: request.user?.id,
      userRole: request.user?.role,
    })
  }
}

/**
 * SR-865-M-1: a drizzle query failure carries the bound parameter values in its
 * `message` and `stack` (`Failed query: … params: …`), and those values can be a
 * candidate's transcript, an email, an amount. Both the telemetry row and Nest's own
 * `BaseExceptionFilter` log line are written from `message`/`stack`, so a database
 * error is replaced — before either sees it — by an error that carries only the
 * `pg-errors` diagnostic fragment (SQLSTATE, identifiers, statement shape) and the
 * frames. The HTTP response is unchanged: a non-HttpException is a generic 500 either way.
 * An HttpException is left alone — its message is the one the application chose.
 */
function withoutDatabaseParameters(exception: unknown): unknown {
  if (exception instanceof HttpException || !(exception instanceof Error)) return exception
  const suffix = dbErrorLogSuffix(exception)
  if (suffix === '') return exception
  const redacted = new Error(suffix.trimStart())
  redacted.name = exception.name
  // Keep ONLY lines shaped like a stack frame, and rebuild the header from the redacted
  // message so a log line or telemetry row still says what failed. SR-M-1 (fix round 1):
  // dropping just the FIRST line is not enough — when the top-level error is not itself a
  // pg/drizzle error but wraps one as `cause`, `safeErrorStack` returns its stack verbatim,
  // and a multi-line wrapper message would survive into the stack we store.
  // An explicit absence check rather than `?? ''`: a defaulted empty string is indistinguishable
  // from any other non-frame text once the filter below runs, so the fallback was unkillable
  // dead weight (mutation gate: `?? "Stryker was here!"` produced identical output).
  const stack = safeErrorStack(exception)
  const frames = stack === undefined ? [] : stack.split('\n').filter((line) => /^\s+at /.test(line))
  redacted.stack = [`${redacted.name}: ${redacted.message}`, ...frames].join('\n')
  return redacted
}

/** Recursion guard (AC4) — exported for direct unit testing. */
export function isTelemetryInternalRoute(url: string): boolean {
  return toPathname(url).startsWith('/api/telemetry')
}
