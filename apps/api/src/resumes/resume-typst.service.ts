/**
 * ResumeTypstService — joins a Typst TEMPLATE with resume DATA and returns a PDF
 * (task-resume-template §2).
 *
 * ==========================================================================
 * TYPST RUNS IN A CHILD PROCESS. NEVER IN THIS ONE.
 * ==========================================================================
 * Not a preference — the task states it as a prohibition, and the prohibition
 * was bought with a real incident: the previous attempt (#497) typeset inside
 * the Node process and stalled the whole API for 30 seconds on one document,
 * which cost four review rounds. Typesetting is unbounded CPU driven by
 * untrusted content; a single-threaded event loop cannot host it under any
 * amount of care. So: no WebAssembly build, no native binding, no worker
 * thread pretending to be isolation — a separate OS process that the kernel
 * can schedule down and kill.
 *
 * What actually holds that line, in the order the guarantees matter:
 *
 *   1. `spawn` (async) — the event loop is never blocked, only the promise
 *      waits. `execFileSync` would run the identical binary and destroy the
 *      property; that is precisely the mutation the AC3 spec applies to prove
 *      its measurement has teeth.
 *   2. Niceness 19 via `os.setPriority` — when cores are scarce the API wins.
 *      Applied to the spawned pid, and niceness survives `exec`, so the
 *      wrapper shell hands it to Typst.
 *   3. Wall-clock deadline with SIGKILL (`RENDER_TIMEOUT_MS`) — not SIGTERM: a
 *      runaway typesetter has no obligation to handle a polite signal.
 *   4. `ulimit -t` (CPU seconds) — a KERNEL-side backstop for (3). If the
 *      timer is starved, missed or the process ignores everything, the kernel
 *      still ends it. Belt and braces because (3) lives in the very event loop
 *      whose responsiveness is the thing at risk.
 *   5. `ulimit -v` (address space) — memory ceiling per render.
 *   6. `ResumeSemaphore(MAX_CONCURRENT_RENDERS)` — at most two of the above at
 *      a time, so the bound is on the machine, not merely on one request.
 *   7. `--root <tmpdir>` — Typst may not read a byte outside the directory we
 *      built for it. Templates are code; this is the blast wall.
 *
 * The render is ALSO out of the request path entirely: callers enqueue it as a
 * detached job (see SeniorResumesService) and the HTTP handler serves a stored
 * artefact. Nothing here is awaited by a controller.
 *
 * DETERMINISM (AC1). Same input, byte-identical PDF:
 *   - `--creation-timestamp 0` plus `SOURCE_DATE_EPOCH=0`, or the PDF carries
 *     the wall clock;
 *   - `#set document(date: none)` in the template, same reason;
 *   - `--ignore-system-fonts --ignore-embedded-fonts` with an explicit
 *     `--font-path`, so the machine's installed fonts cannot change the
 *     output — and so glyph coverage is a fact we can compute (resume-glyphs);
 *   - a fixed `--jobs 1`: parallel typesetting is not required to be
 *     order-stable, and one job is also the friendlier CPU citizen.
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { setPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  normalizeResumeLayout,
  resumeTemplateNameSchema,
  type ResumeContent,
  type ResumeLayoutOptions,
  type ResumeTemplateName,
  encodeResumeMessage,
} from '@crm/shared'
import { resolveAssetPath } from '../common/assets.util'
import { safeErrorReason } from '../database/pg-errors'
import {
  findUnrenderable,
  logDroppedGlyphs,
  toRenderableDeep,
  type GlyphFontSet,
} from './resume-glyphs'
import {
  MAX_PDF_CONTENT_BYTES,
  MAX_PDF_TEXT_OPERATORS,
  inspectPdfContent,
} from './resume-source.util'
import { ResumeSemaphore } from './resume-semaphore'

/** Hard wall-clock deadline for one render, enforced with SIGKILL. */
export const RENDER_TIMEOUT_MS = 20_000

