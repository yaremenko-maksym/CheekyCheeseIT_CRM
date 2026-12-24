import { useId, useRef, useState, type ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, kyivToday, type Legend, type UpsertLegendDto } from '@crm/shared'
import { LegendClash } from '@/components/projects/LegendClash'
import { DatePickerField } from '@/components/ui/date-picker'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  LEGEND_FIELDS,
  LegendChangedError,
  legendFormValues,
  type LegendField,
  type LegendWrite,
} from '@/hooks/use-legend'
import { useLocale } from '@/lib/i18n'
import { ProjectConfirm } from '@/routes/_authenticated/projects/components/ProjectConfirm'
import { ProjectFormPanel } from '@/routes/_authenticated/projects/components/ProjectFormPanel'
import { InfoRow, NotSet } from '@/routes/_authenticated/projects/components/Section'
import { useLegendWriter } from './use-legend-writer'

type Values = Record<LegendField, string>

interface LegendFormProps {
  open: boolean
  projectId: string
  /** The legend at the moment the form was opened. */
  legend: Legend | null
  onClose: () => void
}

const ENTRY_LIMIT = 2000

/** The names an ADMIN or HR gets offered for an empty persona; a JUNIOR gets none from the API. */
function startValues(kind: 'persona' | 'cover', legend: Legend | null): Values {
  const values = legendFormValues(legend)
  if (kind === 'cover') return values
  return {
    ...values,
    fullName: values.fullName || (legend?.defaults?.fullName ?? ''),
    address: values.address || (legend?.defaults?.address ?? ''),
  }
}

function Field({
  label,
  error,
  children,
}: {
  label: ReactNode
  error?: string | undefined
  children: (props: {
    id: string
    'aria-invalid': true | undefined
    'aria-describedby': string | undefined
  }) => ReactNode
}) {
  const id = useId()
  const errorId = `${id}-error`
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children({
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': error ? errorId : undefined,
      })}
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/** The persona or the cover story. The rest of the legend is sent along as the server has it. */
export function LegendEditForm({
  kind,
  open,
  projectId,
  legend,
  onClose,
}: LegendFormProps & { kind: 'persona' | 'cover' }) {
  const { t } = useLingui()
  const { writer, save, announce, found } = useLegendWriter(projectId)
  const [from, setFrom] = useState(legend)
  const [filled, setFilled] = useState(() => startValues(kind, legend))
  const [values, setValues] = useState(filled)
  const [clash, setClash] = useState<LegendChangedError | null>(null)
  const [noName, setNoName] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  /** What is in the fields now, for an answer that comes after more typing. */
  const latest = useRef(values)
  const sent = useRef<Values | null>(null)

  const put = (next: Values) => {
    latest.current = next
    setValues(next)
  }
  const edit = (field: LegendField) => (value: string) => {
    put({ ...latest.current, [field]: value })
    if (field === 'fullName') setNoName(false)
  }

  /** The fields that still read as `reference` show what the server has; the typed ones stay. */
  const rebase = (reference: Values, now: Legend) => {
    const fresh = legendFormValues(now)
    const next = { ...fresh }
    for (const field of LEGEND_FIELDS)
      if (latest.current[field] !== reference[field]) next[field] = latest.current[field]
    put(next)
    setFrom(now)
    setFilled(fresh)
  }

  /** The save is in: the form closes, unless text was typed after the press. Then that text stays. */
  const settle = (reference: Values, now: Legend) => {
    sent.current = null
    setClash(null)
    if (LEGEND_FIELDS.every((field) => latest.current[field] === reference[field])) onClose()
    else rebase(reference, now)
  }

  const submit = async () => {
    const pressed = latest.current
    if (kind === 'persona' && pressed.fullName.trim() === '') {
      setNoName(true)
      nameRef.current?.focus()
      return
    }
    const dto = Object.fromEntries(
      LEGEND_FIELDS.map((field) => [field, pressed[field] || null]),
    ) as UpsertLegendDto
    // The API keeps no cover story without a name.
    const write: LegendWrite = {
      values: { ...dto, fullName: pressed.fullName || t`Персона` },
      from,
    }
    if (LEGEND_FIELDS.every((field) => (dto[field] ?? '') === (from?.[field] ?? ''))) {
      onClose()
      return
    }
    sent.current = pressed
    const result = await save(write)
    if (result.kind === 'saved') {
      announce(kind, result.data, write)
      settle(pressed, result.data)
    } else if (result.kind !== 'unknown') sent.current = null
    if (result.kind === 'refused' && result.error instanceof LegendChangedError) {
      rebase(legendFormValues(from), result.error.now)
      setClash(result.error)
    }
  }

  const field = (name: LegendField, props: { id: string }) => ({
    ...props,
    value: values[name],
    onChange: (event: { target: { value: string } }) => edit(name)(event.target.value),
  })

  return (
    <ProjectFormPanel
      open={open}
      docked
      title={kind === 'persona' ? <Trans>Персона</Trans> : <Trans>Кавер-сторі</Trans>}
      description={
        kind === 'persona' ? (
          <Trans>Ім’я, дата народження, адреса й хобі для клієнта.</Trans>
        ) : (
          <Trans>Посада, стек і біографія для клієнта.</Trans>
        )
      }
      dirty={LEGEND_FIELDS.some((name) => values[name] !== filled[name])}
      writer={writer}
      submitLabel={t`Зберегти`}
      onSubmit={() => void submit()}
      onClose={onClose}
      onSettled={(result) => {
        const now = found()
        if (result === 'saved' && now) settle(sent.current ?? filled, now)
      }}
    >
      {clash ? <LegendClash clash={clash} /> : null}
      {kind === 'persona' ? (
        <>
          <Field label={<Trans>ПІБ</Trans>} error={noName ? t`Вкажіть ПІБ персони` : undefined}>
            {(props) => (
              <Input
                {...field('fullName', props)}
                name="fullName"
                autoCapitalize="words"
                ref={nameRef}
                required
                autoComplete="off"
              />
            )}
          </Field>
          <Field label={<Trans>Дата народження</Trans>}>
            {({ id }) => (
              <DatePickerField id={id} value={values.dateOfBirth} onChange={edit('dateOfBirth')} />
            )}
          </Field>
          <Field label={<Trans>Адреса</Trans>}>
            {(props) => <Input {...field('address', props)} name="address" autoComplete="off" />}
          </Field>
          <Field label={<Trans>Хобі</Trans>}>
            {(props) => <Input {...field('hobbies', props)} name="hobbies" autoComplete="off" />}
          </Field>
        </>
      ) : (
        <>
          <Field label={<Trans>Посада для клієнта</Trans>}>
            {(props) => (
              <Input {...field('presentedRole', props)} name="presentedRole" autoComplete="off" />
            )}
          </Field>
          <Field label={<Trans>Стек для клієнта</Trans>}>
            {(props) => (
              <Input {...field('presentedStack', props)} name="presentedStack" autoComplete="off" />
            )}
          </Field>
          <Field label={<Trans>Бекстори</Trans>}>
            {(props) => <Textarea {...field('backstory', props)} name="backstory" rows={8} />}
          </Field>
        </>
      )}
    </ProjectFormPanel>
  )
}

