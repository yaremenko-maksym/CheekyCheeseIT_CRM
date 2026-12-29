import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
  forwardRef,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { JwtService } from '@nestjs/jwt'
import type { FastifyRequest } from 'fastify'
import { DEFAULT_LOCALE, jwtPayloadSchema, type JwtPayload, type Locale } from '@crm/shared'
import { UsersService } from '../users/users.service'
import { IS_PUBLIC_KEY } from './public.decorator'
import { JWT_COOKIE_HARDENED, JWT_COOKIE_LEGACY } from './cookie-names'

/**
 * Globally registered (APP_GUARD in AppModule) — runs FIRST so it populates
 * `req.user` before OnboardingGuard reads it. See
 * `onboarding.guard.integration.spec.ts` for the lifecycle pin.
 *
 * Handlers / controllers tagged with `@Public()` bypass JWT verification via
 * the `Reflector` lookup of `IS_PUBLIC_KEY` (handler-level first, then
 * controller-level). Use sparingly — only for endpoints that genuinely have
 * no JWT cookie at call time (OAuth begin/callback, health probe).
 *
 * ── Security hardening (fix/auth-hardening) ─────────────────────────────────
 *
 * AC3 (SEC-17) — algorithm allowlist + payload schema validation:
 *   • `jwt.verify()` is called with `{ algorithms: ['HS256'] }` to prevent
 *     alg-confusion attacks (e.g. alg=none or RS256 → symmetric bypass).
 *   • After verify, the raw payload is re-validated through `jwtPayloadSchema`
 *     (Zod) to reject structurally invalid tokens (missing role, bad UUID, etc.).
 *
 * AC2 (SEC-06) — role revocation via DB re-hydration + in-memory cache:
 *   • After a valid + schema-conformant JWT, the guard queries UsersService to
 *     fetch the CURRENT role and archived status from the database. This makes
 *     role changes effective within the cache TTL (≤ 60 s) rather than at
 *     token expiry (7 days).
 *   • Archived users are rejected with 401 even if their JWT is still valid.
 *     The `archivedAt` flag is stored in the cache entry so that archived
 *     users are rejected on cache-HIT as well as cache-MISS, bounding the
 *     archive-revocation lag to CACHE_TTL_MS rather than infinity.
 *   • An in-memory Map<userId, {role, archivedAt, expiresAt}> cache (TTL:
 *     CACHE_TTL_MS) prevents a DB hit on every request. The cache is per-
 *     guard-instance (singleton in NestJS DI), so it is shared across all
 *     requests in the same process.
 *
 * SR-H-6 (security-review PR #623 round 5) — per-row revocation via
 * `JwtPayload.userEmailId`:
 *   • AC2 above re-hydrates the USER's role/archived status, but never
 *     re-checked the specific `user_emails` row (WORK or PERSONAL) that
 *     unlocked the login — an already-open session survived a
 *     `changePersonalEmail` revocation of that exact row untouched, for
 *     the rest of its 7-day cookie.
 *   • `resolveCurrentUser` now also re-checks that row (when the token
 *     carries one — see `JwtPayload.userEmailId`'s own doc) in a SEPARATE
 *     `userEmailCache`, same `CACHE_TTL_MS` bound as AC2's role/archived
 *     cache.
 *
 * Trade-offs (AC2):
 *   • Revocation lag = CACHE_TTL_MS (60 s). An admin who demotes or archives
 *     a user will see the enforcement kick in within 60 s — intentional design
 *     choice that avoids per-request DB overhead.
 *   • Cache is in-process only. Horizontal scaling means each pod has its own
 *     cache; worst case: revocation takes up to TTL per pod. Accepted for the
 *     current single-process deployment (Hetzner VPS, single api container).
 *   • External cache eviction (instant role propagation without TTL wait) is
 *     not implemented. For a single-container deployment TTL ≤ 60 s is
 *     acceptable; add Redis-backed eviction if horizontal scaling is required.
 *
 * ── How UsersService is injected (do NOT "simplify" this) ───────────────────
 *
 * The `usersService` parameter carries an EXPLICIT DI token
 * (`@Inject(forwardRef(() => UsersService))`) instead of relying on the token
 * TypeScript emits into `design:paramtypes`. That is deliberate: this guard
 * previously declared the dependency in a shape whose emitted token was a bare
 * `Object`, so the container could not resolve it and every DI-built instance
 * silently received `undefined` — i.e. the DB re-hydration below (AC2) never
 * ran in the compiled application, and roles came straight from the token.
 *
 * Two independent declaration details break that emission, and BOTH were
 * present here:
 *   1. `import type { UsersService }` — a type-only import erases the runtime
 *      class, so the emitted token degrades (to `Function`/`Object`).
 *   2. `usersService: UsersService | undefined` — an explicit union with
 *      `undefined` emits `Object`, even with a value import. The optional-
 *      parameter form (`usersService?: UsersService`) does NOT have this
 *      problem, which is why it is used below.
 * The value import + optional-parameter form + explicit `@Inject` token are
 * three overlapping defences; keep all three.
 *
 * `forwardRef` keeps the token lazy: the arrow is evaluated at resolution time,
 * not at decoration time, so a file-level import cycle cannot turn it into
 * `undefined`. The MODULE graph has no cycle here (auth.module.spec.ts pins
 * that). Same pattern as `OnboardingGuard` (see onboarding.guard.ts).
 *
 * `@Optional()` only keeps DIRECT construction (`new JwtAuthGuard(jwt, refl)`)
 * working for unit tests. It is NOT a licence for the application to run
 * without the service: `assertJwtAuthGuardsWired()` (jwt-guard-wiring.ts) is
 * called during bootstrap and refuses to start the process if any DI-built
 * instance lacks it — see that file for why a test cannot cover this.
 */