/**
 * Kernel-side CPU ceiling (`ulimit -t`, seconds).
 *
 * Comfortably above the wall-clock deadline: it is a BACKSTOP for a starved
 * timer, not a second, tighter limit. Setting it below `RENDER_TIMEOUT_MS`
 * would make the kernel the usual killer and the readable timeout path dead
 * code.
 */
export const RENDER_CPU_SECONDS = 30

/** Address-space ceiling per render (`ulimit -v`, KiB) — 1.5 GiB. */
export const RENDER_ADDRESS_SPACE_KB = 1_536_000

/** Renders allowed to run at once, process-wide (task §2: "no more than one or two"). */
export const MAX_CONCURRENT_RENDERS = 2

/** Lowest scheduling priority — the API always outranks a render. */
export const RENDER_NICENESS = 19

/** Truncate captured stderr: a compiler error must not become a log bomb. */
const MAX_STDERR_BYTES = 8 * 1024

/**
 * `sh` wrapper that applies the two rlimits and then BECOMES the renderer.
 *
 * Arguments arrive as positional parameters and are never interpolated into
 * this string, so nothing in a path or a filename can be read as shell syntax.
 * `exec` replaces the shell, so the pid we hold is Typst's own — which is what
 * makes both `setPriority` and the SIGKILL land on the right process.
 *
 * `ulimit` failures are swallowed: macOS honours neither reliably, and a dev
 * machine refusing to set a limit must not fail the render. The limits that
 * matter in production (Linux container) do apply there; a spec that wants to
 * assert on the requested rlimits without a platform check can do so directly
 * against `RENDER_ADDRESS_SPACE_KB` / `RENDER_CPU_SECONDS` above — both are
 * already exported for that (backlog #47: no separate accessor exists to keep
 * in sync with them).
 */
const RLIMIT_WRAPPER = 'ulimit -v "$1" 2>/dev/null; ulimit -t "$2" 2>/dev/null; shift 2; exec "$@"'

export class ResumeRenderError extends Error {
  constructor(
    message: string,
    /** Compiler output, for the log only — never shown to a user. */
    readonly detail: string = '',
  ) {
    super(message)
    this.name = 'ResumeRenderError'
  }
}

export interface ResumeRenderInput {
  displayName: string
  /** Printed as body text under the name. */
  email: string
  /** Printed on the email line; `''` when the profile has none (`headerContacts`). */
  phone: string
  /** `@handle`, printed on the email line; `''` when the profile has none (`headerContacts`). */
  telegram: string
  content: ResumeContent
  layout: ResumeLayoutOptions
  /** Catalog template; also picks the font whose glyph coverage applies. */
  templateName: ResumeTemplateName
  /** Typst source for this senior. `null` → the catalog template `templateName`. */
  templateSource: string | null
}

/**
 * The profile phone and Telegram in the form the header prints them. EVERY render-input builder goes
 * through this, so the live, staged and confirmed fingerprints agree (P11).
 */
export function headerContacts(owner: { phone: string | null; telegram: string | null }): {
  phone: string
  telegram: string
} {
  const handle = (owner.telegram ?? '').replace(/[^A-Za-z0-9_]/g, '')
  // The phone is free text: anything beyond digits and phone punctuation (an emoji, a "☎") could
  // be a glyph the font lacks, and a dropped glyph fails the whole verification run.
  // Stryker disable next-line StringLiteral: equivalent, any fallback text cleans to '' below.
  const phone = (owner.phone ?? '')
    .replace(/[^0-9+()./ -]/g, '')
    .replace(/^[^0-9+(]+|[^0-9)]+$/g, '')
    .replace(/ +/g, ' ')
  return { phone: /[0-9]/.test(phone) ? phone : '', telegram: handle === '' ? '' : `@${handle}` }
}

/**
 * Swappable process runner.
 *
 * Exists for ONE reason: the AC3 spec has to be able to prove that its
 * measurement would notice the forbidden implementation. It substitutes a
 * runner that executes the very same binary synchronously and asserts the
 * responsiveness test goes red. Production never passes a runner.
 */
