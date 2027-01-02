import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { formatDate, formatMoney } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { financeApi } from '../../../api'
import { statusLabelMessage } from '../../../constants'

/**
 * SR-795-M-1 / owner decision D-3, second half. Several salary parts per
 * employee and month are legal by design, so the server cannot refuse the
 * second one — which is exactly why the operator has to see the first. The
 * measured defect: an operator who hit the idempotency conflict and reopened
 * this dialog (which mints a fresh key) produced a second and then a third row,
 * never once being shown that the month already carried a salary.
 *
 * Deliberately NOT a warning or a blocker: on a month that already has a part,
 * adding another is a normal thing to do. This states what is there and leaves
 * the judgement with the operator.
 */
export function ExistingSalaryParts({
  receiverId,
  salaryMonth,
}: {
  receiverId: string
  salaryMonth: string
}) {
  const { i18n } = useLingui()
  const locale = useLocale()
  const enabled = receiverId !== '' && /^\d{4}-(0[1-9]|1[0-2])$/.test(salaryMonth)
  const { data } = useQuery({
    queryKey: ['finance', 'salary-parts', receiverId, salaryMonth],
    queryFn: () => financeApi.getSalaryParts(receiverId, salaryMonth),
    enabled,
    // The answer is only interesting while the dialog is open, and a part the
    // operator adds has to show up in the list if they come back for a second.
    staleTime: 0,
  })

  // One guard, not three conditions. A disabled query and an in-flight one both
  // leave `data` undefined, so `!enabled` and `isLoading` were each already
  // answered by the empty list below — the mutation gate found both arms
  // unobservable, which is what "redundant" means when it is measured rather
  // than argued. Removed rather than suppressed: a condition no test can break
  // is a condition that is not doing anything.
  const parts = data?.parts ?? []
  if (parts.length === 0) return null

  return (
    <div
      className="space-y-2 rounded-lg border border-amber-500/40 p-4"
      data-testid="create-transaction-existing-salary-parts"
    >
      {/* COPY-M-1: the heading NAMES the state — these are parts already on
          record — rather than only counting rows, because the panel's purpose
          is to warn against re-recording one. COPY-H-1: the count noun uses the
          Lingui `Plural` macro with uk one/few/many forms; the old 1-vs-else
          branch rendered "5 частини" / "21 частини", both ungrammatical. */}
      <p
        className="text-[13px] font-medium text-amber-400"
        data-testid="create-transaction-existing-salary-parts-heading"
      >
        <Trans>
          Вже внесено за цей місяць:{' '}
          <Plural
            value={parts.length}
            one="# частина зарплати"
            few="# частини зарплати"
            many="# частин зарплати"
            other="# частини зарплати"
          />
        </Trans>
      </p>
      {/* QA-LOW-1: `space-y-0.5` left only 2px between rows, so at 320px — where
          every row wraps to two lines — a row's second line sat as close to the
          NEXT row's first line as to its own, and you had to pair them by eye.
          On a panel whose job is recognising WHICH part you already recorded,
          that is the row-level form of the same ambiguity the separators fix.
          Vertical spacing cannot create horizontal overflow, so QA's
          no-overflow finding is unaffected by this. */}
      <ul className="space-y-1.5">
        {parts.map((part) => (
          <li
            key={part.id}
            className="grid grid-cols-[4.5rem_1fr_auto] items-baseline gap-x-3 text-[13px] text-muted-foreground"
            data-testid="create-transaction-existing-salary-part"
          >
            {/* QA-LOW-2: the business date lets an operator RECOGNISE a part already recorded.
                COPY-M-3: each value has its own column, and a screen reader hears a comma between
                them, so no two of them can be read as one. */}
            <span className="tabular-nums">
              {part.txDate && (
                <>
                  {formatDate(part.txDate, locale)}
                  <Comma />
                </>
              )}
            </span>
            <span>
              {/* COPY-M-4: a finite verb, so the origin does not read as part of the status.
                  A NULL origin is a row written before the column existed; every
                  predicate on the server reads it as automatic. */}
              <span className="block">
                {part.salaryOrigin === 'MANUAL' ? (
                  <Trans>Внесено вручну</Trans>
                ) : (
                  <Trans>Внесено автоматично</Trans>
                )}
                <Comma />
              </span>
              {/* The wording of the finance table, so the two cannot drift. */}
              <span className="block">
                {i18n._(statusLabelMessage(part.status, 'SALARY'))}
                <Comma />
              </span>
            </span>
            <span className="whitespace-nowrap font-medium tabular-nums text-foreground">
              {formatMoney(part.amount, part.currency, locale)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const Comma = () => <span className="sr-only">, </span>