/** Cache TTL for DB-hydrated user records. 60 s balances freshness vs DB load. */
const CACHE_TTL_MS = 60_000

interface CachedUser {
  role: JwtPayload['role']
  /** Snapshot of archivedAt at last DB query — non-null means the user is archived. */
  archivedAt: Date | null
  /**
   * SR-M-1 (security-review PR #693 round 1): cached alongside `role` so the
   * cache-HIT branch of `resolveCurrentUser` can populate `request.user.locale`
   * without a second DB round-trip. See that method's return type doc for why
   * this field exists at all.
   */
  locale: Locale
  expiresAt: number
}

/**
 * SR-H-6 (security-review PR #623 round 5): cached verdict for a SPECIFIC
 * `user_emails` row (`JwtPayload.userEmailId` — see that field's own doc
 * for the full rationale). Kept in its OWN map, keyed by `userEmailId`
 * (globally unique) rather than folded into `CachedUser` above (keyed by
 * `userId`) — one user can hold concurrent sessions opened through
 * DIFFERENT rows (WORK on one device, a just-accepted PERSONAL on
 * another), and a `userId`-keyed cache would let one session's
 * freshly-fetched verdict silently answer for the other's.
 */
interface CachedUserEmail {
  canLogin: boolean
  expiresAt: number
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  /** Short-lived in-memory cache: userId → { role, archivedAt, expiresAt } */
  private readonly userCache = new Map<string, CachedUser>()
  /** SR-H-6: short-lived in-memory cache: userEmailId → { canLogin, expiresAt } */
  private readonly userEmailCache = new Map<string, CachedUserEmail>()

  constructor(
    private jwt: JwtService,
    private reflector: Reflector,
    // Explicit token — never rely on `design:paramtypes` here. See the class
    // doc block ("How UsersService is injected") before changing this line.
    @Optional()
    @Inject(forwardRef(() => UsersService))
    private usersService?: UsersService,
  ) {}