export interface TypstRunner {
  (
    bin: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv },
  ): Promise<{
    code: number | null
    stderr: string
    timedOut: boolean
  }>
}

/**
 * Injection token for the runner.
 *
 * ==========================================================================
 * WHY A TOKEN AND NOT JUST THE TYPE
 * ==========================================================================
 * `TypstRunner` is an interface, and an interface does not survive to runtime.
 * With `emitDecoratorMetadata`, `tsc` writes what is left of it —
 * `design:paramtypes = [Function]` — and Nest dutifully goes looking for a
 * provider registered under the token `Function`, finds none, and throws
 * `UnknownDependenciesException` while BUILDING THE MODULE GRAPH. That takes
 * the whole API down at startup: every endpoint, before the first request,
 * before the database is even contacted.
 *
 * A parameter default does not rescue it. Defaults fill in `undefined`
 * ARGUMENTS; the injector never gets far enough to pass one.
 *
 * AND THE TEST SUITE CANNOT SEE ANY OF THIS. Vitest transforms TypeScript with
 * esbuild, which does not implement `emitDecoratorMetadata`, so under test Nest
 * finds no `design:paramtypes`, constructs the class with no arguments, and the
 * default quietly applies. The identical code passes every spec and fails every
 * boot. That asymmetry is why the guard lives in
 * `scripts/check-di-metadata.cjs`, which reads the COMPILED output, rather than
 * in a spec that would be structurally blind to it.
 *
 * `@Optional()` + `@Inject(TYPST_RUNNER)` fixes both halves: the token is a
 * symbol instead of an erased type, and nothing needs to register it — with no
 * provider bound, the injector passes `undefined` and the constructor falls
 * back to the real `spawnTypst`.
 */
export const TYPST_RUNNER = Symbol('TYPST_RUNNER')

/**
 * Injection token for the scratch-directory root — where `mkdtemp` makes the
 * per-render sandbox (`renderOnce`). Production never provides one, so the
 * constructor falls back to the real `os.tmpdir()`, exactly as with
 * `TYPST_RUNNER` above.
 *
 * The one caller that DOES pass a value is the leak-detection spec
 * (`resume-typst.service.spec.ts`, "leaves no scratch directory behind"): it
 * counts entries under this root before and after a render, and the machine
 * -wide `tmpdir()` is shared with every other spec that renders for real —
 * `resume-render-responsiveness.spec.ts` included, which drives a real ~4s
 * render concurrently. Counting there made the assertion race against OTHER
 * tests' scratch dirs, not against a leak in this service. A private root
 * removes the shared namespace instead of trying to filter it.
 *
 * A plain `string` parameter would not hit the `Function`-token boot failure
 * `TYPST_RUNNER` documents above (a non-callable type reflects to `String`,
 * not `Function`) — but a dedicated token keeps both optional constructor
 * arguments symmetric and explicit rather than relying on Nest's implicit
 * primitive-type token.
 */
export const RESUME_SCRATCH_ROOT = Symbol('RESUME_SCRATCH_ROOT')

@Injectable()
export class ResumeTypstService {
  private readonly logger = new Logger(ResumeTypstService.name)
  private readonly gate = new ResumeSemaphore(MAX_CONCURRENT_RENDERS)

  private readonly runner: TypstRunner
  private readonly scratchRoot: string

  constructor(
    @Optional() @Inject(TYPST_RUNNER) runner?: TypstRunner,
    @Optional() @Inject(RESUME_SCRATCH_ROOT) scratchRoot?: string,
  ) {
    // Assigned in the body rather than as a parameter default so the fallback
    // is applied by THIS code on an `undefined` argument, whoever passed it —
    // the injector with nothing bound, or a spec passing a stub positionally.
    this.runner = runner ?? spawnTypst
    this.scratchRoot = scratchRoot ?? tmpdir()
  }

  /** In-flight renders — the concurrency bound's only observable effect. */
  get activeRenders(): number {
    return this.gate.active
  }

