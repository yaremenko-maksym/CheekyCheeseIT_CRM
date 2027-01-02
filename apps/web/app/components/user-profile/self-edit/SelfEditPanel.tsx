import { useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import type {
  PaymentRequisites,
  UpdateProfileDto,
  UserProfileDto,
  UserWithPermissionsResponse,
} from '@crm/shared'
import { FieldNotesContext, type FieldNotes } from '@/components/users/form-issues'
import { ContactsSection } from '@/components/users/user-dialog/ContactsSection'
import { conflictNotes } from '@/components/users/user-dialog/edit-outcome'
import { ConflictNotice } from '@/components/users/user-dialog/FormFailures'
import {
  buildUserDialogDefaults,
  isFormChanged,
} from '@/components/users/user-dialog/form-defaults'
import { NameField } from '@/components/users/user-dialog/IdentitySection'
import { moneyChanges } from '@/components/users/user-dialog/money-changes'
import { PaymentRequisitesSection } from '@/components/users/user-dialog/PaymentRequisitesSection'
import { assertSamePayout } from '@/components/users/user-dialog/payout-check'
import { TechStackSection } from '@/components/users/user-dialog/TechStackSection'
import { isStillSignedInAs } from '@/context/auth'
import { api } from '@/lib/axios'
import { SectionEditPanel, type SectionSave } from '../SectionEditPanel'
import {
  holdsSent,
  previousValues,
  savedMessage,
  selfRequest,
  type SelfEditGroup,
  type SelfRequest,
} from './self-request'

const ME = ['user-profile', 'me']

const ownValues = (user: UserProfileDto) => ({
  // Stryker disable next-line ObjectLiteral,BooleanLiteral: equivalent, `hrOnly` picks a role only for a user who has none yet
  ...buildUserDialogDefaults(user, { hrOnly: false }),
  // Nothing stored yet: the own form starts with the wallet for every role.
  paymentMethod: user.paymentMethod ?? ('USDT_ERC20' as const),
})

/** Edits one section of the own profile. Mounted while it is open. */
export function SelfEditPanel({
  user,
  group,
  onClose,
}: {
  user: UserProfileDto
  group: SelfEditGroup
  onClose: () => void
}) {
  const { t } = useLingui()
  const qc = useQueryClient()
  // What the form was filled with: only a difference from it is sent and brought back.
  const [stored, setStored] = useState(user)
  const [initial, setInitial] = useState(() => ownValues(user))
  /** What was typed over payout details that were changed meanwhile. */
  const [notes, setNotes] = useState<FieldNotes | null>(null)
  const form = useForm({ defaultValues: initial })
  const value = useStore(form.store, (s) => s.values)
  const { issues, request } = selfRequest(group, value, stored)

  /** What the server took is on the page before the profile is asked again. */
  const write = async ({ path, body }: SelfRequest) => {
    await api.patch(path, body)
    qc.setQueryData<UserWithPermissionsResponse>(ME, (now) =>
      // Another account can be signed in by the time of the answer.
      now?.user.id === user.id
        ? { ...now, user: { ...now.user, ...(body as Partial<UserProfileDto>) } }
        : now,
    )
  }
  const prepare = (): SectionSave | null => {
    if (!request) return null
    const previous = request.path === '/users/me' ? previousValues(request.body, stored) : null
    return {
      target: user.id,
      // `me` is whoever the cookie names: another tab may have signed in someone else.
      mayGo: () => isStillSignedInAs(qc, user.id),
      check:
        request.path === '/users/me/requisites'
          ? () => assertSamePayout('/users/me', stored)
          : undefined,
      send: () => write(request),
      undo: previous
        ? {
            still: async () => {
              const { data } = await api.get<UserWithPermissionsResponse>('/users/me')
              return holdsSent(request.body as UpdateProfileDto, data.user)
            },
            send: () => write({ path: '/users/me', body: previous }),
          }
        : undefined,
      saved: savedMessage(request),
      // The name stands in the header menu too.
      refresh: [ME, ['auth', 'me']],
      money: moneyChanges(request.body, value, stored),
    }
  }

  /** The current details in the fields, the typed ones under them: the person decides again. */
  const compare = (now: UserProfileDto) => {
    const current = ownValues(now)
    setNotes(conflictNotes(request?.body as PaymentRequisites, value, now, stored))
    setStored(now)
    setInitial(current)
    form.reset(current)
    void qc.invalidateQueries({ queryKey: ME })
  }

  const titles: Record<SelfEditGroup, string> = {
    contacts: t`Контакти`,
    work: t`Робота`,
    requisites: t`Реквізити для виплат`,
  }
  return (
    <SectionEditPanel
      title={titles[group]}
      name={t`Редагувати свій профіль`}
      person={user.displayName}
      dirty={isFormChanged(value, initial) || notes !== null}
      issues={issues}
      prepare={prepare}
      onClose={onClose}
      onPayoutMoved={compare}
    >
      {notes ? <ConflictNotice payout /> : null}
      {group === 'contacts' ? (
        <>
          <NameField form={form} own />
          <ContactsSection form={form} />
          <p className="text-xs text-muted-foreground">
            <Trans>Email прив’язано до облікового запису Google, тому його не можна змінити</Trans>
          </p>
        </>
      ) : group === 'work' ? (
        <TechStackSection form={form} />
      ) : (
        <FieldNotesContext value={notes ?? {}}>
          <PaymentRequisitesSection form={form} own />
        </FieldNotesContext>
      )}
    </SectionEditPanel>
  )
}
