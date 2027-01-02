import { useRef, useState, type ReactNode } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { Briefcase, Plus } from 'lucide-react'
import { z } from 'zod'
import { vacancyStatusSchema, type Vacancy, type VacancyStatus } from '@crm/shared'
import { FilterChips } from '@/components/recruiting/FilterChips'
import { DiscardQuestion } from '@/components/recruiting/DiscardQuestion'
import {
  isRefusal,
  LoadFailure,
  StaleNotice,
  STATE_BUTTON,
  StateBlock,
} from '@/components/recruiting/ScreenStates'
import { DOCK_ROOM } from '@/components/recruiting/SidePanel'
import { UnansweredWrite } from '@/components/recruiting/UnansweredWrite'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/context/auth'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useFocusRescue } from '@/hooks/use-focus-rescue'
import { useOnline } from '@/hooks/use-online'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useRoutePending } from '@/hooks/use-route-pending'
import { useVacancies } from '@/hooks/use-vacancies'
import { cn } from '@/lib/utils'
import {
  VacanciesDeskTable,
  VacanciesTouchList,
  VacanciesTouchSkeleton,
} from './components/VacancyRows'
import { VacancySheet } from './components/VacancySheet'
import { VACANCIES_TITLE_ID } from './constants'
import { useVacancyActions } from './use-vacancy-actions'
import { NEW_VACANCY, useVacancyWrites } from './use-vacancy-writes'

// No status in the address is all of them, and so is one that does not exist.
const searchSchema = z.object({ status: vacancyStatusSchema.optional().catch(undefined) })

export const Route = createFileRoute('/_authenticated/vacancies/')({
  validateSearch: (search) => searchSchema.parse(search),
  component: VacanciesListPage,
})

type StatusFilter = 'ALL' | VacancyStatus

interface OpenForm {
  /** Its own number for every opening: a late answer of one form never closes the next. */
  opening: number
  vacancy: Vacancy | null
  open: boolean
}

/** The empty view of one status (spec §8): what is not there and what it would be. */
function noneOf(filter: StatusFilter): { title: ReactNode; text: ReactNode } {
  if (filter === 'PUBLISHED') {
    return {
      title: <Trans>Немає опублікованих вакансій</Trans>,
      text: <Trans>Опубліковану вакансію видно на сайті, і на неї надсилають відгуки.</Trans>,
    }
  }
  if (filter === 'DRAFT') {
    return {
      title: <Trans>Немає чернеток</Trans>,
      text: <Trans>Чернетку видно лише в CRM, доки її не опублікують.</Trans>,
    }
  }
  return {
    title: <Trans>Немає закритих вакансій</Trans>,
    text: <Trans>Закрита вакансія зникає із сайту, але зберігає відгуки.</Trans>,
  }
}

/** Keyed by the account: a form of the one who left never meets the one who came. */
export function VacanciesListPage() {
  const { user } = useAuth()
  return <VacanciesScreen key={user?.id} />
}