  /**
   * The exact bytes a given input renders to, addressed by content.
   *
   * Same input -> same fingerprint -> same PDF (AC1), which is what lets the
   * service cache one artefact per resume and know, without re-rendering,
   * whether the stored PDF is still the current one. Computed over the
   * RENDERABLE form (post glyph-substitution), so two inputs that differ only
   * in a character no font can draw share a fingerprint — as they must, since
   * they produce identical bytes.
   */
  fingerprint(input: ResumeRenderInput): string {
    return createHash('sha256').update(this.serialiseInput(input).payload).digest('hex')
  }

  /**
   * Render `input` to a PDF.
   *
   * Throws `ResumeRenderError` for every failure — bad template, timeout,
   * missing binary — with a Russian message safe to store and display, and the
   * compiler's own output kept in `detail` for the log.
   */
  async render(input: ResumeRenderInput, onStart?: () => void): Promise<Buffer> {
    return this.gate.run(() => {
      // Fires once a SLOT IS HELD, i.e. when work actually begins — not when
      // the render was requested. The caller uses it to timestamp the start,
      // and that distinction is load-bearing: with two slots and a queue, a
      // perfectly healthy render can wait minutes for its turn, and anything
      // aging renders by "when were you asked for" would declare it stuck and
      // restart it on top of itself.
      onStart?.()
      return this.renderOnce(input, 'pdf').then(([pdf]) => pdf as Buffer)
    })
  }

  /**
   * Render `input` to one PNG per page, through the same sandbox, gate and
   * glyph substitution as `render` (the visual check's input). Throws
   * `ResumeRenderError` like `render`.
   */
  async renderPng(input: ResumeRenderInput): Promise<Buffer[]> {
    return this.gate.run(() => this.renderOnce(input, 'png'))
  }

  private async renderOnce(input: ResumeRenderInput, format: RenderFormat): Promise<Buffer[]> {
    const { payload, dropped } = this.serialiseInput(input)
    logDroppedGlyphs('resume render', dropped)

    const dir = await mkdtemp(join(this.scratchRoot, 'crm-resume-'))
    try {
      const template = input.templateSource ?? loadCatalogTemplate(input.templateName)
      assertTemplateIsDrawable(template, glyphFontSet(input))
      await writeFile(join(dir, 'data.json'), payload, 'utf8')
      await writeFile(join(dir, 'template.typ'), template, 'utf8')
      // The entry point is OURS, not the template's: it decides that the
      // template gets the data and nothing else, and it is the reason a
      // template cannot choose what to read.
      await writeFile(
        join(dir, 'main.typ'),
        '#import "template.typ": render\n#render(json("data.json"))\n',
        'utf8',
      )

      // Typst numbers the PNG pages itself: `{0p}` is the zero-padded page number.
      const outPath = join(dir, format === 'pdf' ? 'out.pdf' : 'page-{0p}.png')
      const result = await this.runner(typstBinary(), buildArgs(dir, outPath, format), {
        cwd: dir,
        env: renderEnv(),
      })

      if (result.timedOut) {
        throw new ResumeRenderError(
          encodeResumeMessage('RESUME_RENDER_TIMEOUT', { seconds: RENDER_TIMEOUT_MS / 1000 }),
          result.stderr,
        )
      }
      if (result.code !== 0) {
        this.logger.warn(`Typst exited ${String(result.code)}: ${result.stderr}`)
        throw new ResumeRenderError(
          encodeResumeMessage('RESUME_RENDER_TEMPLATE_FAILED'),
          result.stderr,
        )
      }

      if (format === 'png') return await readPngPages(dir)
      const pdf = await readFile(outPath)
      if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
        throw new ResumeRenderError(
          encodeResumeMessage('RESUME_RENDER_FAILED'),
          'the render finished, but the file is not a PDF',
        )
      }
      await assertDocumentIsNotBlank(pdf)
      return [pdf]
    } catch (err: unknown) {
      if (err instanceof ResumeRenderError) throw err
      const detail = safeErrorReason(err)
      this.logger.error(`Resume render failed: ${detail}`)
      throw new ResumeRenderError(encodeResumeMessage('RESUME_RENDER_FAILED'), detail)
    } finally {
      // The directory holds personal data (the whole CV, in clear). It goes
      // away on every path, including the timeout and the throw.
      await removeScratchDir(dir, this.logger)
    }
  }

  /**
   * Build the JSON the template receives.
   *
   * Two things happen here and both are load-bearing:
   *   - the layout is NORMALISED, so the template is handed a total, ordered,
   *     duplicate-free list and never has to defend itself against storage;
   *   - every string passes through `toRenderableDeep`, so no codepoint the
   *     embedded fonts cannot draw ever reaches the typesetter (see
   *     resume-glyphs — hryvnia is missing from Roboto, ruble is not).
   *
   * Serialised with sorted keys: `JSON.stringify` follows insertion order, and
   * a fingerprint that changes when an object is rebuilt in a different order
   * would invalidate a cached PDF for no reason.
   */
  private serialiseInput(input: ResumeRenderInput): { payload: string; dropped: string[] } {
    const safe = toRenderableDeep(
      {
        displayName: input.displayName,
        email: input.email,
        phone: input.phone,
        telegram: input.telegram,
        content: input.content,
        layout: normalizeResumeLayout(input.layout),
      },
      glyphFontSet(input),
    )
    const templateKey = createHash('sha256')
      .update(input.templateSource ?? loadCatalogTemplate(input.templateName))
      .digest('hex')

    return {
      // The template's identity is part of the payload so that changing the
      // template changes the fingerprint — otherwise a redesigned default would
      // keep serving everyone's old cached PDF.
      payload: stableStringify({ ...safe.value, templateKey }),
      dropped: safe.dropped,
    }
  }
}

