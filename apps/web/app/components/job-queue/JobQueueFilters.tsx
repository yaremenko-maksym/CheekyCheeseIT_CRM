import { useState, type ReactNode } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Check, SlidersHorizontal } from 'lucide-react'
import {
  JOB_QUEUE_SALARY_MIN_MONTHLY_MAX,
  JOB_QUEUE_SENIOR_FILTER_MAX,
  JOB_QUEUE_SENIOR_OPTIONS_MAX,
  jobAvailabilitySchema,
  jobQueueEligibilitySchema,
  jobQueueSalaryStatedSchema,
  jobSourceTypeSchema,
  type JobQueueListQuery,
} from '@crm/shared'
import { SidePanel } from '@/components/recruiting/SidePanel'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { sourceLabel } from './JobQueueRow'
import { formatSalary } from './salary-format'

/** The bounded multi-select filters of the list; tabs carry the submission axis (spec §4.1a). */
export type JobQueueFilterValue = Partial<
  Pick<
    JobQueueListQuery,
    | 'source'
    | 'eligibility'
    | 'availability'
    | 'seniorIds'
    | 'salary'
    | 'salaryCurrency'
    | 'salaryMinMonthly'
  >
>
/** The multi-select groups; the salary currency and minimum are scalars inside the salary group. */
type Group = 'source' | 'eligibility' | 'availability' | 'seniorIds' | 'salary'

type SeniorOption = { id: string; name: string; teamId: string | null; teamName: string | null }
/** The picker's load state: `items` is absent until the first answer, and survives a failed refetch. */
type SeniorPicker = {
  items: ReadonlyArray<SeniorOption> | undefined
  isError: boolean
  onRetry: () => void
}

const ELIGIBILITY_LABEL: Record<'LEAD' | 'TRIAGE', MessageDescriptor> = {
  LEAD: msg`Збіг за стеком`,
  TRIAGE: msg`Потребує розгляду`,
}
const AVAILABILITY_LABEL: Record<'OPEN' | 'UNKNOWN' | 'CLOSED' | 'EXPIRED', MessageDescriptor> = {
  OPEN: msg`Відкрита`,
  UNKNOWN: msg`Невідомо`,
  CLOSED: msg`Закрита`,
  EXPIRED: msg`Прострочена`,
}
// Module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see TxDateField).
const SENIOR_COUNT = msg`{n, plural, one {# сеньйор} few {# сеньйори} many {# сеньйорів} other {# сеньйора}}`
// The summary names the chosen seniors after a prefix (spec §4.1a): one is «Сеньйор:», more «Сеньйори:».
const SENIOR_ONE = msg`Сеньйор: {names}`
const SENIOR_MANY = msg`Сеньйори: {names}`
// The picker's cap note is a plural too, so a changed cap still reads right in uk (backlog 388).
const SENIORS_TRUNCATED = msg`{max, plural, one {Показано першого # сеньйора} few {Показано перших # сеньйорів} many {Показано перших # сеньйорів} other {Показано перших # сеньйора}}`
/** The ADMIN picker's last group: seniors with no live team membership. */
const NO_TEAM = msg`Без команди`
const SALARY_LABEL: Record<'STATED' | 'NOT_STATED', MessageDescriptor> = {
  STATED: msg`Зарплату вказано`,
  NOT_STATED: msg`Без зарплати`,
}
/**
 * shortcut: a fixed list of the currencies the sources state most; the API takes any ISO 4217 code,
 * so grow the list (or derive it from the data) when a recruiter needs another one.
 */
const SALARY_CURRENCIES = ['EUR', 'USD', 'PLN', 'GBP', 'UAH'] as const

/** Salary stated, and nothing else: the only selection a currency or a minimum narrows. */
const statedOnly = (v: JobQueueFilterValue) => v.salary?.length === 1 && v.salary[0] === 'STATED'

/**
 * Drops the salary bounds the API would refuse: a currency or minimum outside "stated only", and a
 * monthly minimum without its currency (there is no exchange rate to compare across currencies).
 */
