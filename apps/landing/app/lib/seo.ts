import type {
  PublicVacancy,
  PublicVacancyDetail,
  VacancyEmploymentType,
  VacancyLocale,
} from '@crm/shared'
import { CONTACT_EMAIL } from '@/content/home'
import { DEFAULT_LOCALE, LOCALES, localizedPath, type Locale } from '@/i18n/locale'

/**
 * task-landing-seo-prerender.md — SEO constants + schema.org JSON-LD builders.
 *
 * Kept as pure functions (no `document`/`window`) so they are usable from
 * BOTH the live SPA (`useDocumentHead` injects the result into
 * `<script type="application/ld+json">`, see `use-document-head.ts`) and
 * plain unit tests (`__tests__/seo.spec.ts`) — no browser environment needed.
 *
 * `SITE_ORIGIN` here is the source of truth. `scripts/prerender.mjs` (plain
 * Node ESM — cannot import this `.ts` module without a build step) carries a
 * copy, and `__tests__/prerender-seo.spec.ts` fails if the two differ.
 */
export const SITE_ORIGIN = 'https://cheekycheese.tech'
export const SITE_NAME = 'CheekyCheeseIT'

/**
 * Absolute canonical/OG URL for a given site-relative pathname (e.g.
 * `/careers`). Always trailing-slash-terminated — matches the router's
 * `trailingSlash: 'always'` (see `router.tsx`) and the directory-per-route
 * layout `scripts/prerender.mjs` writes (`/careers/<slug>` ->
 * `dist/careers/<slug>/index.html`), so the canonical URL is exactly what
 * prod nginx serves as a 200 with no redirect hop in between.
 */
export function canonicalUrl(pathname: string): string {
  const withSlash = pathname.endsWith('/') ? pathname : `${pathname}/`
  return `${SITE_ORIGIN}${withSlash}`
}

export interface HreflangAlternate {
  /** BCP47-ish tag: one of `Locale` (`en`/`uk`/`ru`/`es`/`pt`) or the literal `'x-default'`. */
  hreflang: Locale | 'x-default'
  href: string
}

/**
 * Builds the FULL hreflang cluster (plan §1/§4 A4, task-landing-i18n.md) for
 * a locale-agnostic, root-relative path (e.g. `/`, `/careers`,
 * `/careers/my-slug`) — one `alternate` entry per locale in `LOCALES`, plus
 * `x-default` -> the `en` (default locale) URL.
 *
 * Reciprocal by construction: every locale's own page calls this with the
 * SAME locale-agnostic `path`, so all N locale pages for that logical
 * document emit the identical (N+1)-entry cluster — A ссылается на B, B на
 * A (plan §1's "взаимность обязательна"), verified by
 * `__tests__/seo.spec.ts`'s reciprocity test across every route.
 *
 * `excludeLocales` (plan §3/A10 "непереведённая — оригинал БЕЗ hreflang на
 * неё") drops locales a vacancy has no real translation for — the SAME
 * exclusion set must be passed by every locale's page for that vacancy so
 * the cluster stays reciprocal even with omissions (see
 * `pages/vacancy-detail-page-content.tsx`).
 */
export function buildHreflangAlternates(
  path: string,
  excludeLocales: readonly Locale[] = [],
): HreflangAlternate[] {
  const alternates: HreflangAlternate[] = LOCALES.filter(
    (locale) => !excludeLocales.includes(locale),
  ).map((locale) => ({
    hreflang: locale,
    href: canonicalUrl(localizedPath(locale, path)),
  }))
  // x-default always resolves to the `en` URL (plan §1) — `en` is never
  // realistically in `excludeLocales` (A10's fallback locale IS en, see
  // lib/api.ts), so this is always present.
  alternates.push({
    hreflang: 'x-default',
    href: canonicalUrl(localizedPath(DEFAULT_LOCALE, path)),
  })
  return alternates
}