function VacanciesScreen() {
  const { t } = useLingui()
  const { denied } = useRoleGuard(['ADMIN', 'HR', 'MANAGER'])
  const device = useDeviceClass()
  const online = useOnline()
  const desk = device === 'desktop'
  const page = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  useFocusRescue(page)

  const list = useVacancies()
  const writes = useVacancyWrites()
  const actions = useVacancyActions(writes)
  const filter: StatusFilter = Route.useSearch().status ?? 'ALL'
  const navigate = useNavigate()
  const setFilter = (next: StatusFilter) =>
    void navigate({
      to: '/vacancies',
      search: next === 'ALL' ? {} : { status: next },
      replace: true,
    })
  const [form, setForm] = useState<OpenForm | null>(null)
  const [formDirty, setFormDirty] = useState<boolean>()
  /** What the user asked to open while another form holds unsaved text: null is a new one. */
  const [asked, setAsked] = useState<Vacancy | null>()
  // Another try after a failed first load keeps the failure on the screen, with its button busy.
  const { pending, showSkeleton } = useRoutePending(list.isLoading && list.errorUpdateCount === 0)

  // Rules of Hooks: after every hook. `denied` flips mid-mount once `useAuth` resolves to a
  // disallowed role. The layout route gates this page too; this is defense in depth.
  if (denied) return null

  const vacancies = isRefusal(list.error) ? undefined : list.data
  const matching = (status: StatusFilter) =>
    vacancies?.filter((v) => status === 'ALL' || v.status === status)
  const shown = matching(filter)
  const retry = () => void list.refetch()

  const openId = form?.open ? (form.vacancy?.id ?? NEW_VACANCY) : undefined
  const show = (vacancy: Vacancy | null) =>
    setForm((old) => ({
      // Stryker disable next-line ArithmeticOperator: any number that no opening had before will do
      opening: (old?.opening ?? 0) + 1,
      vacancy,
      open: true,
    }))
  const openForm = (vacancy: Vacancy | null) => {
    if (openId === (vacancy?.id ?? NEW_VACANCY)) return
    if (openId && writes.of(openId).state === 'pending') return
    if (formDirty) setAsked(vacancy)
    else show(vacancy)
  }
  const closeForm = (opening: number) =>
    setForm((old) => (old!.opening === opening ? { ...old!, open: false } : old))

  const count = (status: StatusFilter) => matching(status)?.length ?? null
  const options = [
    { value: 'ALL', label: t`Усі`, count: count('ALL') },
    { value: 'PUBLISHED', label: t`Опубліковані`, count: count('PUBLISHED') },
    { value: 'DRAFT', label: t`Чернетки`, count: count('DRAFT') },
    { value: 'CLOSED', label: t`Закриті`, count: count('CLOSED') },
  ] as const
  const filterLabel = options.find((option) => option.value === filter)!.label

  const rows = { writes, actions, onEdit: openForm }
  const loadingRows = desk ? (
    <VacanciesDeskTable {...rows} vacancies={null} selectedId={undefined} />
  ) : (
    <VacanciesTouchSkeleton />
  )
  const body = pending ? (
    showSkeleton ? (
      loadingRows
    ) : null
  ) : !shown ? (
    <LoadFailure
      title={<Trans>Не вдалося завантажити вакансії</Trans>}
      error={list.error}
      online={online}
      busy={list.isFetching}
      onRetry={retry}
      testId="vacancies-load-failure"
    />
  ) : count('ALL') === 0 ? (
    <StateBlock
      icon={Briefcase}
      testId="vacancies-empty-state"
      title={<Trans>Поки немає вакансій</Trans>}
      text={
        <Trans>
          Створіть першу вакансію, щоб почати приймати відгуки кандидатів. Вона з’явиться на сайті
          після публікації.
        </Trans>
      }
    >
      <Button
        type="button"
        variant="secondary"
        className={STATE_BUTTON}
        onClick={() => openForm(null)}
      >
        <Trans>Створити вакансію</Trans>
      </Button>
    </StateBlock>
  ) : shown.length === 0 ? (
    <StateBlock icon={Briefcase} testId="vacancies-filtered-empty" {...noneOf(filter)}>
      <Button
        type="button"
        variant="secondary"
        className={STATE_BUTTON}
        onClick={() => setFilter('ALL')}
      >
        <Trans>Показати всі</Trans>
      </Button>
    </StateBlock>
  ) : desk ? (
    <VacanciesDeskTable {...rows} vacancies={shown} selectedId={openId} />
  ) : (
    <VacanciesTouchList {...rows} vacancies={shown} />
  )

  // An open form shows the notice of its own vacancy.
  const unanswered = writes.unanswered.filter(({ id }) => id !== openId)
  const notices = (
    <div className="space-y-2 empty:hidden max-lg:px-3 max-lg:pt-2">
      {unanswered.map(({ id, label }) => (
        <UnansweredWrite key={id} writer={writes.of(id)} subject={label} />
      ))}
      {vacancies ? (
        <StaleNotice
          online={online}
          failed={list.isError}
          busy={list.isFetching}
          offlineText={<Trans>Немає з’єднання. Показуємо збережений список.</Trans>}
          onRetry={retry}
        />
      ) : null}
    </div>
  )

  const filters = (
    <FilterChips<StatusFilter>
      label={t`Фільтр вакансій за статусом`}
      options={options}
      value={filter}
      onChange={(next) => {
        // Every view starts from its first row.
        scroller.current!.scrollTop = 0
        setFilter(next)
      }}
      desk={desk}
      testId="vacancies-status-filter"
    />
  )
  const createButton = (
    <Button
      type="button"
      data-testid="vacancy-create-button"
      onClick={() => openForm(null)}
      className="h-11 shrink-0 lg:pointer-fine:h-9"
    >
      <Plus aria-hidden className="size-4" />
      <Trans>Нова вакансія</Trans>
    </Button>
  )
  const title = (
    <h1
      // Takes the focus from the page of a vacancy that was deleted there.
      id={VACANCIES_TITLE_ID}
      tabIndex={-1}
      className="px-4 pt-1 text-[28px] font-bold leading-9 outline-none sm:sr-only"
    >
      <Trans>Вакансії</Trans>
    </h1>
  )

  return (
    <div
      ref={page}
      tabIndex={-1}
      className="flex h-full flex-col outline-none"
      data-testid="vacancies-page"
      aria-busy={pending}
    >
      {/* The result of a filter lies outside the focused control, so it is announced. */}
      <p role="status" className="sr-only">
        {pending
          ? t`Завантаження вакансій`
          : shown
            ? t`${filterLabel}. Показано вакансій: ${shown.length}.`
            : null}
      </p>
      {desk ? (
        <div
          // The shell caps a page at 1152 px without side room; the frames have 24 px until the cap
          // applies.
          className={cn(
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
            'flex min-h-0 flex-1 flex-col gap-3.5 px-[clamp(4px,calc((1152px-100%)*24),24px)] pb-6 pt-5',
            DOCK_ROOM,
          )}
        >
          {title}
          {notices}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {filters}
            {createButton}
          </div>
          <div
            ref={scroller}
            data-testid="vacancies-scroller"
            className="@container min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card [scrollbar-gutter:stable]"
          >
            {body}
          </div>
        </div>
      ) : (
        <div
          ref={scroller}
          data-testid="vacancies-scroller"
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <div className="max-w-[680px] pb-22 sm:pb-4">
            {title}
            {notices}
            {device === 'tablet' ? (
              <div className="flex justify-end px-4 pt-3">{createButton}</div>
            ) : null}
            <div className="pt-3">{filters}</div>
            {body}
          </div>
        </div>
      )}

      {device === 'mobile' ? (
        <button
          type="button"
          data-testid="vacancy-create-button"
          aria-label={t`Нова вакансія`}
          onClick={() => openForm(null)}
          className="fixed bottom-[calc(var(--modal-bottom)+16px)] right-4 z-30 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-95"
        >
          <Plus aria-hidden className="size-6" />
        </button>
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
        open={asked !== undefined}
        onBack={() => setAsked(undefined)}
        onAct={() => {
          show(asked ?? null)
          setAsked(undefined)
        }}
      />
      {actions.dialog}
    </div>
  )
}