// ---------------------------------------------------------------------------
// Process plumbing
// ---------------------------------------------------------------------------

/**
 * Remove a render's scratch directory once the render is done with it.
 *
 * `force: true` matters for exactly ONE case: the directory is ALREADY gone by
 * the time this runs — an operator's own stuck-render sweep, or a container
 * restart landing between the render finishing and this call. `force` makes
 * `rm` swallow the resulting `ENOENT` itself, so a directory that legitimately
 * doesn't exist any more never produces a warning. Any OTHER removal failure
 * (permissions, a locked file) is not that case and is not silently dropped —
 * the directory holds a candidate's full CV in clear text, so it is logged.
 *
 * Exported so the "already gone" case can be exercised directly: reproducing
 * it through a full render would mean deleting the directory the render
 * itself still needs mid-flight, which changes the render's own outcome and
 * tests something else entirely.
 */
export async function removeScratchDir(dir: string, logger: Pick<Logger, 'warn'>): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch((err: unknown) => {
    // The errno says why. Only its exact shape is logged, so no path or message can pass as a code.
    const code = (err as NodeJS.ErrnoException | null | undefined)?.code
    const errno =
      typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,24}$/.test(code) ? code : 'no errno'
    logger.warn(`Failed to remove a resume scratch directory: ${safeErrorReason(err)} (${errno})`)
  })
}

/**
 * Where the Typst binary is.
 *
 * `TYPST_BIN` for the production image (DevOps pins the version and the path
 * there); a bare `typst` off PATH for a developer machine.
 */
export function typstBinary(): string {
  return process.env['TYPST_BIN']?.trim() || 'typst'
}

type RenderFormat = 'pdf' | 'png'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_PAGE = /^page-\d+\.png$/

/** The PNG pages Typst wrote, in page order (the zero-padded names sort as numbers). */
async function readPngPages(dir: string): Promise<Buffer[]> {
  // Stryker disable next-line MethodExpression: readdir order is unspecified by POSIX; APFS returns names sorted, so the missing sort only shows elsewhere (the page-order spec writes the pages last first)
  const names = (await readdir(dir)).filter((name) => PNG_PAGE.test(name)).sort()
  const pages = await Promise.all(names.map((name) => readFile(join(dir, name))))
  if (pages.length === 0 || pages.some((page) => !page.subarray(0, 8).equals(PNG_SIGNATURE))) {
    throw new ResumeRenderError('The PNG render finished, but its pages are not PNG files.')
  }
  return pages
}