/**
 * Canonical URL of a vacancy-detail page. A locale the vacancy has no
 * translation for (`excludeLocales`, the same set `buildHreflangAlternates`
 * omits) serves the default-locale fallback content, so it canonicals to the
 * default-locale URL — identical to the hreflang x-default href — instead of
 * being a self-canonical duplicate (GSC "duplicate, Google chose different
 * canonical"). Translated locales stay self-canonical.
 */
export function buildVacancyCanonical(
  locale: Locale,
  path: string,
  excludeLocales: readonly Locale[] = [],
): string {
  return canonicalUrl(
    localizedPath(excludeLocales.includes(locale) ? DEFAULT_LOCALE : locale, path),
  )
}

export interface OrganizationJsonLd {
  '@context': 'https://schema.org'
  '@type': 'Organization'
  name: string
  url: string
  email: string
}

/** `/` — Organization structured data (task §2). */
export function buildOrganizationJsonLd(): OrganizationJsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: SITE_NAME,
    url: SITE_ORIGIN,
    email: CONTACT_EMAIL,
  }
}

export interface WebSiteJsonLd {
  '@context': 'https://schema.org'
  '@type': 'WebSite'
  name: string
  url: string
}

/** `/` — WebSite structured data (task §2). */
export function buildWebSiteJsonLd(): WebSiteJsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    url: SITE_ORIGIN,
  }
}

// -----------------------------------------------------------------------------
// JobPosting (Google Jobs) — owner requirement 2026-07-24: full compliance so
// vacancies actually surface in Google Jobs + rank for title-bearing queries.
// -----------------------------------------------------------------------------

// schema.org/Google's EmploymentType enum uses CONTRACTOR, not CONTRACT — our
// internal enum (packages/shared vacancyEmploymentTypeSchema, used by the
// admin CRM's data-entry UI + already-live prod rows) intentionally stays
// CONTRACT; renaming it is out of this task's apps/landing-only scope and is
// a breaking schema change elsewhere. Map only at this JSON-LD boundary.
const GOOGLE_EMPLOYMENT_TYPE: Record<VacancyEmploymentType, string> = {
  FULL_TIME: 'FULL_TIME',
  PART_TIME: 'PART_TIME',
  CONTRACT: 'CONTRACTOR',
}

const VALID_THROUGH_DAYS = 60

/**
 * `validThrough` = generation time + 60 days, ROLLING — owner decision
 * 2026-07-24: every prerender rebuild recomputes this from `Date.now()` at
 * the moment this function runs, which (when driven by
 * `scripts/prerender.mjs`'s headless snapshot, not a live visitor's
 * browser) IS "prerender generation time" — the snapshot freezes whatever
 * this evaluates to at build time into the static file. A stale
 * `validThrough` that keeps slipping into the past is exactly what makes
 * Google stop showing a listing, so this must be recomputed on every build,
 * not hardcoded once.
 */
function buildValidThrough(): string {
  return new Date(Date.now() + VALID_THROUGH_DAYS * 24 * 60 * 60 * 1000).toISOString()
}

export interface RemoteLocationInfo {
  jobLocationType: 'TELECOMMUTE'
  applicantLocationRequirements: { '@type': 'Country'; name: string }
}

/**
 * Best-effort remote-location parsing for Google Jobs' `jobLocationType` +
 * `applicantLocationRequirements` (owner decision 2026-07-24). Google flags
 * a TELECOMMUTE listing as a Search Console error if
 * `applicantLocationRequirements` is missing, so the two always travel
 * together — https://developers.google.com/search/docs/appearance/structured-data/job-posting.
 *
 * Returns `null` (no jobLocationType at all — correct for a real on-site
 * role, matching Google's guidance that the field is remote-only) unless
 * `location` mentions "remote". Every current vacancy does — CheekyCheeseIT
 * is remote-first by business model — so this is effectively always
 * TELECOMMUTE today; the on-site branch exists for correctness, not because
 * it's exercised by real data yet.
 *
 * "Best-effort" per owner's own framing — this is intentionally simple
 * regex parsing of a free-text admin-entered field, not a geocoder:
 *   - exactly "Remote" (no qualifier)  -> Worldwide (honest: no stated restriction)
 *   - "Remote (Region)"                -> Region, verbatim (owner's own example)
 *   - anything else mentioning remote  -> Country: UA fallback (owner's explicit
 *     instruction for the unparseable case — CheekyCheeseIT is Ukraine-based, so
 *     this is a safe floor, not a guess at an unstated restriction)
 */
