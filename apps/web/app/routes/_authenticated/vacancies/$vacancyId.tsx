import { useRoutePending } from '@/hooks/use-route-pending'
/**
 * /vacancies/$vacancyId — task-crm-vacancies-ui §4.3. Detail page: header
 * (back link, title, status badge, status/site actions), tag row, tabs
 * («Details» inline-edit form / «Applications» candidate list).
 *
 * §4.3 wants an INLINE edit form here (NOT a Sheet, unlike the list page's
 * «Edit» button) — reuses the SAME `VacancyFormFields` as
 * `VacancySheet` (golden rule #8, no duplicated field JSX).
 *
 * Hooks-order safety: ALL hooks (useForm/useState/useEffect/queries) are
 * called BEFORE the `isLoading`/`vacancy === null` early returns — the
 * loading state flips within a single mount (unlike the `denied` guard,
 * which resolves once at navigation time), so putting a hook after those
 * checks would change hook count across renders of the SAME instance
 * (the exact class of bug from project_ui_perf_pass — Rules-of-Hooks crash
 * caught only by a live Mode B pass, not by unit/CI).
 */
import { useEffect, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useForm } from '@tanstack/react-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { ArrowLeft, ArrowUp, Globe, RotateCcw, Users, X } from 'lucide-react'
import type {
  Vacancy,
  VacancyApplicationStatus,
  VacancyDomain,
  VacancyEmploymentType,
} from '@crm/shared'
import { updateVacancySchema } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { useRoleGuard } from '@/hooks/use-role-guard'
import {
  useDeleteVacancy,
  useUpdateVacancy,
  useVacancy,
  useVacancyApplications,
} from '@/hooks/use-vacancies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { AnimatedTabs } from '@/components/ui/animated-tabs'
import { SegmentedToggle, type SegmentedToggleOption } from '@/components/ui/segmented-toggle'
import { trackFeatureClick } from '@/lib/telemetry'
import { DeleteVacancyButton, VacancyPublishGate } from './components/VacancyCard'
import { CandidateCard } from './components/CandidateCard'
import { VacancyFormFields } from './components/VacancyFormFields'
import {
  APPLICATION_STATUS_LABEL_MESSAGES,
  buildVacancyDto,
  computeVacancySubmitErrors,
  domainDotColor,
  DOMAIN_LABELS,
  EMPLOYMENT_TYPE_LABEL_MESSAGES,
  emptySalaryFormValues,
  emptySeoFormValues,
  emptyTranslationsFormValues,
  getVacancyDeleteGate,
  salaryFormValuesFromVacancy,
  seoFormValuesFromVacancy,
  SENIORITY_LABELS,
  translationsFormValuesFromVacancy,
  VACANCY_STATUS_BADGE,
  VACANCY_STATUS_LABEL_MESSAGES,
  type VacancySalaryFormValues,
  type VacancySeoFormValues,
  type VacancyTranslationFocusRequest,
  type VacancyTranslationsFormValues,
} from './constants'

// §4.3: the landing /careers page lives on a separate Vite app/domain
// (apps/landing, cheekycheese.tech) — no shared route tree with apps/web.
// Same env-override convention as VITE_API_URL (lib/axios.ts). Dot access —
// hotfix (task-telemetry-env-gate): bracket access to `import.meta.env.VITE_*`
// is NOT statically foldable by Vite (was always `undefined` in prod bundles;
// harmless here only by coincidence — the fallback IS the correct prod value).
const LANDING_URL = import.meta.env.VITE_LANDING_URL ?? 'https://cheekycheese.tech'

const detailSearchSchema = z.object({
  tab: z.enum(['details', 'applications']).optional(),
})

export const Route = createFileRoute('/_authenticated/vacancies/$vacancyId')({
  validateSearch: (search) => detailSearchSchema.parse(search),
  component: VacancyDetailPage,
})

type ApplicationsFilter = 'ALL' | VacancyApplicationStatus