/** The full argument list — exported so the spec can assert on it directly. */
export function buildArgs(dir: string, outPath: string, format: RenderFormat = 'pdf'): string[] {
  return [
    'compile',
    // Nothing outside the scratch directory is readable by the template.
    '--root',
    dir,
    '--font-path',
    resolveAssetPath('fonts'),
    // Determinism: only OUR fonts, whatever the host happens to have installed.
    '--ignore-system-fonts',
    '--ignore-embedded-fonts',
    // Package imports resolve inside the sandbox, so a template cannot poison a
    // shared cache — and, with no packages there, cannot silently pull code.
    '--package-path',
    join(dir, 'packages'),
    '--package-cache-path',
    join(dir, 'package-cache'),
    // Determinism: a fixed creation date in the PDF metadata.
    '--creation-timestamp',
    '0',
    // Determinism + a quieter CPU footprint.
    '--jobs',
    '1',
    // No `--pdf-standard ua-1`: Typst 0.15.1 refuses a UA-1 document without a
    // title, and a personal template need not set one. Output is tagged anyway.
    '--format',
    format,
    '--diagnostic-format',
    'short',
    join(dir, 'main.typ'),
    outPath,
  ]
}

/**
 * A deliberately bare environment.
 *
 * Only `PATH` (to find a bare `typst`) and the reproducible-builds epoch. The
 * API's own environment holds database URLs, S3 credentials and the Workers AI
 * token; none of that has any business being visible to a typesetter driven by
 * an uploaded document.
 */
export function renderEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    SOURCE_DATE_EPOCH: '0',
  }
}

/**
 * The production runner: asynchronous `spawn`, niced down, deadline-killed.
 *
 * Never resolves before the process is gone, and never rejects — a non-zero
 * exit is data for the caller, not an exception.
 *
 * `timeoutMs` is a parameter rather than a constant read inside so the timeout
 * path can be tested against the REAL runner in about a second instead of
 * twenty. The alternative — an environment variable — would put a knob into
 * production that only tests ever want, and a mis-set one would silently
 * shorten every render.
 */
export function createSpawnRunner(timeoutMs: number = RENDER_TIMEOUT_MS): TypstRunner {
  return (bin, args, options) =>
    new Promise((resolve) => {
      const child = spawn(
        '/bin/sh',
        [
          '-c',
          RLIMIT_WRAPPER,
          'crm-resume-render',
          String(RENDER_ADDRESS_SPACE_KB),
          String(RENDER_CPU_SECONDS),
          bin,
          ...args,
        ],
        { cwd: options.cwd, env: options.env, stdio: ['ignore', 'ignore', 'pipe'] },
      )

      if (child.pid !== undefined) {
        try {
          setPriority(child.pid, RENDER_NICENESS)
        } catch {
          // Not permitted on this platform/user — the other five bounds stand.
        }
      }

      let stderr = ''
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_STDERR_BYTES) stderr += chunk.toString('utf8')
      })

      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        // SIGKILL, not SIGTERM: a typesetter stuck in a loop owes us no handler.
        child.kill('SIGKILL')
      }, timeoutMs)
      // Do not hold the process open for a render that outlives everything else.
      timer.unref?.()

      const finish = (code: number | null): void => {
        clearTimeout(timer)
        resolve({ code, stderr: stderr.slice(0, MAX_STDERR_BYTES), timedOut })
      }

      child.on('error', (err) => {
        stderr += `\n${err.message}`
        finish(null)
      })
      child.on('close', (code) => finish(code))
    })
}