export function parseRemoteLocation(location: string): RemoteLocationInfo | null {
  if (!/remote/i.test(location)) return null

  const regionMatch = location.match(/\(([^)]+)\)/)
  const name = regionMatch
    ? regionMatch[1]!.trim()
    : /^remote$/i.test(location.trim())
      ? 'Worldwide'
      : 'UA'

  return {
    jobLocationType: 'TELECOMMUTE',
    applicantLocationRequirements: { '@type': 'Country', name },
  }
}

export interface BaseSalaryJsonLd {
  '@type': 'MonetaryAmount'
  currency: string
  value: {
    '@type': 'QuantitativeValue'
    minValue: number
    maxValue: number
    unitText: string
  }
}

export interface JobPostingJsonLd {
  '@context': 'https://schema.org'
  '@type': 'JobPosting'
  title: string
  description: string
  datePosted: string
  validThrough: string
  employmentType: string
  hiringOrganization: { '@type': 'Organization'; name: string; sameAs: string }
  directApply: true
  identifier: { '@type': 'PropertyValue'; name: string; value: string }
  url: string
  jobLocationType?: 'TELECOMMUTE'
  applicantLocationRequirements?: { '@type': 'Country'; name: string }
  skills?: string
  experienceRequirements?: {
    '@type': 'OccupationalExperienceRequirements'
    monthsOfExperience: number
  }
  qualifications?: string
  responsibilities?: string
  industry?: string
  occupationalCategory?: string
  jobBenefits?: string
  workHours?: string
  baseSalary?: BaseSalaryJsonLd
}

// task-vacancy-salary-range (owner decision 2026-07-31) — Google's spec
// requires an ISO 4217 currency code
// (https://developers.google.com/search/docs/appearance/structured-data/job-posting).
// `USDT` (a stablecoin ticker, one of the app's 4 salary-currency options —
// see packages/shared vacancies.ts `vacancySalaryCurrencySchema`) is NOT an
// ISO 4217 code, so it is mapped to `USD` for THIS machine-readable field
// only — USDT is pegged 1:1 to USD by design, so the real-world value stated
// is identical either way. The page's own VISIBLE salary text (VacancyCard /
// vacancy-detail-page-content) is unaffected — it still shows the vacancy's
// actual selected currency (USDT) unchanged; only this JSON-LD field
// substitutes the ISO-compliant peg.
const JSONLD_SALARY_CURRENCY: Record<string, string> = {
  USDT: 'USD',
  USD: 'USD',
  EUR: 'EUR',
  UAH: 'UAH',
}

/**
 * `null` (never emitted at all — see `buildJobPostingJsonLd`) unless ALL 4
 * salary fields are filled in (AC3: a legacy vacancy without a range must
 * not synthesize a fake/partial one). `salaryMin`/`salaryMax` are the
 * numeric-string DB values (`PublicVacancyDetail['salaryMin']` etc.) —
 * `Number()`-parsed here since JSON-LD wants real numbers, not strings.
 *
 * `== null` (loose) — NOT `=== null` — deliberately: `vacancySalaryFieldsSchema`
 * (`@crm/shared`) is `.nullish()`, so an older/pre-migration API response
 * that omits these keys entirely parses to `undefined`, not `null`. Both are
 * the same "not filled in" state on a READ path (see that schema's own doc
 * for the prod incident this guards against) — treating only `null` as
 * "absent" would let `undefined` fall through to `Number(undefined)` = `NaN`
 * further down, which happens to also degrade safely today but is the wrong
 * signal to depend on.
 */
