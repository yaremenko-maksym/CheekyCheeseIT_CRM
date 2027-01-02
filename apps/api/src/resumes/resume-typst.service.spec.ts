/**
 * ResumeTypstService — the layout+data join (AC1, AC2, AC8) and the sandbox.
 *
 * These run the REAL binary. Mocking `spawn` here would test that we call a
 * function, which is not the claim: the claims are that the same input yields
 * the same bytes, that Cyrillic reaches the page, that the four switches change
 * the document, and that a template cannot read the disk. Every one of those is
 * a property of Typst plus our arguments, and a mock knows nothing about either.
 *
 * API responsiveness during a render (AC3) is measured separately, in
 * resume-render-responsiveness.spec.ts, because it needs an HTTP server.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Logger } from '@nestjs/common'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_RESUME_LAYOUT,
  RESUME_TEMPLATE_NAMES,
  type ResumeContent,
  type ResumeLayoutOptions,
  type ResumeSectionKey,
} from '@crm/shared'
import { resolveAssetPath } from '../common/assets.util'
import { slowTemplate } from '../test/resume-render-fixtures'
import { assertTypstAvailable } from '../test/typst-availability'
import { findUnrenderable } from './resume-glyphs'
import {
  ResumeRenderError,
  ResumeTypstService,
  buildArgs,
  createSpawnRunner,
  headerContacts,
  loadCatalogTemplate,
  resolveTemplateName,
  removeScratchDir,
  renderEnv,
  type ResumeRenderInput,
  type TypstRunner,
} from './resume-typst.service'
import { REAL_SANDBOX } from '../test/real-sandbox'

/**
 * A root private to THIS spec file — not the machine-wide `tmpdir()`. See
 * `RESUME_SCRATCH_ROOT` in resume-typst.service.ts for why: the leak-
 * detection test below counts entries here before and after a render, and a
 * private root is what makes that count mean "this service leaked",
 * rather than "some concurrently running spec's render was in flight when we
 * happened to look".
 */
const SCRATCH_ROOT = mkdtempSync(join(tmpdir(), 'resume-typst-spec-'))

afterAll(() => {
  rmSync(SCRATCH_ROOT, { recursive: true, force: true })
})

const service = new ResumeTypstService(undefined, SCRATCH_ROOT)

/** Russian + Ukrainian, the two alphabets AC2 names. */
const CONTENT: ResumeContent = {
  summary: 'Синьор-розробник з восьмирічним досвідом у TypeScript та Node.js.',
  skills: ['TypeScript', 'NestJS', 'Проєктування систем'],
  experience: [
    {
      company: 'Акме Технології',
      role: 'Технічний лідер',
      period: '2021 — наст. время',
      bullets: ["Керував командою з п'яти інженерів", 'Перевів моноліт на модулі'],
    },
  ],
  education: [{ institution: 'КПІ ім. Ігоря Сікорського', degree: 'Магістр', period: '2012–2018' }],
  languages: [{ name: 'Английский', level: 'C1' }],
  links: [{ label: 'GitHub', url: 'https://github.com/example' }],
}

function input(overrides: Partial<ResumeRenderInput> = {}): ResumeRenderInput {
  return {
    displayName: 'Іван Петренко',
    email: 'ivan.petrenko@example.com',
    phone: '',
    telegram: '',
    content: CONTENT,
    layout: DEFAULT_RESUME_LAYOUT,
    templateName: 'classic',
    templateSource: null,
    ...overrides,
  }
}

function layout(overrides: Partial<ResumeLayoutOptions>): ResumeLayoutOptions {
  return { ...DEFAULT_RESUME_LAYOUT, ...overrides }
}

/** A resume long enough that spacing and size decisions change the page count. */
function longContent(): ResumeContent {
  return {
    ...CONTENT,
    experience: Array.from({ length: 12 }, (_, i) => ({
      company: `Компанія ${i}`,
      role: 'Технічний лідер',
      period: '2021 — 2024',
      bullets: Array.from(
        { length: 6 },
        (_, b) => `Пункт ${b}: ${'зробив щось важливе та корисне '.repeat(3)}`,
      ),
    })),
  }
}

async function readBack(
  pdf: Buffer,
): Promise<{ text: string; pages: number; itemsOnFirstPage: number }> {
  const { extractText, getDocumentProxy } = await import('unpdf')
  const proxy = await getDocumentProxy(new Uint8Array(pdf))
  const { text } = await extractText(proxy, { mergePages: true })
  // How much actually fits on page one — the metric that reacts to spacing and
  // type size without depending on the document landing exactly on a page
  // boundary (a page count only moves when it happens to cross one).
  const first = await proxy.getPage(1)
  const content = (await first.getTextContent()) as { items: unknown[] }
  return { text, pages: proxy.numPages, itemsOnFirstPage: content.items.length }
}

beforeAll(() => {
  if (REAL_SANDBOX) assertTypstAvailable() // elsewhere the render cases skip
})

/**
 * Template catalog on one skeleton (verified-base-resume spec §6).
 *
 * The skeleton rules are asserted two ways: statically over the shipped sources
 * (what a theme may not write), and on the rendered PDF (what a reader gets).
 */
const THEMES_DIR = resolveAssetPath('typst/themes')
const SKELETON_PATH = resolveAssetPath('typst/resume-skeleton.typ')