/** A log entry stays as it is for good, so the press of «Зберегти» asks first. */
export function LegendEntryForm({ open, projectId, legend, onClose }: LegendFormProps) {
  const { t } = useLingui()
  const locale = useLocale()
  const { writer, addEntry } = useLegendWriter(projectId)
  const [today] = useState(kyivToday)
  const [text, setText] = useState('')
  const [date, setDate] = useState(today)
  const [empty, setEmpty] = useState(false)
  const [asking, setAsking] = useState(false)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const sent = useRef<string | null>(null)

  const submit = () => {
    if (text.trim() === '') {
      setEmpty(true)
      textRef.current?.focus()
    } else setAsking(true)
  }
  const add = async () => {
    sent.current = text
    const result = await addEntry({ text: text.trim(), eventDate: date || null }, legend)
    setAsking(false)
    if (result.kind === 'saved') onClose()
  }

  return (
    <>
      <ProjectFormPanel
        open={open}
        docked
        title={<Trans>Новий запис</Trans>}
        description={<Trans>Запис у журналі подій легенди.</Trans>}
        dirty={text !== '' || date !== today}
        writer={writer}
        submitLabel={t`Зберегти`}
        onSubmit={submit}
        onClose={onClose}
        onSettled={(result) => {
          // Another text is another entry.
          if (result === 'saved' && sent.current === text) onClose()
        }}
      >
        <Field label={<Trans>Запис</Trans>} error={empty ? t`Напишіть, що сталося` : undefined}>
          {(props) => (
            <Textarea
              {...props}
              ref={textRef}
              data-testid="legend-entry-textarea"
              rows={5}
              maxLength={ENTRY_LIMIT}
              placeholder={t`Що сталося? Наприклад, клієнт запитав про освіту.`}
              value={text}
              onChange={(event) => {
                setText(event.target.value)
                setEmpty(false)
              }}
            />
          )}
        </Field>
        <Field label={<Trans>Дата події, необов’язково</Trans>}>
          {({ id }) => <DatePickerField id={id} value={date} onChange={setDate} />}
        </Field>
      </ProjectFormPanel>
      <ProjectConfirm
        open={asking}
        title={t`Додати запис до журналу?`}
        description={t`Змінити чи видалити запис потім не вийде.`}
        act={t`Додати`}
        pending={writer.state === 'pending'}
        testId="legend-entry-confirm"
        actTestId="legend-entry-confirm-add"
        onBack={() => setAsking(false)}
        onAct={() => void add()}
      >
        <dl>
          <InfoRow label={<Trans>Запис</Trans>}>
            <span className="whitespace-pre-wrap">{text.trim()}</span>
          </InfoRow>
          <InfoRow label={<Trans>Дата</Trans>}>
            {date ? formatDate(date, locale) : <NotSet />}
          </InfoRow>
        </dl>
      </ProjectConfirm>
    </>
  )
}