function buildBaseSalary(vacancy: PublicVacancyDetail): BaseSalaryJsonLd | null {
  const { salaryMin, salaryMax, salaryCurrency, salaryPeriod } = vacancy
  if (salaryMin == null || salaryMax == null || salaryCurrency == null || salaryPeriod == null) {
    return null
  }
  const minValue = Number(salaryMin)
  const maxValue = Number(salaryMax)
  if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) return null
  return {
    '@type': 'MonetaryAmount',
    currency: JSONLD_SALARY_CURRENCY[salaryCurrency] ?? salaryCurrency,
    value: {
      '@type': 'QuantitativeValue',
      minValue,
      maxValue,
      unitText: salaryPeriod,
    },
  }
}

// task-vacancy-i18n-jobposting C3 — `industry` is DERIVED from the
// vacancy's own `domain` (never invented, never a separate admin-entered
// field) — every CheekyCheeseIT opening already carries a domain, so this
// is always present. `OTHER` maps to the closest honest umbrella term for
// an IT outstaffing/outsourcing business.
const INDUSTRY_BY_DOMAIN: Record<PublicVacancyDetail['domain'], string> = {
  AI: 'Artificial Intelligence',
  EDTECH: 'Education Technology',
  ECOMMERCE: 'E-Commerce',
  // task-domains-expansion — spelled out for Google rather than reusing the
  // site's marketing labels: `industry` is read by a crawler, not a visitor,
  // so "iGaming"/"AdTech" become the terms a jobs index actually classifies on.
  FINTECH: 'Financial Technology',
  IGAMING: 'Online Gaming and Gambling',
  ADULT: 'Adult Entertainment',
  SAAS: 'Software as a Service',
  HEALTHTECH: 'Health Technology',
  ADTECH: 'Advertising Technology',
  LOGISTICS: 'Logistics and Supply Chain',
  PROPTECH: 'Real Estate Technology',
  TRAVEL: 'Travel and Hospitality',
  MEDIA: 'Media and Entertainment',
  WEB3: 'Blockchain and Web3',
  HRTECH: 'Human Resources Technology',
  CYBERSEC: 'Cybersecurity',
  OTHER: 'Information Technology',
}

/**
 * O*NET-SOC occupational classification code for Google's `occupationalCategory`
 * (task C3). CheekyCheeseIT exclusively hires software developers across its
 * AI/EdTech/E-Commerce domains (see `docs/business/overview.md`) — `15-1252.00`
 * ("Software Developers") is accurate for every current and reasonably
 * foreseeable posting, so it's a constant here rather than a per-vacancy admin
 * field nobody would ever need to change. https://www.onetonline.org/link/summary/15-1252.00
 */
const OCCUPATIONAL_CATEGORY = '15-1252.00'

/**
 * `/careers/:slug` — JobPosting structured data for Google Jobs (task §2,
 * extended to full compliance 2026-07-24, further enriched by
 * task-vacancy-i18n-jobposting C3). `baseSalary` (task-vacancy-salary-range,
 * owner decision 2026-07-31) is included whenever the vacancy has a filled
 * range — this used to be deliberately omitted "by product design" per an
 * earlier module-doc note in `packages/shared/src/schemas/vacancies.ts`;
 * Google Search Console flagged the omission and was substituting its own
 * market estimate, so the owner reversed that decision. `buildBaseSalary`
 * returns `null` (no key emitted at all, never a fake/partial value) for a
 * legacy vacancy that hasn't been filled in yet (AC3).
 *
 * `descriptionHtml` — the FULL rendered vacancy description as HTML, not
 * the raw Markdown source or a truncated snippet (Google explicitly accepts
 * HTML-formatted descriptions and recommends the complete posting text, not
 * an excerpt). The caller (`routes/careers_.$slug.tsx`, a `.tsx` file with
 * JSX available) computes this via
 * `renderToStaticMarkup(<MarkdownBody markdown={...} />)` — the SAME
 * markdown renderer/plugins that render the visible page, so the JSON-LD
 * description can never drift from what a human sees. `seo.ts` stays a
 * plain `.ts` module (no JSX) on purpose, so this function takes the
 * pre-rendered string rather than doing that conversion itself.
 *
 * C3 enrichment fields (`skills`/`experienceRequirements`/`qualifications`/
 * `responsibilities`/`jobBenefits`/`workHours`) are all OPTIONAL admin-entered
 * data on the vacancy row (`packages/shared` `vacancySeoFieldsSchema`) —
 * each is only emitted when actually present, never invented/empty
 * (task-vacancy-i18n-jobposting: "пустых/выдуманных значений быть не должно").
 * `industry`/`occupationalCategory` are always present (derived/constant, see
 * above) since they carry no risk of being fabricated per-vacancy data.
 *
 * `pageUrl` — the page's own canonical (`buildVacancyCanonical`), so the
 * structured data of a localized page names that page, not the `en` one.
 */
