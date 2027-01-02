import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import {
  seniorAvailabilityResponseSchema,
  seniorAvailabilitySchema,
  type SeniorAvailabilityDto,
} from '@crm/shared'
import { useDoublePress } from '@/hooks/use-double-press'
import { Button } from '@/components/ui/button'
import { DatePickerField } from '@/components/ui/date-picker'
import { Label } from '@/components/ui/label'
import { SegmentedToggle } from '@/components/ui/segmented-toggle'
import { Skeleton } from '@/components/ui/skeleton'
import { SectionFailed } from '@/components/user-profile/ProfileStates'
import { RecordSection } from '@/components/user-profile/RecordSection'
import { useSectionSave } from '@/components/user-profile/SectionEditPanel'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { api } from '@/lib/axios'
import { hasNoAnswer, OfflineError } from '@/lib/axios-utils'
import { mayStillRun } from '@/lib/user-writes'
import { NEVER_PARKED } from '@/lib/never-parked'
import { SeniorAvailabilityLabel } from './SeniorAvailabilityLabel'

type Status = SeniorAvailabilityDto['status']

const availabilityKey = (userId: string) => ['senior-availability', userId] as const

/**
 * A senior's availability (vacancy-queue design §5.2), set on the senior's profile: by the senior
 * themself, by an ADMIN, or by a MANAGER for a senior exclusively his (issue #1615 group 2); a
 * MANAGER who only reads the senior gets it read-only (`canEdit` false). The API refuses everyone
 * else. HR reads it on the queue card only.
 */
export function SeniorAvailabilitySection({
  userId,
  canEdit,
}: {
  userId: string
  canEdit: boolean
}) {
  // The form stays open after a save: the second tap of a double one is no second save. It is held
  // here, because a saved value draws the form anew.
  const saves = useDoublePress()
  const query = useQuery({
    queryKey: availabilityKey(userId),
    queryFn: () =>
      api
        .get<unknown>(`/users/${userId}/availability`)
        .then((r) => seniorAvailabilityResponseSchema.parse(r.data)),
  })
  return (
    <RecordSection title={<Trans>Доступність</Trans>} testId="senior-availability-section">
      <div className="space-y-3 rounded-xl border border-border bg-card px-4 py-3 sm:rounded-none sm:border-x-0 sm:border-b-0 sm:bg-transparent sm:px-0">
        {query.isPending && <AvailabilitySkeleton form={canEdit} />}
        {query.data === undefined && query.isError && <SectionFailed query={query} />}
        {query.data !== undefined &&
          (canEdit ? (
            // keyed on the saved value: a fresh save re-seeds the draft instead of an effect
            <AvailabilityForm
              key={JSON.stringify(query.data)}
              userId={userId}
              saved={query.data}
              saves={saves}
            />
          ) : (
            <CurrentAvailability saved={query.data} />
          ))}
      </div>
    </RecordSection>
  )
}

/** As tall as what comes: the value, and the switch, the day and the button of whoever may set it. */
function AvailabilitySkeleton({ form }: { form: boolean }) {
  const { t } = useLingui()
  return (
    <div
      role="status"
      // Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's t() macro must read this descriptor as a literal at compile time; an instrumented literal misses the en entry and the dry run fails before any mutant
      aria-label={t({ message: `Завантаження`, context: `loading data` })}
      data-testid="senior-availability-loading"
      className="space-y-3"
    >
      <Skeleton className="h-[22px] w-40 sm:h-5" />
      {form && (
        <>
          <Skeleton className="h-[54px] w-full lg:h-[46px]" />
          <div className="space-y-1.5">
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-9 w-full" />
          </div>
          <Skeleton className="h-11 w-44 lg:pointer-fine:h-9" />
        </>
      )}
    </div>
  )
}