export function coherentSalary(value: JobQueueFilterValue): JobQueueFilterValue {
  const { salaryCurrency, salaryMinMonthly, ...rest } = value
  if (!statedOnly(rest) || salaryCurrency === undefined) return rest
  return salaryMinMonthly === undefined
    ? { ...rest, salaryCurrency }
    : { ...rest, salaryCurrency, salaryMinMonthly }
}

/** The number of filter groups in use — the badge counts groups, not options (spec §4.1a). */
export function appliedFilterCount(value: JobQueueFilterValue): number {
  return [
    value.source,
    value.eligibility,
    value.availability,
    value.seniorIds,
    value.salary,
  ].filter((g) => g?.length).length
}

/** «Застосовано: DOU, Djinni; Відкрита» + a reset, shown only while a filter group is applied. */
export function JobQueueAppliedFilters({
  value,
  seniors,
  onReset,
}: {
  value: JobQueueFilterValue
  /** Names for the applied seniors; one missing name turns them into a count, never a raw id. */
  seniors?: ReadonlyArray<SeniorOption> | undefined
  onReset: () => void
}) {
  const { i18n } = useLingui()
  const seniorIds = value.seniorIds ?? []
  const seniorNames = seniorIds.flatMap((id) => seniors?.find((s) => s.id === id)?.name || [])
  const named = seniorIds.length === 1 ? SENIOR_ONE : SENIOR_MANY
  const summary = [
    seniorIds.length === 0
      ? []
      : [
          seniorNames.length === seniorIds.length
            ? i18n._(named.id, { names: seniorNames.join(', ') })
            : i18n._(SENIOR_COUNT.id, { n: seniorIds.length }),
        ],
    value.source?.map(sourceLabel),
    value.eligibility?.map((o) => i18n._(ELIGIBILITY_LABEL[o])),
    value.availability?.map((o) => i18n._(AVAILABILITY_LABEL[o])),
    value.salary && [
      ...value.salary.map((o) => i18n._(SALARY_LABEL[o])),
      ...(value.salaryCurrency === undefined
        ? []
        : value.salaryMinMonthly === undefined
          ? [value.salaryCurrency]
          : [
              formatSalary(
                {
                  min: value.salaryMinMonthly,
                  max: null,
                  currency: value.salaryCurrency,
                  period: 'MONTH',
                },
                i18n.locale,
                i18n,
              ),
            ]),
    ],
  ]
    .flatMap((g) => (g?.length ? [g.join(', ')] : []))
    .join('; ')
  if (!summary) return null
  return (
    <div
      data-testid="job-queue-applied"
      className="flex items-baseline justify-between gap-x-3 text-sm text-muted-foreground"
    >
      <p className="min-w-0 flex-1 break-words text-pretty">
        <Trans>Застосовано: {summary}</Trans>
      </p>
      <Button
        variant="link"
        className="h-auto min-h-11 shrink-0 whitespace-nowrap px-0 lg:pointer-fine:min-h-6"
        onClick={onReset}
      >
        <Trans>Скинути фільтри</Trans>
      </Button>
    </div>
  )
}

function toggle(draft: JobQueueFilterValue, group: Group, option: string): JobQueueFilterValue {
  const current: readonly string[] = draft[group] ?? []
  const next = current.includes(option) ? current.filter((v) => v !== option) : [...current, option]
  const { [group]: _dropped, ...rest } = draft
  return next.length === 0 ? rest : { ...rest, [group]: next }
}

/** One value of a multi-select group, as a chip: a real checkbox, so it reads and works as one. */
function CheckChip({
  checked,
  onChange,
  children,
}: {
  checked: boolean
  onChange: () => void
  children: ReactNode
}) {
  return (
    <label className="relative inline-flex min-h-11 max-w-full cursor-pointer items-center rounded-full border border-border bg-surface px-3.5 text-[15px] leading-5 has-[:checked]:border-yellow-muted has-[:checked]:bg-yellow-subtle has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring lg:pointer-fine:min-h-8 lg:pointer-fine:px-3 lg:pointer-fine:text-[13px]">
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        className="absolute inset-0 cursor-pointer appearance-none outline-none"
      />
      {/* the colour alone would be the only cue (SC 1.4.1) */}
      {checked ? <Check aria-hidden="true" className="-ml-1 mr-1.5 size-4 shrink-0" /> : null}
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </label>
  )
}