export function buildJobPostingJsonLd(
  vacancy: PublicVacancyDetail,
  descriptionHtml: string,
  pageUrl: string = canonicalUrl(`/careers/${vacancy.slug}`),
): JobPostingJsonLd {
  const remote = parseRemoteLocation(vacancy.location)
  const baseSalary = buildBaseSalary(vacancy)
  return {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: vacancy.title,
    description: descriptionHtml,
    datePosted: vacancy.publishedAt,
    validThrough: buildValidThrough(),
    employmentType: GOOGLE_EMPLOYMENT_TYPE[vacancy.employmentType],
    hiringOrganization: { '@type': 'Organization', name: SITE_NAME, sameAs: SITE_ORIGIN },
    // We accept applications directly through our own form (VacancyApplyForm)
    // with no external redirect — the literal condition Google's docs define
    // `directApply` for.
    directApply: true,
    identifier: { '@type': 'PropertyValue', name: SITE_NAME, value: vacancy.slug },
    url: pageUrl,
    ...(remote ?? {}),
    industry: INDUSTRY_BY_DOMAIN[vacancy.domain],
    occupationalCategory: OCCUPATIONAL_CATEGORY,
    ...(vacancy.skills && vacancy.skills.length > 0 ? { skills: vacancy.skills.join(', ') } : {}),
    ...(vacancy.experienceMonths !== null
      ? {
          experienceRequirements: {
            '@type': 'OccupationalExperienceRequirements',
            monthsOfExperience: vacancy.experienceMonths,
          },
        }
      : {}),
    ...(vacancy.qualifications ? { qualifications: vacancy.qualifications } : {}),
    ...(vacancy.responsibilities ? { responsibilities: vacancy.responsibilities } : {}),
    ...(vacancy.jobBenefits ? { jobBenefits: vacancy.jobBenefits } : {}),
    ...(vacancy.workHours ? { workHours: vacancy.workHours } : {}),
    ...(baseSalary ? { baseSalary } : {}),
  }
}

export interface BreadcrumbListJsonLd {
  '@context': 'https://schema.org'
  '@type': 'BreadcrumbList'
  itemListElement: Array<{ '@type': 'ListItem'; position: number; name: string; item: string }>
}

/**
 * `/careers/:slug` — Home → Careers → <Job Title> (owner decision 2026-07-24).
 * URLs follow the page's locale. `Home` stays English everywhere: the
 * dictionaries have no such label.
 */
export function buildBreadcrumbListJsonLd(
  vacancy: Pick<PublicVacancyDetail, 'title'>,
  {
    locale,
    careersLabel,
    pageUrl,
  }: {
    locale: Locale
    /** `Dictionary['nav']['careers']` of the page. */
    careersLabel: string
    /** The page's own canonical — see `buildJobPostingJsonLd`. */
    pageUrl: string
  },
): BreadcrumbListJsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'Home',
        item: canonicalUrl(localizedPath(locale, '/')),
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: careersLabel,
        item: canonicalUrl(localizedPath(locale, '/careers')),
      },
      { '@type': 'ListItem', position: 3, name: vacancy.title, item: pageUrl },
    ],
  }
}

export interface ItemListJsonLd {
  '@context': 'https://schema.org'
  '@type': 'ItemList'
  itemListElement: Array<{ '@type': 'ListItem'; position: number; url: string; name: string }>
}