/**
 * task-vacancies-form-simplify: `seniority`/`location` are deliberately NOT
 * part of this inline form's values anymore (see `VacancySheet.tsx`'s
 * matching comment) — the PATCH payload built in `onSubmit` below omits
 * them, so `updateVacancySchema` leaves them `undefined` (no-op) and the
 * vacancy's existing seniority/location are never touched by this form.
 *
 * task-vacancy-i18n-jobposting: `translations`/SEO-enrichment fields (C1/C3)
 * ADDED — same shape/helpers as `VacancySheet.tsx` (`../constants`).
 */
interface VacancyFormValues {
  title: string
  slug: string
  descriptionMd: string
  domain: VacancyDomain
  employmentType: VacancyEmploymentType
  translations: VacancyTranslationsFormValues
  skills: VacancySeoFormValues['skills']
  experienceMonths: VacancySeoFormValues['experienceMonths']
  qualifications: VacancySeoFormValues['qualifications']
  responsibilities: VacancySeoFormValues['responsibilities']
  jobBenefits: VacancySeoFormValues['jobBenefits']
  workHours: VacancySeoFormValues['workHours']
  salaryMin: VacancySalaryFormValues['salaryMin']
  salaryMax: VacancySalaryFormValues['salaryMax']
  salaryCurrency: VacancySalaryFormValues['salaryCurrency']
  salaryPeriod: VacancySalaryFormValues['salaryPeriod']
}

function emptyFormValues(): VacancyFormValues {
  return {
    title: '',
    slug: '',
    descriptionMd: '',
    domain: 'AI',
    employmentType: 'FULL_TIME',
    translations: emptyTranslationsFormValues(),
    ...emptySeoFormValues(),
    ...emptySalaryFormValues(),
  }
}

function valuesFromVacancy(vacancy: Vacancy): VacancyFormValues {
  return {
    title: vacancy.title,
    slug: vacancy.slug,
    descriptionMd: vacancy.descriptionMd,
    domain: vacancy.domain,
    employmentType: vacancy.employmentType,
    translations: translationsFormValuesFromVacancy(vacancy),
    ...seoFormValuesFromVacancy(vacancy),
    ...salaryFormValuesFromVacancy(vacancy),
  }
}