function CheckRow({
  checked,
  onChange,
  title,
  disabled,
  children,
}: {
  checked: boolean
  onChange: () => void
  title?: string
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-[15px] hover:bg-muted/50 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="size-4 shrink-0 accent-primary"
      />
      <span title={title} className="min-w-0 py-1.5 leading-5 wrap-anywhere">
        {children}
      </span>
    </label>
  )
}

function FilterGroup({
  legend,
  busy,
  children,
}: {
  legend: ReactNode
  busy?: boolean
  children: ReactNode
}) {
  return (
    <fieldset aria-busy={busy ? true : undefined} className="min-w-0">
      <legend className="mb-2 text-[13px] leading-[18px] text-muted-foreground">{legend}</legend>
      {children}
    </fieldset>
  )
}

function ChipGroup({ legend, children }: { legend: ReactNode; children: ReactNode }) {
  return (
    <FilterGroup legend={legend}>
      <div className="flex flex-wrap gap-2">{children}</div>
    </FilterGroup>
  )
}

/**
 * The options by team id, not name (two teams may share a name), in the server's order (team,
 * team-less last, then name): the group order. Every group is non-empty.
 */
function byTeam(items: ReadonlyArray<SeniorOption>): SeniorOption[][] {
  const teams = new Map<string | null, SeniorOption[]>()
  for (const item of items) teams.set(item.teamId, [...(teams.get(item.teamId) ?? []), item])
  return [...teams.values()]
}

/** Rows win over the error: a failed refetch keeps the list the recruiter is already using. */
function SeniorRows({
  picker,
  selected,
  onToggle,
}: {
  picker: SeniorPicker
  selected: readonly string[] | undefined
  onToggle: (id: string) => void
}) {
  const { i18n } = useLingui()
  if (picker.items) {
    if (picker.items.length === 0) {
      return (
        <p className="px-2 py-3 text-sm text-muted-foreground">
          <Trans>Немає сеньйорів</Trans>
        </p>
      )
    }
    const atLimit = (selected?.length ?? 0) >= JOB_QUEUE_SENIOR_FILTER_MAX
    const check = ({ id, name }: SeniorOption) => {
      const checked = selected?.includes(id) ?? false
      return (
        <CheckRow
          key={id}
          checked={checked}
          title={name}
          disabled={atLimit && !checked}
          onChange={() => onToggle(id)}
        >
          {name}
        </CheckRow>
      )
    }
    const teams = byTeam(picker.items)
    const max = JOB_QUEUE_SENIOR_OPTIONS_MAX
    return (
      <>
        {/* One team is a flat list; several (ADMIN, or an HR of several teams) get a heading each. */}
        {teams.length === 1
          ? picker.items.map(check)
          : teams.map((rows) => {
              const { teamId, teamName } = rows[0]!
              const heading = teamName ?? i18n._(NO_TEAM.id)
              return (
                // a uuid never equals the sentinel, so the no-team group keeps its own key
                // Stryker disable next-line StringLiteral: any non-uuid sentinel (even '') keeps the no-team key unique, so the rendered output is identical
                <div key={teamId ?? 'no-team'} role="group" aria-label={heading}>
                  <p
                    aria-hidden
                    className="truncate px-2 pt-2 text-xs font-medium text-muted-foreground"
                  >
                    {heading}
                  </p>
                  {rows.map(check)}
                </div>
              )
            })}
        {picker.items.length >= max && (
          <p
            data-testid="job-queue-filters-seniors-truncated"
            className="px-2 pt-1 text-xs text-muted-foreground"
          >
            {i18n._(SENIORS_TRUNCATED.id, { max })}
          </p>
        )}
      </>
    )
  }
  if (picker.isError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-1 px-2 text-sm">
        <p className="text-pretty text-muted-foreground">
          <Trans>Не вдалося завантажити сеньйорів</Trans>
        </p>
        <Button variant="outline" className="min-h-11" onClick={picker.onRetry}>
          <Trans>Повторити</Trans>
        </Button>
      </div>
    )
  }
  return <Skeleton data-testid="job-queue-filters-seniors-loading" className="h-11 w-full" />
}