/**
 * `/careers` — the live PUBLISHED roles as a schema.org list (owner decision
 * 2026-07-24). Each URL is that vacancy page's canonical for `locale`, so an
 * untranslated vacancy points to its `en` page.
 */
export function buildItemListJsonLd(
  vacancies: PublicVacancy[],
  locale: Locale = DEFAULT_LOCALE,
): ItemListJsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: vacancies.map((vacancy, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      url: buildVacancyCanonical(
        locale,
        `/careers/${vacancy.slug}`,
        vacancy.isFallback ? [locale] : [],
      ),
      name: vacancy.title,
    })),
  }
}

// -----------------------------------------------------------------------------
// FAQPage (task-vacancy-i18n-jobposting C6) — 4 questions about the hiring
// process, on `/careers/:slug` (rich-snippet eligible). Localized to all 5
// site locales (owner scope-change 2026-07-25) — content authored here
// (same convention as Block A's landing copy: written in-house, flagged for
// owner proofreading before it ships, NOT a machine translation).
// -----------------------------------------------------------------------------

interface FaqEntry {
  q: string
  a: string
}

const FAQ_ENTRIES: Record<VacancyLocale, FaqEntry[]> = {
  en: [
    {
      q: 'What does the hiring process look like?',
      a: 'Submit your application with your resume through the form on this page. Our team reviews every application and reaches out directly to candidates who are a good fit for the role.',
    },
    {
      q: 'What happens after I submit my application?',
      a: "Your application and resume go straight to our hiring team. If your profile matches the role, we'll contact you by email or Telegram to schedule an interview.",
    },
    {
      q: 'Do I need to be located in a specific country to apply?',
      a: "Most of our roles are remote-first — check the role's location note for any regional requirement. We're an outstaffing/outsourcing partner working across AI, EdTech and E-Commerce.",
    },
    {
      q: 'Can I apply to more than one open role?',
      a: 'Yes — submit a separate application for each role you are interested in.',
    },
  ],
  uk: [
    {
      q: 'Як виглядає процес найму?',
      a: 'Надішліть відгук із резюме через форму на цій сторінці. Наша команда розглядає кожен відгук і звʼязується напряму з кандидатами, які підходять на цю вакансію.',
    },
    {
      q: 'Що відбувається після надсилання відгуку?',
      a: 'Ваш відгук і резюме одразу потрапляють до команди найму. Якщо ваш профіль підходить, ми звʼяжемося поштою або в Telegram, щоб призначити співбесіду.',
    },
    {
      q: 'Чи обовʼязково перебувати в певній країні, щоб податися?',
      a: 'Більшість наших вакансій — full-remote; регіональні вимоги (якщо є) вказані в описі вакансії. Ми — outstaffing/outsourcing-партнер у напрямках AI, EdTech і E-Commerce.',
    },
    {
      q: 'Чи можна податися на кілька вакансій одразу?',
      a: 'Так — надішліть окремий відгук на кожну вакансію, яка вас цікавить.',
    },
  ],
  ru: [
    {
      q: 'Как выглядит процесс найма?',
      a: 'Отправьте отклик с резюме через форму на этой странице. Наша команда рассматривает каждый отклик и связывается напрямую с кандидатами, которые подходят на вакансию.',
    },
    {
      q: 'Что происходит после отправки отклика?',
      a: 'Ваш отклик и резюме сразу попадают к команде найма. Если ваш профиль подходит, мы свяжемся по почте или в Telegram, чтобы назначить собеседование.',
    },
    {
      q: 'Обязательно ли находиться в определённой стране, чтобы податься?',
      a: 'Большинство наших вакансий — full-remote; региональные требования (если есть) указаны в описании вакансии. Мы — outstaffing/outsourcing-партнёр в направлениях AI, EdTech и E-Commerce.',
    },
    {
      q: 'Можно ли откликнуться на несколько вакансий сразу?',
      a: 'Да — отправьте отдельный отклик на каждую интересующую вас вакансию.',
    },
  ],
  es: [
    {
      q: '¿Cómo es el proceso de contratación?',
      a: 'Envía tu postulación con tu currículum a través del formulario de esta página. Nuestro equipo revisa cada postulación y contacta directamente a quienes encajan con el puesto.',
    },
    {
      q: '¿Qué ocurre después de enviar mi postulación?',
      a: 'Tu postulación y currículum llegan directamente a nuestro equipo de selección. Si tu perfil encaja, te contactaremos por correo o Telegram para programar una entrevista.',
    },
    {
      q: '¿Necesito estar en un país concreto para aplicar?',
      a: 'La mayoría de nuestros puestos son remotos; cualquier requisito regional se indica en la descripción del puesto. Somos un partner de outstaffing/outsourcing en AI, EdTech y E-Commerce.',
    },
    {
      q: '¿Puedo postularme a más de una vacante?',
      a: 'Sí — envía una postulación independiente por cada vacante que te interese.',
    },
  ],
  pt: [
    {
      q: 'Como é o processo de contratação?',
      a: 'Envie sua candidatura com o currículo pelo formulário desta página. Nossa equipe analisa cada candidatura e entra em contato diretamente com quem se encaixa na vaga.',
    },
    {
      q: 'O que acontece depois de eu enviar minha candidatura?',
      a: 'Sua candidatura e currículo vão direto para a equipe de recrutamento. Se o seu perfil combinar com a vaga, entraremos em contato por e-mail ou Telegram para agendar uma entrevista.',
    },
    {
      q: 'Preciso estar em um país específico para me candidatar?',
      a: 'A maioria das nossas vagas é remota; qualquer exigência regional é indicada na descrição da vaga. Somos uma parceira de outstaffing/outsourcing em AI, EdTech e E-Commerce.',
    },
    {
      q: 'Posso me candidatar a mais de uma vaga?',
      a: 'Sim — envie uma candidatura separada para cada vaga do seu interesse.',
    },
  ],
}

