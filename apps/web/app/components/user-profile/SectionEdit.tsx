import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { UserProfileDto } from '@crm/shared'
import { UserDialog } from '@/components/users/UserDialog'
import { SectionAction } from './RecordSection'
import { SelfEditPanel } from './self-edit/SelfEditPanel'

type SectionEditProps = { user: UserProfileDto } & (
  | { group: 'contacts'; self: true }
  | { group: 'money'; self?: false }
  | { group: 'work' | 'requisites'; self?: boolean }
)

/**
 * «Змінити» of a section with its form: the owner edits that section alone, someone who may edit him
 * gets the user form at that group. Whether it stands there at all is the section's to decide.
 */
export function SectionEdit(props: SectionEditProps) {
  const { user, group } = props
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const labels = {
    contacts: t`Змінити контакти`,
    work: t`Змінити дані про роботу`,
    money: t`Змінити умови оплати`,
    requisites: t`Змінити реквізити`,
  }
  return (
    <>
      <SectionAction
        label={labels[group]}
        onClick={() => setOpen(true)}
        testId={`profile-edit-${group}`}
      >
        <Trans>Змінити</Trans>
      </SectionAction>
      {props.self ? (
        open && <SelfEditPanel user={user} group={props.group} onClose={close} />
      ) : (
        <UserDialog mode="edit" user={open ? user : null} startAt={props.group} onClose={close} />
      )}
    </>
  )
}