/** A monthly minimum and its currency; there only while "salary stated" alone is chosen. */
function SalaryBounds({ draft, onChange }: { draft: Draft; onChange: (next: Draft) => void }) {
  const { t } = useLingui()
  const { value, minText } = draft
  const { salaryCurrency: _currency, salaryMinMonthly: _min, ...rest } = value
  // The URL accepts any ISO code; an unlisted one gets its own option so the select shows it.
  const currencyOptions: readonly string[] =
    value.salaryCurrency === undefined ||
    (SALARY_CURRENCIES as readonly string[]).includes(value.salaryCurrency)
      ? SALARY_CURRENCIES
      : [...SALARY_CURRENCIES, value.salaryCurrency]
  const withMin = (text: string) => {
    const n = Number(text)
    // '' and blanks read as 0, which the lower bound already refuses
    return Number.isInteger(n) && n >= 1 && n <= JOB_QUEUE_SALARY_MIN_MONTHLY_MAX
      ? { salaryMinMonthly: n }
      : {}
  }
  return (
    <div className="-mt-3 grid grid-cols-2 gap-3">
      <label className="flex flex-col gap-1 text-sm">
        <Trans>Валюта</Trans>
        <select
          data-testid="job-queue-filters-salary-currency"
          className="h-12 w-full rounded-[10px] border border-input bg-background px-3 text-base focus:outline-none focus:ring-2 focus:ring-ring"
          // Stryker disable next-line StringLiteral: equivalent, React selects the first option, «Будь-яка», for a value that has none
          value={value.salaryCurrency ?? ''}
          onChange={(e) => {
            const currency = e.target.value
            onChange(
              currency === ''
                ? { value: rest, minText: '' }
                : {
                    value: { ...rest, salaryCurrency: currency, ...withMin(minText) },
                    minText,
                  },
            )
          }}
        >
          <option value="">{t`Будь-яка`}</option>
          {currencyOptions.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm has-[:disabled]:opacity-50">
        <Trans>Мінімум на місяць</Trans>
        <Input
          data-testid="job-queue-filters-salary-min"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          className="h-12 rounded-[10px] text-base tabular-nums"
          disabled={value.salaryCurrency === undefined}
          value={minText}
          onChange={(e) => {
            const text = e.target.value
            onChange({
              value: { ...rest, salaryCurrency: value.salaryCurrency, ...withMin(text) },
              minText: text,
            })
          }}
        />
      </label>
    </div>
  )
}

/** The choice of an open panel. It lives above the panel: another device class remounts the inside. */
interface Draft {
  value: JobQueueFilterValue
  /** The typed minimum, so a half-typed or out-of-range number stays visible instead of snapping away. */
  minText: string
}

const filterOf = (draft: Draft) => coherentSalary(draft.value)

const draftOf = (value: JobQueueFilterValue): Draft => ({
  value,
  minText: String(value.salaryMinMonthly ?? ''),
})

function FilterFields({
  draft,
  seniors,
  onChange,
}: {
  draft: Draft
  seniors?: SeniorPicker | undefined
  onChange: (next: Draft) => void
}) {
  const { i18n } = useLingui()
  const { value } = draft
  const set = (group: Group, option: string) =>
    onChange({ ...draft, value: toggle(value, group, option) })

  const chip = (group: Group, option: string, label: ReactNode) => (
    <CheckChip
      key={option}
      checked={(value[group] as readonly string[] | undefined)?.includes(option) ?? false}
      onChange={() => set(group, option)}
    >
      {label}
    </CheckChip>
  )

  return (
    <div data-testid="job-queue-filters-panel" className="flex min-w-0 flex-col gap-6 pb-2">
      <ChipGroup legend={<Trans>Джерело</Trans>}>
        {jobSourceTypeSchema.options.map((o) => chip('source', o, sourceLabel(o)))}
      </ChipGroup>
      <ChipGroup legend={<Trans>Тип збігу</Trans>}>
        {jobQueueEligibilitySchema.options.map((o) =>
          chip('eligibility', o, i18n._(ELIGIBILITY_LABEL[o])),
        )}
      </ChipGroup>
      <ChipGroup legend={<Trans>Зарплата</Trans>}>
        {jobQueueSalaryStatedSchema.options.map((o) => chip('salary', o, i18n._(SALARY_LABEL[o])))}
      </ChipGroup>
      {statedOnly(value) && <SalaryBounds draft={draft} onChange={onChange} />}
      <ChipGroup legend={<Trans>Статус на джерелі</Trans>}>
        {jobAvailabilitySchema.options.map((o) =>
          chip('availability', o, i18n._(AVAILABILITY_LABEL[o])),
        )}
      </ChipGroup>
      {seniors && (
        <FilterGroup
          legend={<Trans>Підходить сеньйору</Trans>}
          busy={!seniors.items && !seniors.isError}
        >
          <SeniorRows
            picker={seniors}
            selected={value.seniorIds}
            onToggle={(id) => set('seniorIds', id)}
          />
        </FilterGroup>
      )}
    </div>
  )
}

export const TOOL_CHIP =
  // Stryker disable next-line StringLiteral: layout and colour only; the count in the label says that filters apply
  'h-11 shrink-0 gap-2 rounded-full border-border bg-surface px-3.5 text-[15px] font-normal lg:pointer-fine:h-8 lg:pointer-fine:rounded-lg lg:pointer-fine:text-[13px]'
const TOOL_CHIP_ON = 'border-yellow-muted bg-yellow-subtle text-primary'

/** «Фільтри» and its panel: a sheet on a phone, a side panel from 640, docked from 1440. */
export function JobQueueFilters({
  value,
  seniors,
  cardId,
  onOpen,
  onApply,
}: {
  value: JobQueueFilterValue
  seniors?: SeniorPicker | undefined
  /** The open card, which takes the place of the filters. */
  cardId?: string | undefined
  onOpen: () => void
  onApply: (next: JobQueueFilterValue) => void
}) {
  const [open, setOpen] = useState(false)
  // A choice that is not applied yet. It outlives the panel, but not a change of what is applied.
  const [choice, setChoice] = useState<Draft>()
  const appliedKey = JSON.stringify(value)
  const [seenApplied, setSeenApplied] = useState(appliedKey)
  if (seenApplied !== appliedKey) {
    setSeenApplied(appliedKey)
    setChoice(undefined)
  }
  const draft = choice ?? draftOf(value)
  const [seenCard, setSeenCard] = useState(cardId)
  if (seenCard !== cardId) {
    setSeenCard(cardId)
    if (cardId) setOpen(false)
  }
  const applied = appliedFilterCount(value)

  return (
    <>
      <Button
        type="button"
        data-testid="job-queue-filters-button"
        variant="outline"
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(TOOL_CHIP, applied > 0 && TOOL_CHIP_ON)}
        onClick={() => {
          setOpen(!open)
          if (!open) onOpen()
        }}
      >
        <SlidersHorizontal aria-hidden="true" className="size-4" />
        {applied > 0 ? <Trans>Фільтри: {applied}</Trans> : <Trans>Фільтри</Trans>}
      </Button>
      <SidePanel
        open={open}
        docked
        title={<Trans>Фільтри</Trans>}
        description={<Trans>Фільтри черги вакансій</Trans>}
        onClose={() => setOpen(false)}
        footer={
          <div data-testid="job-queue-filters-footer" className="grid w-full grid-cols-2 gap-2">
            <Button
              type="button"
              data-testid="job-queue-filters-clear"
              variant="secondary"
              className="h-11 px-2 lg:pointer-fine:h-9"
              onClick={() => setChoice(draftOf({}))}
            >
              <Trans>Скинути вибір</Trans>
            </Button>
            <Button
              type="button"
              data-testid="job-queue-filters-apply"
              className="h-11 px-2 lg:pointer-fine:h-9"
              onClick={() => {
                onApply(filterOf(draft))
                setOpen(false)
              }}
            >
              <Trans>Застосувати</Trans>
            </Button>
          </div>
        }
      >
        <FilterFields draft={draft} seniors={seniors} onChange={setChoice} />
      </SidePanel>
    </>
  )
}