export interface FAQPageJsonLd {
  '@context': 'https://schema.org'
  '@type': 'FAQPage'
  mainEntity: Array<{
    '@type': 'Question'
    name: string
    acceptedAnswer: { '@type': 'Answer'; text: string }
  }>
}

/**
 * `/careers/:slug` — FAQPage structured data (task C6). `locale` defaults to
 * `en` (site default). Content is generic to the hiring process (not
 * vacancy-specific) — same 4 questions on every posting, localized.
 */
export function buildFAQPageJsonLd(locale: VacancyLocale = 'en'): FAQPageJsonLd {
  const entries = FAQ_ENTRIES[locale]
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: entries.map(({ q, a }) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  }
}

// -----------------------------------------------------------------------------
// Markdown -> plain-text meta description (owner decision 2026-07-24: real
// content instead of a synthesized sentence, for title-bearing search queries).
// -----------------------------------------------------------------------------

/**
 * Deliberately simple regex-based Markdown stripping (no new dependency —
 * version-pins.md — and not meant to be a full CommonMark parser). Good
 * enough to turn a vacancy's real description into readable plain-text
 * search-snippet copy instead of hand-synthesized boilerplate.
 */
export function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ') // fenced code blocks
    .replace(/`([^`]+)`/g, '$1') // inline code
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [text](url) -> text
    .replace(/^#{1,6}\s+/gm, '') // headings
    .replace(/^\s*[-*+]\s+/gm, '') // bullet markers
    .replace(/^\s*\d+\.\s+/gm, '') // numbered-list markers
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1') // bold/italic/strikethrough
    .replace(/\s+/g, ' ')
    .trim()
}

const META_DESCRIPTION_MAX_LENGTH = 155

/** Truncates on a word boundary + adds an ellipsis, never mid-word. */
export function truncateForMetaDescription(
  text: string,
  maxLength: number = META_DESCRIPTION_MAX_LENGTH,
): string {
  if (text.length <= maxLength) return text
  const truncated = text.slice(0, maxLength)
  const lastSpace = truncated.lastIndexOf(' ')
  const clipped = lastSpace > maxLength * 0.6 ? truncated.slice(0, lastSpace) : truncated
  return `${clipped.trimEnd()}…`
}