  /**
   * Bootstrap-time wiring probe used by `assertJwtAuthGuardsWired()`.
   *
   * Exposed as a method (rather than making `usersService` public) so the
   * assertion can inspect a DI-built instance without widening the guard's
   * public surface. Checks for the actual method the request path calls, not
   * merely truthiness, so a mis-wired token that resolves to some unrelated
   * provider is caught too.
   */
  isRoleRevocationWired(): boolean {
    return typeof this.usersService?.findById === 'function'
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ])
    if (isPublic) return true

    const request = ctx.switchToHttp().getRequest<FastifyRequest>()
    // Cookie hardening (security-audit authz-hardening): production issues
    // and accepts ONLY `__Host-jwt` (browser-enforced Secure + Path=/ + no
    // Domain — closes the landing/CRM sibling-subdomain cookie-sharing
    // surface). A plain `jwt` cookie in production is never honored: it can be
    // planted from any sibling subdomain (login-CSRF / session fixation).
    // Every other environment issues only the plain `jwt` name (see
    // auth.controller.ts for why `__Host-` cannot work over plain
    // http://localhost). The bounded production fallback to `jwt` ended
    // 2026-08-07 and was removed (#458). `process.env.NODE_ENV` is read
    // directly (same pattern as throttle-decorators.ts) rather than via
    // injected ConfigService, to avoid widening this guard's constructor
    // signature — it is constructed directly (no DI) across ~20 test files.
    const isProduction = process.env.NODE_ENV === 'production'
    const hostToken = request.cookies?.[JWT_COOKIE_HARDENED]
    const token = hostToken ?? (isProduction ? undefined : request.cookies?.[JWT_COOKIE_LEGACY])
    if (!token) throw new UnauthorizedException()

    // ── AC3: verify with explicit algorithm allowlist ────────────────────
    let rawPayload: unknown
    try {
      rawPayload = this.jwt.verify(token, { algorithms: ['HS256'] })
    } catch {
      throw new UnauthorizedException()
    }

    // ── AC3: re-validate payload shape through Zod schema ───────────────
    const parsed = jwtPayloadSchema.safeParse(rawPayload)
    if (!parsed.success) throw new UnauthorizedException()
    const jwtUser = parsed.data

    // ── AC2: re-hydrate role + active status from DB (with cache) ───────
    const resolvedUser = await this.resolveCurrentUser(jwtUser)

    ;(request as FastifyRequest & { user: JwtPayload & { locale: Locale } }).user = resolvedUser
    return true
  }

  /**
   * Returns a JwtPayload with the CURRENT role AND the user's current
   * `locale` from DB — both hydrated the same way (fresh row on cache miss,
   * cached value on cache hit) since neither is carried on the JWT itself
   * (see `jwtPayloadSchema`'s doc: the payload stays a minimal identity+role
   * claim by design, MED #2 security review #114).
   *
   * SR-M-1 (security-review PR #693 round 1): before `locale` was hydrated
   * here, `resolveRequestLocale`'s documented first-priority source
   * (`req.user?.locale`) was unreachable in production — `request.user` was
   * built from the JWT claim alone, which never carried `locale`, so the
   * function's real top priority was always `undefined` and the actual
   * winning source was the unsigned `pref_locale` cookie. This method is the
   * ONE place `request.user` is assembled (see `canActivate` above), so
   * hydrating `locale` here — from the same DB row `role`/`archivedAt`
   * already come from — is what makes the documented priority true.
   *
   * Caches the result (including archivedAt) for CACHE_TTL_MS to avoid
   * per-request DB queries. Archived users are rejected on both cache-HIT
   * and cache-MISS — the archivedAt flag is stored in the cache entry so
   * revocation-by-archive takes effect within TTL, not only on cache expiry.
   *
   * An impersonated session also depends on the ADMIN behind it: `impersonatorId` must still be an
   * active ADMIN and the `impersonatorUserEmailId` row, if the token names one, must still allow a
   * login. Both lookups use the same caches.
   *
   * The `!this.usersService` branch below is reachable ONLY from direct
   * construction (`new JwtAuthGuard(jwt, reflector)` in unit/integration
   * specs). In the running application it is unreachable by construction:
   * `assertJwtAuthGuardsWired()` runs during bootstrap and aborts the process
   * if any DI-built guard lacks the service, so the app cannot serve a single
   * request while that branch is live. It falls back to `DEFAULT_LOCALE`
   * purely to keep the return type honest for that non-production path —
   * no real request ever observes this value.
   */
  private async resolveCurrentUser(jwtUser: JwtPayload): Promise<JwtPayload & { locale: Locale }> {
    if (!this.usersService) {
      // Direct-construction path only — see the doc block above. Not a
      // production code path; the bootstrap assertion guarantees that.
      return { ...jwtUser, locale: DEFAULT_LOCALE }
    }

    // SR-H-6 (security-review PR #623 round 5): re-check the SPECIFIC
    // `user_emails` row this session was opened through — see
    // `JwtPayload.userEmailId`'s own doc (`@crm/shared`) for the full
    // rationale and `CachedUserEmail`'s doc above for why this is a
    // SEPARATE cache from `userCache` below. An undefined `userEmailId`
    // skips its check entirely (governed by the archived-check below alone,
    // unchanged) — see that same doc for the exact, EXHAUSTIVE enumeration
    // of the three cases this covers (SR-M-15, round 6: an earlier version
    // of this comment named only "admin-minted (impersonate /
    // stop-impersonating)", which undercounted — a pre-deployment token
    // also lands here, and is closed by its OWN `exp` claim, not by this
    // guard). Do not re-add a two-case summary here; it drifts from the
    // schema doc exactly the way this one did.
    // `impersonatorUserEmailId` is checked the same way: see the doc block above.
    for (const emailId of [jwtUser.userEmailId, jwtUser.impersonatorUserEmailId]) {
      if (emailId && !(await this.emailCanLogin(this.usersService, emailId))) {
        throw new UnauthorizedException()
      }
    }

    const user = await this.currentState(this.usersService, jwtUser.id)
    if (!user || user.archivedAt) throw new UnauthorizedException()

    // The same condition as `AuthController.stopImpersonating`.
    if (jwtUser.impersonatorId) {
      const admin = await this.currentState(this.usersService, jwtUser.impersonatorId)
      if (admin?.role !== 'ADMIN' || admin.archivedAt) throw new UnauthorizedException()
    }

    return { ...jwtUser, role: user.role, locale: user.locale }
  }

  /** Whether the `user_emails` row still allows a login, at most CACHE_TTL_MS old. */
  private async emailCanLogin(usersService: UsersService, emailId: string): Promise<boolean> {
    const cached = this.userEmailCache.get(emailId)
    if (cached && cached.expiresAt > Date.now()) return cached.canLogin

    const emailRow = await usersService.findUserEmailById(emailId)
    const canLogin = emailRow?.canLogin === true
    this.userEmailCache.set(emailId, { canLogin, expiresAt: Date.now() + CACHE_TTL_MS })
    return canLogin
  }

  /** The user's role, archive state and locale, at most CACHE_TTL_MS old; null for a deleted user. */
  private async currentState(usersService: UsersService, id: string): Promise<CachedUser | null> {
    const cached = this.userCache.get(id)
    if (cached && cached.expiresAt > Date.now()) return cached

    const dbUser = await usersService.findById(id)
    if (!dbUser) return null

    const state: CachedUser = {
      role: dbUser.role as JwtPayload['role'],
      archivedAt: dbUser.archivedAt ?? null,
      locale: dbUser.locale,
      expiresAt: Date.now() + CACHE_TTL_MS,
    }
    this.userCache.set(id, state)
    return state
  }
}