/** The runner production uses. */
const spawnTypst: TypstRunner = createSpawnRunner()

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/**
 * Refuse to typeset a template containing a character the fonts cannot draw.
 *
 * ENFORCEMENT, not a note. The glyph spec scans the template shipped in this
 * repo, which leaves the interesting case uncovered: a senior's PERSONAL
 * template — the entire point of the feature — passes through no check at all,
 * and Typst compiles an undrawable character with exit code 0 and no warning
 * (verified on 0.15.1). The first signal would be a client opening a PDF with
 * an empty box on every bullet.
 *
 * The save path for `template_source` does not exist yet, so a check there
 * cannot be written. This is the other end of the same pipe and it exists
 * today: EVERY render passes through here, with the template in hand. A
 * personal template with a literal arrow in it fails loudly, naming the
 * character, instead of shipping boxes.
 *
 * ==========================================================================
 * WHAT THIS DOES NOT COVER — measured, named, not implied away
 * ==========================================================================
 * It reads SOURCE TEXT, so it sees a character only when it is written
 * literally. These spellings of the same arrow are invisible to it:
 *
 *   \u{2192}                 Typst's unicode escape
 *   #sym.arrow.r             Typst's symbol library
 *   #str.from-unicode(8594)  computed at run time
 *
 * The last one is why "cover every notation by scanning the source" is not
 * merely unimplemented but IMPOSSIBLE: a Typst template is a program, and the
 * characters it prints need not appear in it at all. Enumerating the first two
 * would only move the boundary — the same mistake as the three rounds of
 * extension allow-lists on the DOCX budget.
 *
 * So the source scan is the CHEAP, EARLY, PRECISE half: it names the offending
 * character when it can see one. The complete half is
 * `assertDocumentIsNotBlank`, which inspects the RESULT and therefore does not
 * care how anything was spelled — it catches the catastrophic outcome (an
 * entirely blank resume) for every notation including the computed one.
 *
 * Between them the residue is: a template that prints SOME text while dropping
 * one glyph written non-literally. It renders (text present, page not blank),
 * so it survives both checks.
 *
 * AND THE DAMAGE IS WORSE THAN "a gap or a box", which is how an earlier
 * version of this paragraph put it. What disappears is not the character —
 * the WHOLE RUN OF TEXT AROUND IT goes, so a heading or a whole line vanishes
 * while the rest of the page looks perfectly normal. Understating that is the
 * dangerous direction: a template author who expects a visible box will not
 * look for missing sentences.
 *
 * That is the honest limit of what is guaranteed here, and it is the limit a
 * designer authoring a personal template needs to know — stated again at the
 * top of `assets/typst/resume-skeleton.typ`. That file does not compile alone
 * (`theme` is defined by a theme file): an author copies a whole catalog
 * template, i.e. the output of `loadCatalogTemplate` (theme + skeleton).
 *
 * Cheap by construction — a template is a few kilobytes, and the coverage set
 * is cached for the process.
 */
/**
 * Refuse a render that produced a page with no text on it.
 *
 * ==========================================================================
 * THE NOTATION-INDEPENDENT HALF OF THE GLYPH GUARANTEE
 * ==========================================================================
 * `assertTemplateIsDrawable` reads the template SOURCE, so it only ever sees a
 * character written literally. Measured, all three spellings of one arrow:
 *
 *   template                                 scan sees   result   text ops
 *   [→ #data.displayName]                    ["→"]       REFUSED  -
 *   [\u{2192} #data.displayName]             []          rendered 0   <- blank
 *   [#sym.arrow.r #data.displayName]         []          rendered 0   <- blank
 *   [-> #data.displayName]                   []          rendered 1
 *
 * The two that slip past produce BYTE-IDENTICAL output (same sha256) and that
 * output is a completely EMPTY PAGE — the senior's name disappears too, and the
 * file is still a structurally valid PDF, so every signature check says fine.
 * A silently blank resume sent to a client is the worst outcome this feature
 * has.
 *
 * This check looks at the RESULT instead of the source, so the spelling stops
 * mattering: escape, symbol name, or a character computed at run time
 * (`#str.from-unicode(8594)` — which no source scan can ever catch, because the
 * template is a program) all end in the same place, and the same place is what
 * is inspected.
 *
 * It costs a fraction of a millisecond: our own output is a few kilobytes, and
 * the operator counter is the bounded one from the intake guard, reused.
 *
 * DELIBERATELY NOT SOLD AS COMPLETE — see `assertTemplateIsDrawable`.
 */
