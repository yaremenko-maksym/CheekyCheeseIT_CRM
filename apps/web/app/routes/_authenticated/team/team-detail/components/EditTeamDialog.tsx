import { useState } from 'react'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TeamDto, UpdateTeamDto } from '@crm/shared'
import { SectionEditPanel, type SectionSave } from '@/components/user-profile/SectionEditPanel'
import { FieldNotesContext, type FieldNotes } from '@/components/users/form-issues'
import { Field } from '@/components/users/section'
import { MovedNotice } from '@/components/users/user-dialog/FormFailures'
import { MovedError } from '@/components/users/user-dialog/payout-check'
import { NotSentError } from '@/components/users/user-dialog/useUserDialogMutations'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/axios'
import { hasNoAnswer, translateZodCode } from '@/lib/axios-utils'
import { fetchTeam } from '../api'

const NAME_MAX = 255

const shareText = (percent: number | null): string | MessageDescriptor =>
  percent === null ? msg`Частка з профілю` : `${percent}%`

const valuesOf = (team: TeamDto) => ({
  name: team.name,
  notes: team.notes ?? '',
  share: team.seniorSharePercentOverride ?? null,
})
const FIELDS = ['name', 'notes', 'share'] as const

/**
 * The name and the notes of a team, and the share of its senior in it: ADMIN changes it, the others
 * who edit the team read it. Mounted while it is open. The share is money: it goes into the request
 * only when it was changed, and asks first.
 */
export function EditTeamDialog({
  team,
  canEditShare,
  onClose,
}: {
  team: TeamDto
  /** ADMIN changes the share; an HR of the team reads it. */
  canEditShare: boolean
  onClose: () => void
}) {
  const { t } = useLingui()
  // What was there when the form opened: a reload under it must not turn typed text into no change.
  const [stored, setStored] = useState(() => valuesOf(team))
  const [name, setName] = useState(stored.name)
  const [notes, setNotes] = useState(stored.notes)
  const [shareInput, setShareInput] = useState(String(stored.share ?? ''))
  /** What was typed over a change that another person made meanwhile. */
  const [mine, setMine] = useState<FieldNotes | null>(null)

  const typed = shareInput.trim()
  const share = typed === '' ? null : Number(typed)
  const shareIsValid = typed === '' || (/^\d{1,3}$/.test(typed) && Number(typed) <= 100)
  const shareChanged = share !== stored.share
  const nameChanged = name !== stored.name
  const notesChanged = notes !== stored.notes
  const dirty = nameChanged || notesChanged || shareChanged

  const sent = { name: name.trim(), notes, share }
  const changed = { name: nameChanged, notes: notesChanged, share: shareChanged }

  /** The team as it is right before the send: a value that somebody changed since is not replaced. */
  const compare = async () => {
    const there = valuesOf(
      await fetchTeam(team.id).catch((error: unknown) => {
        // A refusal has its reason; anything else says only that nothing was sent.
        throw hasNoAnswer(error) ? new NotSentError(false) : error
      }),
    )
    const differ = FIELDS.filter((field) => changed[field] && sent[field] !== there[field])
    if (differ.every((field) => there[field] === stored[field])) return there
    const texts = { name: sent.name, notes, share: shareText(share) }
    setMine(Object.fromEntries(differ.map((field) => [field, [texts[field]]])))
    setStored(there)
    setName(there.name)
    setNotes(there.notes)
    setShareInput(String(there.share ?? ''))
    throw new MovedError()
  }

  const write = (body: UpdateTeamDto) => api.patch(`/teams/${team.id}`, body)
  const prepare = (): SectionSave | null => {
    if (!dirty) return null
    // A change needs a name with it. An untouched one goes as it is now, not as it was when the form
    // opened: another person may have renamed the team since.
    let nameThere = stored.name
    return {
      target: `team ${team.id}`,
      check: async () => {
        nameThere = (await compare()).name
      },
      send: () =>
        write({
          name: nameChanged ? sent.name : nameThere,
          // Only when changed: another person may have written them since the form opened.
          ...(notesChanged && { notes }),
          ...(shareChanged && { seniorSharePercentOverride: share }),
        }),
      undo: {
        still: async () => {
          const there = valuesOf(await fetchTeam(team.id))
          nameThere = there.name
          return FIELDS.every((field) => !changed[field] || there[field] === sent[field])
        },
        send: () =>
          write({
            name: nameChanged ? stored.name : nameThere,
            ...(notesChanged && { notes: stored.notes }),
            ...(shareChanged && { seniorSharePercentOverride: stored.share }),
          }),
      },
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
  }

  return (
    <SectionEditPanel
      title={t`Редагувати команду`}
      dialog={{ testId: 'team-edit-dialog' }}
      person={stored.name}
      dirty={dirty || mine !== null}
      issues={{
        name: name.trim() ? undefined : translateZodCode('CREDENTIAL_LABEL_REQUIRED'),
        share: shareIsValid ? undefined : t`Вкажіть ціле число від 0 до 100`,
      }}
      prepare={prepare}
      onClose={onClose}
    >
      <FieldNotesContext value={mine ?? {}}>
        {mine ? (
          <MovedNotice
            testId="team-moved"
            title={<Trans>Команду змінили, поки форма була відкрита</Trans>}
          />
        ) : null}
        <Field label={t`Назва`} name="name" required>
          {(control) => (
            <Input
              {...control}
              className="h-11 lg:pointer-fine:h-9"
              value={name}
              placeholder={t`Назва команди`}
              maxLength={NAME_MAX}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label={t`Нотатки`} name="notes">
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
                pattern="[0-9]*"
                className="h-11 lg:pointer-fine:h-9 tabular-nums"
                data-testid="team-edit-senior-share-override-input"
                value={shareInput}
                onChange={(e) => setShareInput(e.target.value)}
              />
            )}
          </Field>
        ) : (
          <div data-testid="team-edit-senior-share" className="text-sm leading-5">
            <p className="font-medium">
              <Trans>Частка сеньйора в команді</Trans>
            </p>
            <p className="mt-1 text-muted-foreground tabular-nums">
              {stored.share === null ? <Trans>Частка з профілю</Trans> : `${stored.share}%`}
            </p>
          </div>
        )}
      </FieldNotesContext>
    </SectionEditPanel>
  )
}
