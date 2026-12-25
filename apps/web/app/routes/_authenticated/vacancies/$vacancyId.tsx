import { useEffect, useRef, useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { SearchX } from 'lucide-react'
import { z } from 'zod'
import type { Vacancy, VacancyApplication } from '@crm/shared'
import { DiscardQuestion } from '@/components/recruiting/DiscardQuestion'
import {
  isRefusal,
  LoadFailure,
  StaleNotice,
  STATE_BUTTON,
  StateBlock,
} from '@/components/recruiting/ScreenStates'
import { UnansweredWrite } from '@/components/recruiting/UnansweredWrite'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAuth } from '@/context/auth'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useFocusRescue } from '@/hooks/use-focus-rescue'
import { useOnline } from '@/hooks/use-online'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useRoutePending } from '@/hooks/use-route-pending'
import { useVacancy, useVacancyApplications } from '@/hooks/use-vacancies'
import { ApplicationPanel } from './components/ApplicationPanel'
import {
  ApplicationsSkeleton,
  ApplicationsTab,
  type ApplicationsFilter,
} from './components/ApplicationsTab'
import { VacancyHead } from './components/VacancyHead'
import { VacancyReadView } from './components/VacancyReadView'
import { VacancySheet } from './components/VacancySheet'
import { vacancySiteUrl } from './constants'
import { useApplicationActions, type ApplicationActions } from './use-application-actions'
import { useVacancyActions } from './use-vacancy-actions'
import { useVacancyWrites } from './use-vacancy-writes'

const detailSearchSchema = z.object({
  tab: z.enum(['details', 'applications']).optional().catch(undefined),
})

export const Route = createFileRoute('/_authenticated/vacancies/$vacancyId')({
  validateSearch: (search) => detailSearchSchema.parse(search),
  component: VacancyDetailPage,
  // Another vacancy is another page: its open form and application close.
  remountDeps: ({ params }) => params,
})

type VacancyTab = 'details' | 'applications'

/**
 * The shell caps a page at 1152 px without side room; the frames have 24 px until the cap applies.
 * The docked panel takes 480 px at the window's edge; a wide window has part of it free already.
 */
const PAGE =
  // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
  'flex max-w-[680px] flex-col gap-3.5 pb-22 pt-3 sm:pb-6 lg:min-h-0 lg:max-w-none lg:flex-1 lg:px-[clamp(4px,calc((1152px-100%)*24),24px)] lg:pt-5 data-beside:min-[1440px]:pr-[max(24px,calc(480px-max(0px,(100vw-1400px)/2)))]'
const TAB =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'h-11 gap-2 rounded-[9px] px-3.5 text-[15px] data-[state=active]:bg-accent data-[state=active]:shadow-none lg:pointer-fine:h-8 lg:text-sm'

/** Keyed by the account: a form or an application of the one who left never meets the one who came. */
function VacancyDetailPage() {
  const { user } = useAuth()
  return <VacancyScreen key={user?.id} />
}

/** The paddings and the heights of the loaded page, so nothing moves when it arrives. */
function PageSkeleton({
  tab,
  desk,
  actions,
}: {
  tab: VacancyTab
  desk: boolean
  actions: ApplicationActions
}) {
  return (
    <div data-testid="vacancy-detail-skeleton" className={PAGE}>
      <h1 className="sr-only">
        <Trans>Вакансія</Trans>
      </h1>
      <div className="space-y-3 px-4 lg:px-0">
        <div>
          <Skeleton className="my-1 h-5 w-72 max-w-full" />
          <Skeleton className="mt-2 h-4 w-56 max-w-full" />
          <Skeleton className="mt-3.5 h-11 w-full rounded-lg sm:w-72 lg:pointer-fine:h-9" />
        </div>
        <Skeleton className="h-13 w-full rounded-xl lg:w-60 lg:pointer-fine:h-10" />
      </div>
      {tab === 'applications' ? (
        <ApplicationsSkeleton desk={desk} actions={actions} />
      ) : (
        <div className="px-4 lg:px-0">
          <Skeleton className="h-64 w-full max-w-[760px] rounded-xl" />
        </div>
      )}
    </div>
  )
}