function VacancyDetailPage() {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const { denied } = useRoleGuard(['ADMIN', 'HR', 'MANAGER'])
  const { user } = useAuth()
  // deleting an application erases the resume file: the API keeps it ADMIN / HR (manager-role plan PR 3b)
  const canDeleteApplications = user?.role === 'ADMIN' || user?.role === 'HR'
  const { vacancyId } = Route.useParams()
  const search = Route.useSearch()

  const { data: vacancy, isLoading } = useVacancy(vacancyId)
  const applicationsQuery = useVacancyApplications(vacancyId)
  const updateMutation = useUpdateVacancy()
  const deleteMutation = useDeleteVacancy()

  const [activeTab, setActiveTab] = useState<'details' | 'applications'>(
    search.tab === 'applications' ? 'applications' : 'details',
  )
  const [applicationsFilter, setApplicationsFilter] = useState<ApplicationsFilter>('ALL')
  // Never auto-links on the detail page — the vacancy already has a live
  // slug; typing in the title field here must not silently rewrite it.
  const [slugAutoLinked, setSlugAutoLinked] = useState(false)
  // design-review round 1 (PR #422, HIGH-2) — see VacancyTranslationFields'
  // module doc / VacancySheet.tsx's matching comment: forces the translation
  // Tabs to the locale of the first reported error on a failed submit.
  const [translationFocusRequest, setTranslationFocusRequest] =
    useState<VacancyTranslationFocusRequest | null>(null)
  // design-review round 1 (PR #422, HIGH-2) — dot-path → catalog-resolved message
  // from the last failed submit. Deliberately NOT stored in TanStack Form's
  // own field state — see `VacancyTranslationFields`'s module doc for why.
  const [submitFieldErrors, setSubmitFieldErrors] = useState<Record<string, string> | null>(null)

  const form = useForm({
    defaultValues: vacancy ? valuesFromVacancy(vacancy) : emptyFormValues(),
    // design-review round 1 (PR #422, HIGH-2) — same mechanism as
    // VacancySheet.tsx: blocks `onSubmit` below from running when the dto
    // fails schema validation, replacing the old silent
    // `if (!parsed.success) return`. Error display/toast/tab-switch itself
    // happens in `onSubmitInvalid` — see that handler's comment.
    validators: {
      onSubmit: ({ value }) => {
        const dto = buildVacancyDto(value)
        return updateVacancySchema.safeParse(dto).success
          ? null
          : { form: t`Форма містить помилки` }
      },
    },
    // Guaranteed by TanStack Form to run whenever `handleSubmit()` finds the
    // form invalid, regardless of which validator caught it. Sets the plain
    // `submitFieldErrors` state (see `computeVacancySubmitErrors`'s doc in
    // `./constants` for why NOT `formApi.setFieldMeta`), force-switches the
    // tab holding the first error, and fires a fallback toast unconditionally.
    onSubmitInvalid: ({ value }) => {
      const result = computeVacancySubmitErrors(value, updateVacancySchema)
      setSubmitFieldErrors(result?.fields ?? null)
      if (result?.firstTranslationLocale) {
        setTranslationFocusRequest({ locale: result.firstTranslationLocale, nonce: Date.now() })
      }
      toast.error(t`Перевірте поля форми — є помилки`)
    },
    onSubmit: async ({ value }) => {
      if (!vacancy) return
      const dto = buildVacancyDto(value)
      // seniority/location NOT in `dto` → updateVacancySchema leaves them
      // `undefined` → no-op — this form never changes the vacancy's
      // seniority/location, whatever they currently are.
      // `validators.onSubmit` above already gated this call on a successful
      // parse, so `safeParse` here always succeeds — re-run only to get the
      // fully-typed `.data` the mutation needs.
      const parsed = updateVacancySchema.safeParse(dto)
      if (!parsed.success) return
      await updateMutation.mutateAsync({ id: vacancy.id, dto: parsed.data })
    },
  })

  // Re-seed the inline form once the vacancy loads / changes — `useForm`'s
  // `defaultValues` only apply at mount, and on first render `vacancy` is
  // still `undefined` while the query resolves.
  useEffect(() => {
    if (vacancy) {
      form.reset(valuesFromVacancy(vacancy))
    }
    setTranslationFocusRequest(null)
    setSubmitFieldErrors(null)
    // Keyed on vacancy?.id only — re-running on every refetch would clobber in-progress edits.
  }, [vacancy?.id])

  // design-review round 1 (PR #422, HIGH-2) — drop a field's stale
  // `submitFieldErrors` entry the moment the user edits it again.
  const handleFieldEdited = (path: string) => {
    setSubmitFieldErrors((prev) => {
      if (!prev || !(path in prev)) return prev
      const { [path]: _dropped, ...rest } = prev
      return rest
    })
  }

  // Rules of Hooks: moved here — after every hook above — instead of
  // between `useSearch` and the ~11 hooks that follow it (useVacancy/
  // useVacancyApplications/useUpdateVacancy/useDeleteVacancy/useState/
  // useForm/useEffect). `denied` flips false→true mid-mount once
  // `useAuth`'s `isLoading` (inside `useRoleGuard`) resolves to a
  // disallowed role; a guard sitting in the middle of the hook list made
  // that transition change the hook count between renders ("Rendered fewer
  // hooks than expected"). This route is also gated at the layout level
  // (see use-role-guard.ts), so this remains defense-in-depth, not the
  // only guard.
  const { pending, showSkeleton } = useRoutePending(isLoading)

  if (denied) return null

  if (pending && !showSkeleton) return <div className="h-full" aria-busy="true" />

  if (pending) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto space-y-6 px-6 pt-4 pb-6">
        <div className="flex items-center gap-3">
          <Skeleton className="h-8 w-8 rounded-md" />
          <Skeleton className="h-7 w-64" />
        </div>
        <Skeleton className="h-40 rounded-xl" />
      </div>
    )
  }

  if (!vacancy) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-6">
        <div
          className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-24 text-center"
          data-testid="vacancy-not-found"
        >
          <p className="text-sm font-medium">
            <Trans>Вакансію не знайдено</Trans>
          </p>
          <Button asChild size="sm" variant="outline" className="mt-4">
            <Link to="/vacancies">
              <Trans>До всіх вакансій</Trans>
            </Link>
          </Button>
        </div>
      </div>
    )
  }

  const { canDelete, tooltip: deleteTooltip } = getVacancyDeleteGate(vacancy)
  const statusBadge = VACANCY_STATUS_BADGE[vacancy.status]
  const dotColor = domainDotColor(vacancy.domain)

  const applications = applicationsQuery.data ?? []
  const newCount = applications.filter((a) => a.status === 'NEW').length
  const filteredApplications =
    applicationsFilter === 'ALL'
      ? applications
      : applications.filter((a) => a.status === applicationsFilter)

  // task-i18n-stage3c-pr2 (COPY-L-proj-20) — one counter format everywhere:
  // canon «Усі (N)» (parentheses carry over to any language unchanged).
  //
  // fix-round B (COPY-L-2) — NEW was «Нові (N)» (plural adjective) sitting
  // next to VIEWED/REJECTED's singular adjective forms
  // («Переглянутий»/«Відхилений») — mismatched grammatical number in the
  // same row. «Новий (N)» agrees in number (singular) with its neighbours;
  // the mobile variant below is unaffected (its VIEWED/REJECTED are already
  // short NOUNS, not adjectives, so there is no agreement to break).
  const applicationsFilterOptions: ReadonlyArray<SegmentedToggleOption<ApplicationsFilter>> = [
    { value: 'ALL', label: t`Усі (${applications.length})` },
    { value: 'NEW', label: t`Новий (${newCount})` },
    { value: 'VIEWED', label: i18n._(APPLICATION_STATUS_LABEL_MESSAGES.VIEWED) },
    { value: 'REJECTED', label: i18n._(APPLICATION_STATUS_LABEL_MESSAGES.REJECTED) },
  ]

  // Mobile variant (design-fidelity fix, ui-ux-designer Mode D, PR #396 review):
  // at 320px the 4 equal grid columns give each option ~66px — the full
  // «Переглянутий»/«Відхилений» forms don't fit and, with no wrap/truncate on
  // the label span, visually overlap the neighbouring column instead of
  // shrinking. Same fix already applied to the vacancy-list status filter
  // (`filterOptionsMobile` in `../index.tsx`) — mirror that convention here
  // instead of touching the shared `SegmentedToggle` primitive (narrower
  // blast radius for a single-screen fix; see PR #396 fidelity review).
  // task-i18n-stage3c-pr2 (COPY-M-proj-11) — short forms are full words
  // («Відмова»/«Перегляд»), not truncated abbreviations like the old
  // «Откл.»/«Просм.» («Откл.» in particular reads as "toggled off").
  const applicationsFilterOptionsMobile: ReadonlyArray<SegmentedToggleOption<ApplicationsFilter>> =
    [
      { value: 'ALL', label: t`Усі (${applications.length})` },
      { value: 'NEW', label: t`Нові (${newCount})` },
      { value: 'VIEWED', label: t`Перегляд` },
      { value: 'REJECTED', label: t`Відмова` },
    ]

  return (
    <div className="flex-1 min-h-0 overflow-y-auto space-y-5 px-6 pt-4 pb-6">
      {/* ── Header ── */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3 min-w-0">
          <Button
            asChild
            variant="outline"
            size="icon"
            className="h-8 w-8 shrink-0"
            data-testid="back-button"
          >
            <Link to="/vacancies" aria-label={t`Всі вакансії`}>
              <ArrowLeft className="h-4 w-4" />
            </Link>
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold tracking-tight text-pretty">{vacancy.title}</h1>
              <Badge
                variant={statusBadge.variant}
                className={statusBadge.className}
                data-testid="vacancy-detail-status-badge"
              >
                {i18n._(VACANCY_STATUS_LABEL_MESSAGES[vacancy.status])}
              </Badge>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Badge variant="secondary" className="gap-1.5">
                {dotColor && (
                  <span
                    aria-hidden
                    className="h-[6px] w-[6px] rounded-full"
                    style={{ backgroundColor: dotColor }}
                  />
                )}
                {DOMAIN_LABELS[vacancy.domain]}
              </Badge>
              <Badge variant="secondary">{SENIORITY_LABELS[vacancy.seniority]}</Badge>
              <Badge variant="secondary">
                {i18n._(EMPLOYMENT_TYPE_LABEL_MESSAGES[vacancy.employmentType])}
              </Badge>
              <span className="text-xs text-muted-foreground">{vacancy.location}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {(vacancy.status === 'PUBLISHED' || vacancy.status === 'CLOSED') && (
            <Button asChild size="sm" variant="outline">
              <a
                href={`${LANDING_URL}/careers/${vacancy.slug}`}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="vacancy-view-on-site"
              >
                <Globe className="mr-1.5 h-3.5 w-3.5" />
                <Trans>На сайті</Trans>
              </a>
            </Button>
          )}
          {vacancy.status === 'PUBLISHED' && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => updateMutation.mutate({ id: vacancy.id, dto: { status: 'CLOSED' } })}
              disabled={updateMutation.isPending}
              data-testid="vacancy-detail-close"
            >
              <X className="mr-1.5 h-3.5 w-3.5" />
              <Trans>Закрити вакансію</Trans>
            </Button>
          )}
          {vacancy.status === 'CLOSED' && (
            <VacancyPublishGate vacancy={vacancy}>
              {(disabled) => (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    updateMutation.mutate({ id: vacancy.id, dto: { status: 'PUBLISHED' } })
                  }
                  disabled={updateMutation.isPending || disabled}
                  data-testid="vacancy-detail-reopen"
                >
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                  <Trans>Відновити</Trans>
                </Button>
              )}
            </VacancyPublishGate>
          )}
        </div>
      </div>

      <AnimatedTabs
        tabs={[
          { value: 'details', label: t`Деталі` },
          {
            value: 'applications',
            label: vacancy.applicationsCount
              ? t`Відгуки · ${vacancy.applicationsCount}`
              : t`Відгуки`,
          },
        ]}
        value={activeTab}
        onChange={(v) => setActiveTab(v as 'details' | 'applications')}
      />

      {activeTab === 'details' && (
        <div className="flex flex-col gap-[22px] lg:flex-row">
          <Card className="flex-1 lg:min-w-[420px]">
            <CardContent className="p-4 space-y-4">
              <h2 className="text-sm font-semibold">
                <Trans>Загальна інформація</Trans>
              </h2>
              <VacancyFormFields
                form={form}
                slugAutoLinked={slugAutoLinked}
                onSlugAutoLinkedChange={setSlugAutoLinked}
                focusRequest={translationFocusRequest}
                submitFieldErrors={submitFieldErrors}
                onFieldEdited={handleFieldEdited}
              />
              <div className="flex items-center gap-2 pt-2">
                <Button
                  variant="outline"
                  onClick={() => form.reset(valuesFromVacancy(vacancy))}
                  data-testid="vacancy-edit-cancel"
                >
                  <Trans>Скасувати</Trans>
                </Button>
                <Button
                  onClick={() => void form.handleSubmit()}
                  disabled={updateMutation.isPending}
                  data-testid="vacancy-edit-submit"
                >
                  <Trans>Зберегти зміни</Trans>
                </Button>
              </div>
            </CardContent>
          </Card>

          <div className="flex flex-col gap-[22px] lg:w-[308px] lg:shrink-0">
            <Card>
              <CardContent className="p-4 space-y-2">
                <h2 className="text-sm font-semibold">
                  <Trans>Статус</Trans>
                </h2>
                <Badge variant={statusBadge.variant} className={statusBadge.className}>
                  {i18n._(VACANCY_STATUS_LABEL_MESSAGES[vacancy.status])}
                </Badge>
                {vacancy.status === 'DRAFT' && (
                  <VacancyPublishGate vacancy={vacancy}>
                    {(disabled) => (
                      <Button
                        size="sm"
                        className="w-full mt-2"
                        onClick={() =>
                          updateMutation.mutate({ id: vacancy.id, dto: { status: 'PUBLISHED' } })
                        }
                        disabled={updateMutation.isPending || disabled}
                        data-testid="vacancy-detail-publish"
                        data-track="vacancy-publish"
                      >
                        <ArrowUp className="mr-1.5 h-3.5 w-3.5" />
                        <Trans>Опублікувати</Trans>
                      </Button>
                    )}
                  </VacancyPublishGate>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4 space-y-2">
                <h2 className="text-sm font-semibold">
                  <Trans>Статистика</Trans>
                </h2>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Users className="h-3.5 w-3.5" />
                  <span>
                    <Trans>Відгуків: {vacancy.applicationsCount}</Trans>
                  </span>
                  {newCount > 0 && <Badge>{newCount}</Badge>}
                </div>
                <Separator />
                <p className="text-xs text-muted-foreground">
                  <Trans>Створено: {formatDate(vacancy.createdAt, locale, 'long')}</Trans>
                </p>
                <p className="text-xs text-muted-foreground">
                  <Trans>
                    Опубліковано:{' '}
                    {vacancy.publishedAt ? formatDate(vacancy.publishedAt, locale, 'long') : '—'}
                  </Trans>
                </p>
              </CardContent>
            </Card>

            <Card className="border-destructive/30">
              <CardContent className="p-4 space-y-2">
                <h2 className="text-sm font-semibold text-destructive">
                  <Trans>Небезпечна зона</Trans>
                </h2>
                <DeleteVacancyButton
                  vacancy={vacancy}
                  canDelete={canDelete}
                  tooltip={deleteTooltip}
                  onDelete={() => {
                    trackFeatureClick('vacancy-delete')
                    deleteMutation.mutate(vacancy.id)
                  }}
                  isPending={deleteMutation.isPending}
                  variant="full"
                />
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {activeTab === 'applications' && (
        <div className="space-y-4">
          {/* Two variants, swapped by breakpoint — see applicationsFilterOptionsMobile
             comment above for why the labels themselves differ, not just the
             container width (mirrors the vacancy-list filter in ../index.tsx). */}
          <SegmentedToggle<ApplicationsFilter>
            value={applicationsFilter}
            onChange={setApplicationsFilter}
            options={applicationsFilterOptionsMobile}
            ariaLabel={t`Фільтр відгуків за статусом`}
            variant="tabs"
            size="sm"
            layoutId="applications-status-filter-mobile"
            className="w-full sm:hidden"
            testId="applications-status-filter-mobile"
          />
          <SegmentedToggle<ApplicationsFilter>
            value={applicationsFilter}
            onChange={setApplicationsFilter}
            options={applicationsFilterOptions}
            ariaLabel={t`Фільтр відгуків за статусом`}
            variant="tabs"
            size="sm"
            layoutId="applications-status-filter"
            className="hidden w-fit sm:grid"
            testId="applications-status-filter"
          />

          {applicationsQuery.isLoading ? (
            <div className="space-y-3 max-w-[768px]">
              {Array.from({ length: 2 }).map((_, i) => (
                <Skeleton key={i} className="h-32 rounded-xl" />
              ))}
            </div>
          ) : filteredApplications.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-24 text-center"
              data-testid="applications-empty-state"
            >
              <Users className="h-10 w-10 text-muted-foreground/30" />
              <p className="mt-4 text-sm font-medium">
                {applications.length === 0 ? (
                  <Trans>Поки немає відгуків</Trans>
                ) : (
                  <Trans>Немає відгуків із таким статусом</Trans>
                )}
              </p>
              {applications.length === 0 && (
                <p className="mt-1 text-xs text-muted-foreground max-w-md">
                  <Trans>
                    Кандидати з’являться тут, щойно надішлють відгук через розділ «Вакансії» на
                    сайті.
                  </Trans>
                </p>
              )}
              {applications.length === 0 &&
                (vacancy.status === 'PUBLISHED' || vacancy.status === 'CLOSED') && (
                  <Button asChild size="sm" variant="outline" className="mt-4">
                    <a
                      href={`${LANDING_URL}/careers/${vacancy.slug}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <Trans>Переглянути на сайті</Trans>
                    </a>
                  </Button>
                )}
            </div>
          ) : (
            <div className="space-y-4 max-w-[768px]" data-testid="applications-list">
              {filteredApplications.map((application) => (
                <CandidateCard
                  key={application.id}
                  vacancyId={vacancy.id}
                  application={application}
                  canDelete={canDeleteApplications}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