function AvailabilityForm({
  userId,
  saved,
  saves,
}: {
  userId: string
  saved: SeniorAvailabilityDto | null
  saves: ReturnType<typeof useDoublePress>
}) {
  const { t } = useLingui()
  const qc = useQueryClient()
  const section = useSectionSave()
  const target = `availability ${userId}`
  const isStored = async (sent: SeniorAvailabilityDto) => {
    const { data } = await api.get<unknown>(`/users/${userId}/availability`)
    const now = seniorAvailabilityResponseSchema.parse(data)
    const same = JSON.stringify(now) === JSON.stringify(sent)
    if (!same) void qc.invalidateQueries({ queryKey: availabilityKey(userId) })
    return same
  }
  const put = async (body: SeniorAvailabilityDto) => {
    const { data } = await api.put<unknown>(`/users/${userId}/availability`, body)
    saves.changed()
    qc.setQueryData(availabilityKey(userId), seniorAvailabilitySchema.parse(data))
  }
  const save = useOneAtATime(
    useMutation({
      ...NEVER_PARKED,
      mutationFn: (body: SeniorAvailabilityDto) =>
        section.save({
          target,
          send: () => put(body),
          // The API has no way back to «never set».
          undo:
            saved && JSON.stringify(saved) !== JSON.stringify(body)
              ? { still: () => isStored(body), send: () => put(saved) }
              : undefined,
          saved: msg`Доступність збережено`,
          // Stryker disable next-line ArrayDeclaration: equivalent, a key that no query has
          refresh: [],
        }),
      onError: (error) => {
        if (hasNoAnswer(error)) {
          section.sayUnknown()
          // It may have been saved: show what the server has.
          void qc.invalidateQueries({ queryKey: availabilityKey(userId) })
          return
        }
        toast.error(
          error instanceof OfflineError
            ? error.message
            : t`Не вдалося зберегти доступність. Спробуйте ще раз.`,
        )
      },
    }),
  )
  const form = useForm({
    defaultValues: {
      status: saved?.status ?? ('FREE' as Status),
      day: saved?.status === 'FREE' ? saved.availableFrom : '',
    },
    onSubmit: ({ value }) => {
      const body = toBody(value.status, value.day)
      if (body === null || save.isPending) return
      if (mayStillRun(target)) section.sayUnknown()
      else save.mutate(body)
    },
  })

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (!saves.tooSoon()) void form.handleSubmit()
      }}
    >
      <CurrentAvailability saved={saved} />
      <form.Field name="status">
        {(field) => (
          <SegmentedToggle<Status>
            value={field.state.value}
            onChange={field.handleChange}
            ariaLabel={t`Доступність`}
            testId="senior-availability-status"
            options={[
              // own context: the bare «Вільно» is the resume density option («Relaxed») in English
              {
                value: 'FREE',
                // Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's t() macro must read this descriptor as a literal at compile time; an instrumented literal misses the en entry and the dry run fails before any mutant
                label: t({ message: 'Вільно', context: 'senior availability' }),
                testIdSuffix: 'free',
              },
              { value: 'BUSY', label: t`Зайнято`, testIdSuffix: 'busy' },
            ]}
          />
        )}
      </form.Field>
      <form.Subscribe selector={(st) => st.values.status}>
        {(status) =>
          status === 'FREE' && (
            <form.Field name="day">
              {(field) => (
                <div className="space-y-1.5">
                  <Label htmlFor="senior-availability-from">
                    <Trans>Вільно з</Trans>
                  </Label>
                  <DatePickerField
                    id="senior-availability-from"
                    className="h-11 lg:pointer-fine:h-9"
                    value={field.state.value}
                    onChange={field.handleChange}
                    data-testid="senior-availability-from"
                  />
                </div>
              )}
            </form.Field>
          )
        }
      </form.Subscribe>
      <form.Subscribe selector={(st) => toBody(st.values.status, st.values.day)}>
        {(body) => (
          <Button
            type="submit"
            className="h-11 lg:pointer-fine:h-9"
            disabled={body === null || save.isPending}
            data-testid="senior-availability-save"
          >
            <Trans>Зберегти доступність</Trans>
          </Button>
        )}
      </form.Subscribe>
    </form>
  )
}

function CurrentAvailability({ saved }: { saved: SeniorAvailabilityDto | null }) {
  return (
    <p
      className="text-base leading-[22px] sm:text-[15px] sm:leading-5"
      data-testid="senior-availability-current"
    >
      {saved === null ? (
        <span className="text-muted-foreground">
          <Trans>Не вказано</Trans>
        </span>
      ) : (
        <SeniorAvailabilityLabel availability={saved} className="text-[length:inherit]" />
      )}
    </p>
  )
}

/** The wire body for the draft; FREE without a day cannot be saved. */
function toBody(status: Status, day: string): SeniorAvailabilityDto | null {
  if (status === 'BUSY') return { status }
  return day !== '' ? { status, availableFrom: day } : null
}