function VacancyScreen() {
  const { t } = useLingui()
  const { denied } = useRoleGuard(['ADMIN', 'HR', 'MANAGER'])
  const { user } = useAuth()
  // Deleting an application erases the resume file: the API keeps it for ADMIN and HR.
  const canDeleteApplications = user?.role === 'ADMIN' || user?.role === 'HR'
  const { vacancyId } = Route.useParams()
  const tab: VacancyTab = Route.useSearch().tab ?? 'details'
  const navigate = useNavigate()
  const device = useDeviceClass()
  const desk = device === 'desktop'
  const page = useRef<HTMLDivElement>(null)
  useFocusRescue(page)
  const online = useOnline()

  const detail = useVacancy(vacancyId)
  const applications = useVacancyApplications(vacancyId)
  const writes = useVacancyWrites()
  const [deleted, setDeleted] = useState(false)
  const [form, setForm] = useState<{ opening: number; vacancy: Vacancy; open: boolean } | null>(
    null,
  )
  const [formDirty, setFormDirty] = useState<boolean>()
  const [panel, setPanel] = useState<VacancyApplication | null>(null)
  const [panelShown, setPanelShown] = useState<boolean>()
  /** The application asked for while the form holds unsaved text. */
  const [asked, setAsked] = useState<VacancyApplication | null>(null)
  const [filter, setFilter] = useState<ApplicationsFilter>('ALL')

  const actions = useVacancyActions(writes, () => {
    // The text of a form about a deleted vacancy has nowhere to go, so nothing asks about it.
    setForm(null)
    setDeleted(true)
  })
  const applicationActions = useApplicationActions(vacancyId)
  // Another try after a failed first load keeps the failure on the screen, with its button busy.
  const { pending, showSkeleton } = useRoutePending(
    detail.isLoading && detail.errorUpdateCount === 0,
  )

  // After the render that dropped the form and its guard.
  useEffect(() => {
    if (deleted) void navigate({ to: '/vacancies' })
  }, [deleted, navigate])

  // Rules of Hooks: after every hook. `denied` flips mid-mount once `useAuth` resolves to a
  // disallowed role. The layout route gates this page too; this is defense in depth.
  if (denied) return null

  const vacancy = isRefusal(detail.error) ? undefined : detail.data
  const writer = writes.of(vacancyId)

  // The panel shows the application as the list has it now; one that is gone closes the panel.
  const known = isRefusal(applications.error) ? undefined : applications.data
  const live = known?.find((a) => a.id === panel?.id)
  const panelOpen = Boolean(panelShown && live && tab === 'applications')
  const closePanel = () => setPanelShown(false)
  // A late answer of one form never closes the next.
  const closeForm = (opening: number) =>
    setForm((old) => (old?.opening === opening ? { ...old, open: false } : old))

  const openForm = (subject: Vacancy) => {
    if (form?.open) return
    closePanel()
    setForm((old) => ({
      // Stryker disable next-line ArithmeticOperator: any number that no opening had before will do
      opening: (old?.opening ?? 0) + 1,
      vacancy: subject,
      open: true,
    }))
  }
  const showApplication = (application: VacancyApplication) => {
    if (form) closeForm(form.opening)
    setPanel(application)
    setPanelShown(true)
  }
  const openApplication = (application: VacancyApplication) => {
    if (form?.open && writer.state === 'pending') return
    if (form?.open && formDirty) setAsked(application)
    else showApplication(application)
  }

  const retry = () => {
    void detail.refetch()
    void applications.refetch()
  }
  const isStale = detail.isError || (applications.isError && known !== undefined)
  const unanswered = applicationActions.unanswered.filter(
    ({ id }) => !(panelOpen && id === live!.id),
  )

  const screen = (subject: Vacancy) => {
    const tabs = [
      { value: 'details', label: t`Деталі`, count: null },
      { value: 'applications', label: t`Відгуки`, count: subject.applicationsCount },
    ] as const
    return (
      <Tabs
        value={tab}
        onValueChange={(next) => {
          closePanel()
          void navigate({
            to: '/vacancies/$vacancyId',
            params: { vacancyId },
            search: next === 'applications' ? { tab: next } : {},
            replace: true,
          })
        }}
        data-testid="vacancy-detail"
        data-beside={panelOpen || form?.open || undefined}
        className={PAGE}
      >
        <div className="space-y-3 px-4 lg:px-0">
          <StaleNotice
            online={online}
            failed={isStale}
            busy={detail.isFetching || applications.isFetching}
            offlineText={<Trans>Немає з’єднання. Показуємо збережені дані.</Trans>}
            onRetry={retry}
          />
          {/* An open form says it itself. */}
          {form?.open ? null : <UnansweredWrite writer={writer} />}
          {unanswered.map(({ id, label }) => (
            <UnansweredWrite key={id} writer={applicationActions.of(id)} subject={label} />
          ))}
          <VacancyHead
            vacancy={subject}
            device={device}
            writer={writer}
            actions={actions}
            onEdit={() => openForm(subject)}
          />
          <TabsList
            aria-label={t`Розділи вакансії`}
            className="grid h-auto w-full grid-cols-2 gap-1 rounded-xl border border-border bg-surface p-[3px] lg:inline-flex lg:w-fit"
          >
            {tabs.map(({ value, label, count }) => (
              <TabsTrigger
                key={value}
                value={value}
                data-testid={`vacancy-tab-${value}`}
                className={TAB}
              >
                {label}
                <span className="tabular-nums text-muted-foreground empty:hidden">{count}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="details" className="px-4 lg:min-h-0 lg:overflow-y-auto lg:px-0">
          <div className="max-w-[760px]">
            <VacancyReadView
              vacancy={subject}
              blocked={writer.blocked}
              onDelete={() => actions.remove(subject)}
            />
          </div>
        </TabsContent>
        <TabsContent value="applications" className="flex min-h-0 flex-col">
          <ApplicationsTab
            query={applications}
            desk={desk}
            online={online}
            filter={filter}
            onFilterChange={setFilter}
            actions={applicationActions}
            canDelete={canDeleteApplications}
            siteUrl={vacancySiteUrl(subject)}
            selectedId={panelOpen ? live!.id : undefined}
            onOpen={openApplication}
          />
        </TabsContent>
      </Tabs>
    )
  }

  const body = pending ? (
    showSkeleton ? (
      <PageSkeleton tab={tab} desk={desk} actions={applicationActions} />
    ) : null
  ) : vacancy ? (
    screen(vacancy)
  ) : deleted ? null : vacancy === null ? (
    <StateBlock
      icon={SearchX}
      heading="h1"
      testId="vacancy-not-found"
      title={<Trans>Вакансію не знайдено</Trans>}
      text={<Trans>Її видалили, або посилання неправильне.</Trans>}
    >
      <Button asChild variant="secondary" className={STATE_BUTTON}>
        <Link to="/vacancies">
          <Trans>До всіх вакансій</Trans>
        </Link>
      </Button>
    </StateBlock>
  ) : (
    <LoadFailure
      heading="h1"
      title={<Trans>Не вдалося завантажити вакансію</Trans>}
      error={detail.error}
      online={online}
      busy={detail.isFetching}
      onRetry={retry}
      testId="vacancy-load-failure"
    />
  )

  const application = live ?? panel
  return (
    <div
      ref={page}
      tabIndex={-1}
      className="h-full min-h-0 overflow-y-auto outline-none lg:flex lg:flex-col lg:overflow-visible"
      data-testid="vacancy-page"
      aria-busy={pending}
    >
      {pending ? (
        <p role="status" className="sr-only">
          <Trans>Завантаження вакансії</Trans>
        </p>
      ) : null}
      {body}
      {application ? (
        <ApplicationPanel
          vacancyId={vacancyId}
          application={application}
          open={panelOpen}
          canDelete={canDeleteApplications}
          actions={applicationActions}
          onClose={closePanel}
        />
      ) : null}
      {form ? (
        <VacancySheet
          key={form.opening}
          vacancy={form.vacancy}
          open={form.open}
          writes={writes}
          onClose={() => closeForm(form.opening)}
          onDirtyChange={setFormDirty}
        />
      ) : null}
      <DiscardQuestion
        open={asked !== null}
        onBack={() => setAsked(null)}
        onAct={() => {
          showApplication(asked!)
          setAsked(null)
        }}
      />
      {actions.dialog}
      {applicationActions.dialog}
    </div>
  )
}
