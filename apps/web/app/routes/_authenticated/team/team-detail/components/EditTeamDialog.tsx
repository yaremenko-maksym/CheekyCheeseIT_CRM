import { useState } from 'react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import type { TeamDto, UpdateTeamDto } from '@crm/shared'
import { SectionEditPanel } from '@/components/user-profile/SectionEditPanel'
import { Field } from '@/components/users/section'
import type { MoneyChange } from '@/components/users/user-dialog/money-changes'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/axios'
import { translateZodCode } from '@/lib/axios-utils'

const NAME_MAX = 255

const shareText = (percent: number | null): MoneyChange['was'] =>
  percent === null ? msg`Частка з профілю` : `${percent}%`

/**
 * The name and the notes of a team, and for ADMIN the share of its senior in it. Mounted while it
 * is open. The share is money: it goes into the request only when it was changed, and asks first.
 */
export function EditTeamDialog({
  team,
  canEditShare,
  onClose,
}: {
  team: TeamDto
  /** ADMIN alone: the API refuses a changed share from anyone else. */
  canEditShare: boolean
  onClose: () => void
}) {
  const { t } = useLingui()
  // What was there when the form opened: a reload under it must not turn typed text into no change.
  const [stored] = useState({
    name: team.name,
    notes: team.notes ?? '',
    share: team.seniorSharePercentOverride ?? null,
  })
  const [name, setName] = useState(stored.name)
  const [notes, setNotes] = useState(stored.notes)
  const [shareInput, setShareInput] = useState(stored.share === null ? '' : String(stored.share))

  const typed = shareInput.trim()
  const share = typed === '' ? null : Number(typed)
  const shareIsValid = typed === '' || (/^\d{1,3}$/.test(typed) && Number(typed) <= 100)
  const shareChanged = share !== stored.share
  const dirty = name !== stored.name || notes !== stored.notes || shareChanged

  const write = (body: UpdateTeamDto) => api.patch(`/teams/${team.id}`, body)

  return (
    <SectionEditPanel
      title={t`Редагувати команду`}
      name={t`Редагувати команду`}
      dialog={{ testId: 'team-edit-dialog' }}
      person={stored.name}
      dirty={dirty}
      issues={{
        name: name.trim() ? undefined : translateZodCode('CREDENTIAL_LABEL_REQUIRED'),
        share: shareIsValid ? undefined : t`Вкажіть ціле число від 0 до 100`,
      }}
      prepare={() =>
        dirty
          ? {
              target: `team ${team.id}`,
              send: () =>
                write({
                  name: name.trim(),
                  notes,
                  ...(shareChanged && { seniorSharePercentOverride: share }),
                }),
              undo: () =>
                write({
                  name: stored.name,
                  notes: stored.notes,
                  ...(shareChanged && { seniorSharePercentOverride: stored.share }),
                }),
              saved: msg`Зміни збережено`,
              refresh: [['team', team.id], ['teams']],
              ...(shareChanged && {
                money: [
                  {
                    field: 'seniorSharePercentOverride',
                    label: msg`Частка сеньйора в команді`,
                    was: shareText(stored.share),
                    now: shareText(share),
                  },
                ],
              }),
            }
          : null
      }
      onClose={onClose}
    >
      <Field label={t`Назва`} name="name" required>
        {(control) => (
          <Input
            {...control}
            value={name}
            placeholder={t`Назва команди`}
            maxLength={NAME_MAX}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label={t`Нотатки`}>
        {(control) => (
          <Textarea
            {...control}
            className="min-h-20"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        )}
      </Field>
      {canEditShare ? (
        <Field
          label={t`Частка сеньйора в команді, %`}
          name="share"
          hint={t`Порожньо: діє частка з профілю сеньйора`}
        >
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              className="tabular-nums"
              data-testid="team-edit-senior-share-override-input"
              value={shareInput}
              onChange={(e) => setShareInput(e.target.value)}
            />
          )}
        </Field>
      ) : null}
    </SectionEditPanel>
  )
}