async function assertDocumentIsNotBlank(pdf: Buffer): Promise<void> {
  // KEEP THE NORMAL OPERATOR CEILING so the early exit still fires.
  //
  // This passed `Number.MAX_SAFE_INTEGER` at first, which disabled the very
  // early exit an earlier round added, and turned a claimed "fraction of a
  // millisecond" into 6.52 ms on a maximal resume — seventy times the comment,
  // and the same class of defect this PR spent two rounds removing. With the
  // real cap the scan stops at limit+1: 0.09 ms.
  //
  // Exceeding the cap is not a failure here. It can only mean the document is
  // FULL of text, which is the opposite of the thing being checked, so it
  // answers the question early and cheaply.
  try {
    const inspection = await inspectPdfContent(
      pdf,
      1,
      MAX_PDF_CONTENT_BYTES,
      MAX_PDF_TEXT_OPERATORS,
    )
    if (inspection.textOperators > 0) return
  } catch {
    return
  }
  throw new ResumeRenderError(
    encodeResumeMessage('RESUME_RENDER_BLANK_PAGE'),
    'render produced a PDF with zero text-showing operators',
  )
}

function assertTemplateIsDrawable(template: string, fontSet: GlyphFontSet): void {
  const missing = findUnrenderable(template, fontSet)
  if (missing.length === 0) return
  throw new ResumeRenderError(
    encodeResumeMessage('RESUME_RENDER_MISSING_GLYPHS', { glyphs: missing.join(' ') }),
    `undrawable template glyphs: ${missing.map((ch) => `U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase()}`).join(', ')}`,
  )
}

/**
 * The fonts a render's glyphs are checked against. A catalog template uses its
 * theme's font; a personal template may name any embedded font, so it gets
 * the glyphs every embedded face has, whatever its stored `templateName`.
 */
function glyphFontSet(input: ResumeRenderInput): GlyphFontSet {
  return input.templateSource === null ? input.templateName : 'personal'
}

const catalogCache = new Map<ResumeTemplateName, string>()

/**
 * A catalog template as ONE Typst source: the theme's `#let theme = (...)`
 * followed by the shared skeleton. Read once per name and kept for the
 * process: the assets are part of the build and do not change under it.
 */
export function loadCatalogTemplate(name: ResumeTemplateName): string {
  const source = catalogCache.get(name) ?? readCatalogTemplate(name)
  catalogCache.set(name, source)
  return source
}

function readCatalogTemplate(name: ResumeTemplateName): string {
  const themePath = resolveAssetPath(`typst/themes/${name}.typ`)
  const skeletonPath = resolveAssetPath('typst/resume-skeleton.typ')
  // Stryker disable next-line StringLiteral: an empty encoding returns a Buffer, which the template literal below decodes as UTF-8, the identical string
  const theme = readFileSync(themePath, 'utf8')
  // Stryker disable next-line StringLiteral: as above, an empty encoding decodes to the identical string
  const skeleton = readFileSync(skeletonPath, 'utf8')
  return `${theme}\n${skeleton}`
}

/**
 * The catalog name a stored `senior_resumes.template_name` resolves to. Live
 * rows hold a legacy display label (`'Стандартный шаблон'`) or null, neither a
 * catalog name, so anything that does not parse renders as `classic`.
 */
export function resolveTemplateName(stored: string | null): ResumeTemplateName {
  const parsed = resumeTemplateNameSchema.safeParse(stored)
  return parsed.success ? parsed.data : 'classic'
}

/**
 * `JSON.stringify` with keys in sorted order at every level.
 *
 * Arrays keep their order — in a resume the order of jobs IS data.
 */
function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, val]) => [key, sortKeys(val)]),
    )
  }
  return value
}