/** What no catalog source may contain — each one breaks ATS text extraction or reading order. */
const FORBIDDEN_LAYOUT: ReadonlyArray<[string, RegExp]> = [
  ['place', /\bplace\s*\(/],
  ['image', /\bimage\s*\(/],
  ['float', /\bfloat\s*:/],
  ['page header', /\bheader\s*:/],
  ['page footer', /\bfooter\s*:/],
  ['columns', /\bcolumns\s*[:(]/],
  ['colbreak', /\bcolbreak\s*\(/],
  ['grid', /\bgrid\s*\(/],
  ['table', /\btable\s*\(/],
  ['letter-spacing', /\btracking\s*:(?!\s*0pt\b)/],
]

/** Comments are prose and may name a forbidden construct; only code is linted. */
function stripComments(source: string): string {
  return source.replace(/\/\/[^\n]*/g, '')
}

function layoutViolations(source: string): string[] {
  const code = stripComments(source)
  return FORBIDDEN_LAYOUT.filter(([, re]) => re.test(code)).map(([name]) => name)
}

/** Every role in a pdf.js structure tree, depth-first. */
function structRoles(node: unknown): string[] {
  if (typeof node !== 'object' || node === null) return []
  const { role, children } = node as { role?: unknown; children?: unknown }
  const own = typeof role === 'string' ? [role] : []
  return Array.isArray(children) ? [...own, ...children.flatMap(structRoles)] : own
}

async function readPdf(pdf: Buffer) {
  const { getDocumentProxy } = await import('unpdf')
  return getDocumentProxy(new Uint8Array(pdf))
}

describe('template catalog', () => {
  it('loads a distinct source for every catalog name, each holding its theme and the skeleton', () => {
    const skeleton = readFileSync(SKELETON_PATH, 'utf8')
    const sources = RESUME_TEMPLATE_NAMES.map((name) => loadCatalogTemplate(name))

    expect(RESUME_TEMPLATE_NAMES).toHaveLength(4)
    expect(new Set(sources).size).toBe(4)
    for (const [i, name] of RESUME_TEMPLATE_NAMES.entries()) {
      const theme = readFileSync(join(THEMES_DIR, `${name}.typ`), 'utf8')
      expect(sources[i]).toContain(theme)
      expect(sources[i]).toContain(skeleton)
      // Theme first: the skeleton reads `theme` at the top level.
      expect(sources[i]?.indexOf(theme)).toBeLessThan(sources[i]?.indexOf(skeleton) ?? -1)
    }
  })

  for (const name of RESUME_TEMPLATE_NAMES) {
    it.skipIf(!REAL_SANDBOX)(
      `renders a PDF with the ${name} template`,
      async () => {
        const pdf = await service.render(input({ templateName: name }))
        expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
        const { text } = await readBack(pdf)
        expect(text).toContain('Іван Петренко')
        expect(text).toContain('Experience')
      },
      120_000,
    )
  }

  it('gives each template its own fingerprint for the same data', () => {
    const prints = RESUME_TEMPLATE_NAMES.map((name) =>
      service.fingerprint(input({ templateName: name })),
    )
    expect(new Set(prints).size).toBe(4)
  })

  it('falls back to classic for a legacy display label or a null stored name', () => {
    expect(resolveTemplateName('Стандартный шаблон')).toBe('classic')
    expect(resolveTemplateName(null)).toBe('classic')
    expect(resolveTemplateName('modern')).toBe('modern')
    expect(resolveTemplateName('technical')).toBe('technical')
  })

  it('themes do not use place/image/header', () => {
    // Control: the lint does catch the constructs it names.
    expect(layoutViolations('#let theme = (x: place(top)[a], y: image("a.png"))')).toEqual([
      'place',
      'image',
    ])
    expect(layoutViolations('#set page(header: [Name])')).toEqual(['page header'])
    expect(layoutViolations('#set text(tracking: 0.1em)')).toEqual(['letter-spacing'])
    expect(layoutViolations('#set text(tracking: 0pt)')).toEqual([])

    for (const name of RESUME_TEMPLATE_NAMES) {
      const theme = readFileSync(join(THEMES_DIR, `${name}.typ`), 'utf8')
      expect({ name, violations: layoutViolations(theme) }).toEqual({ name, violations: [] })
    }
  })

  it('the skeleton is single-column with no floats, images, page header/footer or tracking', () => {
    expect(layoutViolations(readFileSync(SKELETON_PATH, 'utf8'))).toEqual([])
  })

  it('a theme only defines the theme dictionary', () => {
    for (const name of RESUME_TEMPLATE_NAMES) {
      const code = stripComments(readFileSync(join(THEMES_DIR, `${name}.typ`), 'utf8')).trim()
      expect(code.startsWith('#let theme = (')).toBe(true)
      expect(code.match(/^#/gm)).toHaveLength(1)
    }
  })

  it('turns ligatures off in body text and spells headings plain', () => {
    const code = stripComments(readFileSync(SKELETON_PATH, 'utf8'))
    expect(code).toMatch(/set text\([^)]*ligatures: false/)
    expect(code).toMatch(/tracking: 0pt/)
  })

  // A gap below `leading` set the bullets closer than the lines of one bullet, and
  // the vision check failed every resume on uneven spacing.
  it('spaces items wider than lines and sections wider than items, in every density', () => {
    const code = stripComments(readFileSync(SKELETON_PATH, 'utf8'))
    const rows = [
      ...code.matchAll(
        /(\w+): \(leading: ([\d.]+)em, section-gap: ([\d.]+)em, item-gap: ([\d.]+)em/g,
      ),
    ]
    expect(rows.map((r) => r[1])).toEqual(['compact', 'normal', 'relaxed'])
    for (const [, , leading, section, item] of rows) {
      expect(Number(item)).toBeGreaterThan(Number(leading))
      expect(Number(section)).toBeGreaterThan(Number(item))
    }
    // The bullets keep the line rhythm: no fixed list spacing below `leading`.
    expect(code).not.toMatch(/list\([^)]*spacing:/)
  })

  it.skipIf(!REAL_SANDBOX)(
    'sets the document title to "<name> — Resume"',
    async () => {
      const proxy = await readPdf(await service.render(input()))
      const { info } = (await proxy.getMetadata()) as { info: { Title?: string } }
      expect(info.Title).toBe('Іван Петренко — Resume')
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'titles the document plain "Resume" and prints no name when the name is empty',
    async () => {
      for (const name of RESUME_TEMPLATE_NAMES) {
        const pdf = await service.render(input({ templateName: name, displayName: '' }))
        const { info } = (await (await readPdf(pdf)).getMetadata()) as { info: { Title?: string } }
        const { text } = await readBack(pdf)
        expect({
          name,
          title: info.Title,
          startsWithEmail: text.trimStart().startsWith('ivan.petrenko@example.com'),
        }).toEqual({
          name,
          title: 'Resume',
          startsWithEmail: true,
        })
      }
    },
    240_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'prints name and email as body text on page one, never in a page header or footer',
    async () => {
      const { text } = await readBack(await service.render(input()))
      expect(text).toContain('ivan.petrenko@example.com')
      // The name comes first, then the email, then the first section.
      expect(text.indexOf('Іван Петренко')).toBeLessThan(text.indexOf('ivan.petrenko@example.com'))
      expect(text.indexOf('ivan.petrenko@example.com')).toBeLessThan(text.indexOf('Summary'))
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'emits the sections as real headings, in layout order, and drops hidden ones',
    async () => {
      const order: ResumeSectionKey[] = [
        'experience',
        'education',
        'summary',
        'skills',
        'links',
        'languages',
      ]
      for (const name of RESUME_TEMPLATE_NAMES) {
        const proxy = await readPdf(
          await service.render(
            input({
              templateName: name,
              layout: layout({ sectionOrder: order, hiddenSections: ['skills'] }),
            }),
          ),
        )
        // Typst bookmarks every real heading; a styled paragraph would not appear here.
        const outline = ((await proxy.getOutline()) ?? []).map((entry) => entry.title)
        // And the tag tree keeps an H1 per heading: the `show heading` rule must
        // not turn a heading into an untagged block (a screen reader and a
        // tagged-PDF parser read these, not the bookmarks).
        const h1 = structRoles(await (await proxy.getPage(1)).getStructTree()).filter(
          (role) => role === 'H1',
        ).length
        expect({ name, outline, h1 }).toEqual({
          name,
          outline: ['Experience', 'Education', 'Summary', 'Links', 'Languages'],
          h1: 5,
        })
      }
    },
    240_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'prints role, company and period of an experience item before its bullets',
    async () => {
      for (const name of RESUME_TEMPLATE_NAMES) {
        const { text } = await readBack(await service.render(input({ templateName: name })))
        const bullet = text.indexOf("Керував командою з п'яти інженерів")
        for (const field of ['Технічний лідер', 'Акме Технології', '2021 — наст. время']) {
          expect({
            name,
            field,
            before: text.indexOf(field) < bullet && text.indexOf(field) >= 0,
          }).toEqual({ name, field, before: true })
        }
      }
    },
    240_000,
  )
})

describe('AC1 — determinism', () => {
  it.skipIf(!REAL_SANDBOX)(
    'renders byte-identical output for the same input',
    async () => {
      const a = await service.render(input())
      const b = await service.render(input())

      expect(a.subarray(0, 5).toString('latin1')).toBe('%PDF-')
      expect(a.length).toBeGreaterThan(1000)
      expect(a.equals(b)).toBe(true)
    },
    120_000,
  )

  it('gives the same fingerprint to the same input and a different one to different data', () => {
    expect(service.fingerprint(input())).toBe(service.fingerprint(input()))
    expect(service.fingerprint(input())).not.toBe(
      service.fingerprint(input({ displayName: 'Инша Людина' })),
    )
  })

  /**
   * A fingerprint that ignored the template would let a redesigned default keep
   * serving everyone's cached PDF of the old one.
   */
  it('changes when the template changes, with identical data', () => {
    const custom = loadCatalogTemplate('classic').replace('Summary', 'Profile')
    expect(service.fingerprint(input({ templateSource: custom }))).not.toBe(
      service.fingerprint(input()),
    )
  })

  /**
   * Two inputs differing only in a character no font can draw MUST share a
   * fingerprint, because they really do render to the same bytes. Getting this
   * backwards would mean re-rendering forever and never matching the cache.
   */
  it('ignores a difference the renderer itself erases', () => {
    const withEmoji = input({ displayName: 'Іван Петренко 😀' })
    expect(service.fingerprint(withEmoji)).toBe(service.fingerprint(input()))
  })
})

describe('AC2 — Cyrillic', () => {
  it.skipIf(!REAL_SANDBOX)(
    'puts Russian and Ukrainian glyphs on the page, in a real text layer',
    async () => {
      const { text, pages } = await readBack(await service.render(input()))

      expect(pages).toBe(1)
      // Ukrainian-specific letters (і, ї, є, apostrophe) and Russian alike.
      expect(text).toContain('Іван Петренко')
      expect(text).toContain('Синьор-розробник')
      expect(text).toContain('Технічний лідер')
      expect(text).toContain("Керував командою з п'яти інженерів")
      expect(text).toContain('Английский')
      // Headings come from the template, not the data.
      expect(text).toContain('Experience')
    },
    120_000,
  )

  /**
   * The text layer alone does NOT prove a glyph was drawn: a `.notdef` box
   * still extracts as the original character through the ToUnicode map, and
   * Typst compiles an uncoverable character with exit code 0 and no warning.
   * The drawn-ness is proved where it can be: against the font's own cmap.
   */
  it.skipIf(!REAL_SANDBOX)(
    'draws every character it typesets — nothing falls back to an empty box',
    async () => {
      // Roboto (modern) lacks the hryvnia and has the ruble; PT Serif (classic)
      // has both. Substitution follows the template's own font.
      const rich = (templateName: ResumeRenderInput['templateName']) =>
        input({
          templateName,
          content: { ...CONTENT, summary: `${CONTENT.summary} Ставка 5000 ₴, бонус 100 ₽.` },
        })
      const roboto = (await readBack(await service.render(rich('modern')))).text

      expect(findUnrenderable(roboto, 'modern')).toEqual([])
      // The hryvnia had no glyph, so it is spelled; the ruble had one, so it is not.
      expect(roboto).toContain('5000 UAH')
      expect(roboto).toContain('100 ₽')

      const serif = (await readBack(await service.render(rich('classic')))).text
      expect(findUnrenderable(serif, 'classic')).toEqual([])
      expect(serif).toContain('5000 ₴')
      expect(serif).toContain('100 ₽')
    },
    120_000,
  )
})

describe('AC8 — the layout switches change the result', () => {
  it.skipIf(!REAL_SANDBOX)(
    'section order: reordering moves the sections in the document',
    async () => {
      const reordered: ResumeSectionKey[] = [
        'experience',
        'summary',
        'skills',
        'education',
        'languages',
        'links',
      ]
      const before = await readBack(await service.render(input()))
      const after = await readBack(
        await service.render(input({ layout: layout({ sectionOrder: reordered }) })),
      )

      expect(before.text.indexOf('Experience')).toBeGreaterThan(before.text.indexOf('Skills'))
      expect(after.text.indexOf('Experience')).toBeLessThan(after.text.indexOf('Skills'))
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'hidden sections: a hidden section and its heading leave the document',
    async () => {
      const { text } = await readBack(
        await service.render(
          input({ layout: layout({ hiddenSections: ['skills', 'languages'] }) }),
        ),
      )

      expect(text).not.toContain('Skills')
      // A skill that appears ONLY in the skills list — "TypeScript" is also in
      // the summary, so asserting on it would have passed with the section still
      // fully rendered.
      expect(text).not.toContain('NestJS')
      expect(text).not.toContain('Languages')
      // Everything else survives.
      expect(text).toContain('Experience')
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'density: a compact resume fits more onto the first page than a relaxed one',
    async () => {
      const long = { content: longContent() }
      const compact = await readBack(
        await service.render(input({ ...long, layout: layout({ density: 'compact' }) })),
      )
      const relaxed = await readBack(
        await service.render(input({ ...long, layout: layout({ density: 'relaxed' }) })),
      )

      expect(compact.itemsOnFirstPage).toBeGreaterThan(relaxed.itemsOnFirstPage)
    },
    180_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'font scale: large type takes more pages than small type',
    async () => {
      const long = { content: longContent() }
      const small = await readBack(
        await service.render(input({ ...long, layout: layout({ fontScale: 'small' }) })),
      )
      const large = await readBack(
        await service.render(input({ ...long, layout: layout({ fontScale: 'large' }) })),
      )

      expect(large.pages).toBeGreaterThan(small.pages)
    },
    180_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'a stale stored order still renders every section exactly once',
    async () => {
      // What a layout saved before a section existed looks like. The renderer must
      // not drop the newcomer, and must not print anything twice.
      const partial = { ...DEFAULT_RESUME_LAYOUT, sectionOrder: ['links', 'summary'] } as unknown
      const { text } = await readBack(
        await service.render(input({ layout: partial as ResumeLayoutOptions })),
      )

      for (const heading of [
        'Summary',
        'Skills',
        'Experience',
        'Education',
        'Languages',
        'Links',
      ]) {
        expect(text.split(heading).length - 1).toBe(1)
      }
    },
    120_000,
  )
})

describe('untrusted content stays content', () => {
  /**
   * A resume field is written by a stranger and then rewritten by an LLM. If a
   * string were re-parsed as Typst markup, `#pagebreak()` in a job title would
   * be the mildest possible consequence.
   */
  it.skipIf(!REAL_SANDBOX)(
    'typesets markup characters literally instead of executing them',
    async () => {
      const hostile = input({
        content: {
          ...CONTENT,
          summary: 'Обычный текст #pagebreak() *не жирный* #image("/etc/passwd") $x^2$',
        },
      })
      const { text, pages } = await readBack(await service.render(hostile))

      expect(pages).toBe(1)
      expect(text).toContain('#pagebreak()')
      expect(text).toContain('*не жирный*')
    },
    120_000,
  )
})

/**
 * Content loss is worse than a crash, because nothing announces it.
 *
 * Typst does not break inside a word, so a long unbroken token used to run off
 * the page and simply stop: 400 `Z` characters rendered 87, the line ending at
 * 597.9 pt on a 595.3 pt sheet, 313 characters gone, exit code 0, no warning.
 * Well inside the permitted field lengths — `shortText` allows 200 — so it was
 * reachable by any pasted URL or identifier.
 *
 * The closed branch had a unit test for its own wrapping helper; it went with
 * the pdf-lib renderer it belonged to. This asserts the PROPERTY instead, in
 * the finished document: everything that went in comes out.
 */
describe('nothing is silently lost off the edge of the page', () => {
  it.skipIf(!REAL_SANDBOX)(
    'keeps every character of a token far wider than the line',
    async () => {
      const token = 'Z'.repeat(400)
      const { text } = await readBack(
        await service.render(input({ content: { ...CONTENT, summary: token } })),
      )

      // Whitespace was inserted to create break opportunities, so compare the
      // characters that matter, not the layout.
      const zeds = (text.match(/Z/g) ?? []).length
      expect(zeds).toBe(400)
    },
    120_000,
  )

  /**
   * A long URL in the field URLs actually live in, checked where it actually
   * ends up: the PDF's link annotation.
   *
   * The previous version of this test was wrong in BOTH halves and passed while
   * links were being corrupted. It put the URL in `summary` — not a link at all,
   * just prose — and then compared with `text.replace(/\s+/g,'')`, stripping the
   * very character that breaks a URL. It could not have failed.
   *
   * A link annotation is a machine target: one inserted space sends a client
   * somewhere else, and nothing looks wrong on the page.
   */
  it.skipIf(!REAL_SANDBOX)(
    'keeps a long link address intact — no break is inserted into a URL',
    async () => {
      const url = `https://www.linkedin.com/in/${'ivan-petrenko-senior-engineer-'.repeat(4)}12345/details`
      expect(url.length).toBeGreaterThan(140) // well past the break threshold

      const pdf = await service.render(
        input({
          content: { ...CONTENT, links: [{ label: 'LinkedIn', url }] },
        }),
      )

      // Read `/URI` straight out of the document bytes — NO PDF PARSER.
      //
      // The previous version called `page.getAnnotations()`, which fails on
      // Node 20.0-20.17: pdf.js's annotation layer uses the STATIC `URL.parse()`,
      // added in Node 20.18, so on our pinned runtime it throws inside the
      // parser, returns an empty array, and trips this test's own non-vacuity
      // guard. `version-pins.md` says "Node: 20 LTS (strictly)" with no minor, so
      // that is a supported runtime; CI happens to run 20.20.2 and was green.
      // The message would have read "the product stopped creating the link" when
      // the truth was "this runtime lacks a method" — a failure about the
      // instrument wearing the costume of a failure about the product, for the
      // third time on this branch.
      //
      // Typst writes the annotation dictionary uncompressed, so the URI is plain
      // text in the file. No parser, no Node-version dependency, and strictly
      // more direct: this is the byte a reader will follow.
      const uris = [...pdf.toString('latin1').matchAll(/\/URI\s*\(([^()]*)\)/g)].map(
        (m) => m[1] ?? '',
      )

      // Non-vacuity: a link really was written.
      expect(uris.length).toBeGreaterThan(0)
      // BYTE-FOR-BYTE, and this equality is the whole assertion.
      //
      // MEASURED, because the two previous comments here were both guesses and
      // both wrong. Rendering a link whose URL contains a space and reading the
      // bytes back gives:
      //
      //   /URI (https://example.com/aaa bbb/ccc)      <- a LITERAL space
      //
      // Typst does not percent-encode it. So my "it arrives as %20, only exact
      // equality can see it" was wrong; a `not.toContain(' ')` check would in
      // fact fire. Exact equality is still what belongs here — it is strictly
      // stronger, catching truncation, re-encoding and a stray trailing slash as
      // well as a space — but it should be kept for that reason, not for a
      // property of Typst that was never verified.
      //
      // (The claim before that — "a corrupted URL produces no annotation at all"
      // — was also wrong, read off the same Node 20 where `getAnnotations()`
      // returns an empty array whatever the input. Three readings of this one
      // behaviour, two of them from instruments that could not see it.)
      expect(uris).toContain(url)
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'still breaks a long run in prose, where overflow is the real risk',
    async () => {
      const token = 'A'.repeat(300)
      const { text } = await readBack(
        await service.render(input({ content: { ...CONTENT, summary: token } })),
      )
      expect((text.match(/A/g) ?? []).length).toBe(300)
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'links every header contact (mailto:, tel:, t.me) and prints the value as its text',
    async () => {
      const pdf = await service.render(
        input({ phone: '+380 (67) 123-45-67', telegram: '@ivan_petrenko' }),
      )
      const uris = [...pdf.toString('latin1').matchAll(/\/URI\s*\(([^()]*)\)/g)].map((m) => m[1])
      expect(uris).toEqual(
        expect.arrayContaining([
          'mailto:ivan.petrenko@example.com',
          'tel:+380671234567',
          'https://t.me/ivan_petrenko',
        ]),
      )
      const { text } = await readBack(pdf)
      expect(text).toContain('ivan.petrenko@example.com')
      expect(text).toContain('+380 (67) 123-45-67')
      expect(text).toContain('@ivan_petrenko')
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'prints a short address after its label, scheme stripped in any case',
    async () => {
      const { text } = await readBack(
        await service.render(
          input({
            content: {
              ...CONTENT,
              links: [
                { label: 'GitHub', url: 'HTTPS://github.com/example/' },
                { label: '', url: 'mailto:name@example.com' },
              ],
            },
          }),
        ),
      )
      expect(text).toContain('GitHub: github.com/example')
      expect(text).toContain('name@example.com')
      expect(text).not.toMatch(/HTTPS:|mailto:/)
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'prints only the label of a long address, which has no break opportunity',
    async () => {
      const url = `https://example.com/${'Q'.repeat(120)}`
      const { text } = await readBack(
        await service.render(
          input({
            content: {
              ...CONTENT,
              links: [
                { label: 'Portfolio', url },
                { label: '', url },
              ],
            },
          }),
        ),
      )
      expect(text).toContain('Portfolio')
      expect(text).toContain('Link')
      expect(text).not.toContain('QQQQ')
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'leaves ordinary prose alone',
    async () => {
      const { text } = await readBack(await service.render(input()))
      // No stray breaks inserted into text that never needed them.
      expect(text).toContain('Синьор-розробник з восьмирічним досвідом')
    },
    120_000,
  )
})

describe('the sandbox', () => {
  /**
   * A personal template — the whole point of the feature — passes through no
   * static scan: the glyph spec reads the SHIPPED template, and Typst compiles
   * an undrawable character with exit code 0 and no warning. Every render goes
   * through here with the template in hand, so this is where it is caught.
   */
  it('refuses a template containing a character the fonts cannot draw', async () => {
    const withAnArrow = '#let render(data) = [→ #data.displayName]'

    await expect(service.render(input({ templateSource: withAnArrow }))).rejects.toThrow(
      /RESUME_RENDER_MISSING_GLYPHS/,
    )
    // The message names the offending character, so the fix is obvious.
    await expect(service.render(input({ templateSource: withAnArrow }))).rejects.toThrow(
      '{"code":"RESUME_RENDER_MISSING_GLYPHS","params":{"glyphs":"→"}}',
    )
    // Several characters are listed apart, one space between them.
    const twoArrows = '#let render(data) = [→ ← #data.displayName]'
    await expect(service.render(input({ templateSource: twoArrows }))).rejects.toThrow(
      '{"code":"RESUME_RENDER_MISSING_GLYPHS","params":{"glyphs":"→ ←"}}',
    )
  }, 120_000)

  /**
   * The source scan sees a character only when it is written LITERALLY, and a
   * Typst template has at least three ways to write the same one. Measured, all
   * producing byte-identical output:
   *
   *   [→ ...]                  scan sees ["→"]  -> refused by the scan
   *   [\u{2192} ...]           scan sees []     -> rendered, 0 text operators
   *   [#sym.arrow.r ...]       scan sees []     -> rendered, 0 text operators
   *
   * The two that slipped through produced a COMPLETELY BLANK page — the
   * senior's name gone too — in a structurally valid PDF that every signature
   * check accepts. A silently empty resume reaching a client is the worst
   * outcome this feature has, and it was shipping.
   *
   * These assert the RESULT, so the spelling is irrelevant: whatever notation
   * (including `#str.from-unicode`, which no source scan can ever see, because
   * the template is a program), a blank page is refused.
   */
  describe('a template that renders to nothing is refused, however it was written', () => {
    const BLANK_PRODUCING = [
      ['unicode escape', '#let render(data) = [\\u{2192} #data.displayName]'],
      ['symbol name', '#let render(data) = [#sym.arrow.r #data.displayName]'],
      ['computed at run time', '#let render(data) = [#str.from-unicode(8594) #data.displayName]'],
    ] as const

    for (const [label, template] of BLANK_PRODUCING) {
      it.skipIf(!REAL_SANDBOX)(
        `refuses a blank page produced by ${label}`,
        async () => {
          await expect(service.render(input({ templateSource: template }))).rejects.toThrow(
            /RESUME_RENDER_BLANK_PAGE/,
          )
        },
        120_000,
      )
    }

    it.skipIf(!REAL_SANDBOX)(
      'lets an ordinary template through — the check is not "refuse everything"',
      async () => {
        const pdf = await service.render(input())
        expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
      },
      120_000,
    )
  })

  it.skipIf(!REAL_SANDBOX)(
    'still renders a personal template made only of drawable characters',
    async () => {
      const clean = '#let render(data) = [Резюме — #data.displayName]'
      const pdf = await service.render(input({ templateSource: clean }))
      expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'checks a personal template against every embedded font, whatever its template name',
    async () => {
      // The stored name of a personal template resolves to `classic` (PT Serif,
      // which HAS the hryvnia), but the template may set any embedded font, and
      // Roboto has no hryvnia: Typst would drop the text silently. Only glyphs
      // every face draws are kept, so the sign still becomes its code.
      const personal = '#let render(data) = [#set text(font: "Roboto"); #data.displayName]'
      const { text } = await readBack(
        await service.render(
          input({ templateName: 'classic', templateSource: personal, displayName: '5000 ₴' }),
        ),
      )
      expect(text).toContain('5000 UAH')
      // Control: the same name in the classic catalog template keeps the sign.
      const catalog = await readBack(
        await service.render(input({ templateName: 'classic', displayName: '5000 ₴' })),
      )
      expect(catalog.text).toContain('5000 ₴')
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'refuses a template that reads outside its scratch directory',
    async () => {
      const escaping = '#let render(data) = [#read("/etc/hosts")]'
      const refusal = service.render(input({ templateSource: escaping }))
      await expect(refusal).rejects.toBeInstanceOf(ResumeRenderError)
      // Typst itself looked inside the scratch directory. A process that never started says no such thing.
      await expect(refusal).rejects.toMatchObject({
        detail: expect.stringMatching(/file not found \(searched at .+\/etc\/hosts\)/),
      })
    },
    120_000,
  )

  it.skipIf(!REAL_SANDBOX)(
    'kills a template that outruns its deadline, and says so',
    async () => {
      // The REAL runner with a short deadline — the production path, not a mock.
      // A legitimately slow document rather than `while true`: Typst refuses an
      // obviously unbounded loop on its own and exits fast, which would have
      // tested its error handling instead of our SIGKILL.
      const impatient = new ResumeTypstService(createSpawnRunner(500))

      const started = Date.now()
      await expect(
        impatient.render(input({ templateSource: slowTemplate(4_000) })),
      ).rejects.toThrow(/RESUME_RENDER_TIMEOUT/)
      // Ended on the deadline, not left to finish in its own time.
      expect(Date.now() - started).toBeLessThan(5_000)
    },
    60_000,
  )

  it('hands the child neither the API environment nor the host fonts', () => {
    const env = renderEnv()
    expect(Object.keys(env).sort()).toEqual(['PATH', 'SOURCE_DATE_EPOCH'])
    // The secrets the API process holds must not be inherited.
    expect(env).not.toHaveProperty('DATABASE_URL')
    expect(env).not.toHaveProperty('AWS_SECRET_ACCESS_KEY')
    expect(env).not.toHaveProperty('CLOUDFLARE_AI_TOKEN')

    const args = buildArgs('/scratch', '/scratch/out.pdf')
    expect(args).toContain('--ignore-system-fonts')
    expect(args).toContain('--ignore-embedded-fonts')
    // Reads are confined to the scratch directory.
    expect(args[args.indexOf('--root') + 1]).toBe('/scratch')
    // Determinism: a pinned creation date, single-threaded.
    expect(args[args.indexOf('--creation-timestamp') + 1]).toBe('0')
    expect(args[args.indexOf('--jobs') + 1]).toBe('1')
  })

  /**
   * The template is an ASSET, and assets only reach production if `nest-cli.json`
   * is told to copy them. Nothing else in this suite would notice: tests run
   * from `src`, so a missing entry here is invisible until the container starts
   * and every render fails on a file that is not there.
   */
  it('ships the template to dist — the build copies it, not just the fonts', async () => {
    const { readFile } = await import('node:fs/promises')
    const config = JSON.parse(await readFile(join(__dirname, '../../nest-cli.json'), 'utf8')) as {
      compilerOptions: { assets: Array<{ include: string }> }
    }

    const globs = config.compilerOptions.assets.map((asset) => asset.include)
    expect(globs).toContain('assets/typst/**/*.typ')
  })

  it.skipIf(!REAL_SANDBOX)(
    'leaves no scratch directory behind, on success or on failure',
    async () => {
      const { readdir } = await import('node:fs/promises')
      const before = (await readdir(SCRATCH_ROOT)).filter((e) => e.startsWith('crm-resume-')).length

      await service.render(input())
      await service
        .render(input({ templateSource: '#let render(data) = [' }))
        .catch(() => undefined)

      const after = (await readdir(SCRATCH_ROOT)).filter((e) => e.startsWith('crm-resume-')).length
      // The directory holds the whole CV in clear text; it must not survive.
      expect(after).toBe(before)
    },
    120_000,
  )

  /**
   * The leak test above proves nothing survives — it says nothing about WHERE
   * a render's directory lived while it existed, or what it was named. Both
   * are exactly what `RESUME_SCRATCH_ROOT` (this service's private-root
   * injection) and the `'crm-resume-'` prefix promise, and neither one is
   * covered by a test that only ever looks after cleanup already ran. A
   * runner that records `options.cwd` — the directory Typst was actually
   * pointed at — settles both without timing or polling.
   */
  it.skipIf(!REAL_SANDBOX)(
    'gives the child a scratch directory that lives under this service’s own root, named crm-resume-*',
    async () => {
      const { dirname, basename } = await import('node:path')
      let observedCwd = ''
      const spyRunner: TypstRunner = (bin, args, options) => {
        observedCwd = options.cwd
        return createSpawnRunner()(bin, args, options)
      }
      const spied = new ResumeTypstService(spyRunner, SCRATCH_ROOT)

      await spied.render(input())

      expect(dirname(observedCwd)).toBe(SCRATCH_ROOT)
      expect(basename(observedCwd).startsWith('crm-resume-')).toBe(true)
    },
    120_000,
  )
})

describe('removeScratchDir', () => {
  /**
   * `force: true` has exactly one job: a directory that is ALREADY gone by
   * cleanup time (some other sweep, a restart) must not produce a warning —
   * `rm`'s own `force` option is what makes the resulting `ENOENT` silent.
   * Reaching this through a full render would mean deleting the directory
   * the render itself still needs mid-flight, which changes the render's
   * outcome and tests something else — so this calls the extracted cleanup
   * directly, on a directory removed out from under it beforehand.
   */
  it('does not warn when the directory is already gone', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const dir = await mkdtemp(join(SCRATCH_ROOT, 'crm-resume-'))
    await rm(dir, { recursive: true, force: true }) // something else already removed it

    const warn = vi.fn()
    await removeScratchDir(dir, { warn })

    expect(warn).not.toHaveBeenCalled()
  })

  /**
   * The counterpart: a directory that is NOT simply missing (still holds a
   * file) is removed and does not warn either — `force` only changes the
   * missing-path case, it does not make every removal silent.
   */
  it('removes an existing directory without warning', async () => {
    const { mkdtemp, writeFile, stat } = await import('node:fs/promises')
    const dir = await mkdtemp(join(SCRATCH_ROOT, 'crm-resume-'))
    await writeFile(join(dir, 'data.json'), '{}', 'utf8')

    const warn = vi.fn()
    await removeScratchDir(dir, { warn })

    expect(warn).not.toHaveBeenCalled()
    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('warns with the error name and code when the removal fails, never the path', async () => {
    // A null byte makes `rm` reject on any host and user, and its message quotes the path.
    const warn = vi.fn()
    await removeScratchDir('/scratch/crm-resume-SECRET\0', { warn })

    expect(warn.mock.calls).toEqual([
      ['Failed to remove a resume scratch directory: TypeError (ERR_INVALID_ARG_VALUE)'],
    ])
  })
})

it('an unexpected render failure is logged and carried by its name, never its message', async () => {
  const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
  const failing = new ResumeTypstService(
    () => Promise.reject(new RangeError('SECRET-CV-TEXT')),
    SCRATCH_ROOT,
  )

  await expect(failing.render(input())).rejects.toMatchObject({ detail: 'RangeError' })
  expect(error.mock.calls).toEqual([['Resume render failed: RangeError']])
  error.mockRestore()
})

describe('renderPng (Task 14, the vision check copy)', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  it('asks Typst for PNG pages through the same sandbox arguments', () => {
    const png = buildArgs('/scratch', '/scratch/page-{0p}.png', 'png')
    expect(png[png.indexOf('--format') + 1]).toBe('png')
    expect(png.at(-1)).toBe('/scratch/page-{0p}.png')
    expect(png[png.indexOf('--root') + 1]).toBe('/scratch')
    expect(png).toContain('--ignore-system-fonts')
    // The PDF default is unchanged.
    const pdf = buildArgs('/scratch', '/scratch/out.pdf')
    expect(pdf[pdf.indexOf('--format') + 1]).toBe('pdf')
  })

  it.skipIf(!REAL_SANDBOX)(
    'renders the real template to PNG pages',
    async () => {
      const pages = await service.renderPng(input())
      expect(pages.length).toBeGreaterThan(0)
      for (const page of pages) expect(page.subarray(0, 8).equals(PNG)).toBe(true)
    },
    120_000,
  )

  /** A runner that writes the given files into the sandbox instead of running Typst. */
  const writing =
    (files: Record<string, Buffer>, seen: string[][] = []): TypstRunner =>
    async (_bin, args, options) => {
      seen.push(args)
      const { writeFile } = await import('node:fs/promises')
      for (const [name, body] of Object.entries(files)) {
        await writeFile(join(options.cwd, name), body)
      }
      return { code: 0, stderr: '', timedOut: false }
    }

  it.skipIf(!REAL_SANDBOX)(
    'render() asks Typst for out.pdf in PDF format',
    async () => {
      const seen: string[][] = []
      const spy: TypstRunner = (bin, args, options) => {
        seen.push(args)
        return createSpawnRunner()(bin, args, options)
      }
      await new ResumeTypstService(spy, SCRATCH_ROOT).render(input())
      const args = seen[0] ?? []
      expect(args[args.indexOf('--format') + 1]).toBe('pdf')
      expect(args.at(-1)?.endsWith('/out.pdf')).toBe(true)
    },
    120_000,
  )

  it('returns the pages in page order and ignores other files', async () => {
    const seen: string[][] = []
    const page = (n: number) => Buffer.concat([PNG, Buffer.from(`page ${n}`)])
    // Written last page first, so the order cannot come from the write order.
    const numbered = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => 12 - i).map((n) => [
        `page-${String(n).padStart(2, '0')}.png`,
        page(n),
      ]),
    )
    const fake = new ResumeTypstService(
      writing(
        {
          ...numbered,
          'notes.png': page(90),
          'xpage-01.png': page(91),
          'page-01.png.bak': page(92),
        },
        seen,
      ),
      SCRATCH_ROOT,
    )
    const pages = await fake.renderPng(input())
    expect(pages.map((p) => p.subarray(8).toString())).toEqual(
      Array.from({ length: 12 }, (_, i) => `page ${i + 1}`),
    )
    const args = seen[0] ?? []
    expect(args[args.indexOf('--format') + 1]).toBe('png')
    expect(args.at(-1)?.endsWith('page-{0p}.png')).toBe(true)
  })

  it.each([
    ['no pages', {}],
    ['a page that is not a PNG', { 'page-1.png': Buffer.from('%PDF-1.7') }],
    ['one bad page among good ones', { 'page-1.png': PNG, 'page-2.png': Buffer.from('%PDF-1.7') }],
  ])('refuses %s', async (_label, files: Record<string, Buffer>) => {
    const fake = new ResumeTypstService(writing(files), SCRATCH_ROOT)
    const err = await fake.renderPng(input()).then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(ResumeRenderError)
    expect((err as Error).message).toBe('The PNG render finished, but its pages are not PNG files.')
  })

  it.each([
    [
      'a Typst error exit',
      { code: 1, timedOut: false },
      '{"code":"RESUME_RENDER_TEMPLATE_FAILED"}',
    ],
    [
      'a deadline',
      { code: null, timedOut: true },
      '{"code":"RESUME_RENDER_TIMEOUT","params":{"seconds":20}}',
    ],
  ])('stores the code for %s (backlog 443)', async (_label, outcome, stored) => {
    const failing: TypstRunner = async () => ({ ...outcome, stderr: 'error: boom' })
    const err = await new ResumeTypstService(failing, SCRATCH_ROOT).render(input()).then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(ResumeRenderError)
    expect((err as Error).message).toBe(stored)
  })
})

describe('headerContacts', () => {
  it('prints the handle with one @ and an absent contact as an empty string', () => {
    expect(headerContacts({ phone: null, telegram: null })).toEqual({ phone: '', telegram: '' })
    expect(headerContacts({ phone: ' +380 67 000 0000 ', telegram: 'jane_doe' })).toEqual({
      phone: '+380 67 000 0000',
      telegram: '@jane_doe',
    })
    expect(headerContacts({ phone: '', telegram: ' @jane_doe ' }).telegram).toBe('@jane_doe')
  })

  it('keeps only digits and phone punctuation, so the header has no glyph the font lacks', () => {
    expect(headerContacts({ phone: '☎ +380 (67) 123-45-67 📱', telegram: null }).phone).toBe(
      '+380 (67) 123-45-67',
    )
    expect(headerContacts({ phone: 'тел. 067 123 4567', telegram: null }).phone).toBe(
      '067 123 4567',
    )
    expect(headerContacts({ phone: 'call me 🙂', telegram: null }).phone).toBe('')
    expect(headerContacts({ phone: '067 123 4567 /', telegram: null }).phone).toBe('067 123 4567')
    expect(headerContacts({ phone: '--/067   123 4567 ./', telegram: null }).phone).toBe(
      '067 123 4567',
    )
    expect(headerContacts({ phone: '0671234567', telegram: null }).phone).toBe('0671234567')
    expect(headerContacts({ phone: '( )', telegram: null }).phone).toBe('')
    expect(headerContacts({ phone: '067 123✱4567', telegram: null }).phone).toBe('067 1234567')
    expect(headerContacts({ phone: null, telegram: '@jane.doe🙂' }).telegram).toBe('@janedoe')
  })
})
