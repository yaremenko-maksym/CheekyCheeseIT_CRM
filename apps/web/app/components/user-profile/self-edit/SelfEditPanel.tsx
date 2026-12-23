import { useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import type { UserProfileDto, UserWithPermissionsResponse } from '@crm/shared'
import { ContactsSection } from '@/components/users/user-dialog/ContactsSection'
import {
  buildUserDialogDefaults,
  isFormChanged,
} from '@/components/users/user-dialog/form-defaults'
import { NameField } from '@/components/users/user-dialog/IdentitySection'
import { moneyChanges } from '@/components/users/user-dialog/money-changes'
import { PaymentRequisitesSection } from '@/components/users/user-dialog/PaymentRequisitesSection'
import { TechStackSection } from '@/components/users/user-dialog/TechStackSection'
import { isStillSignedInAs } from '@/context/auth'
import { api } from '@/lib/axios'
import { SectionEditPanel, type SectionSave } from '../SectionEditPanel'
import {
  previousValues,
  savedMessage,
  selfRequest,
  type SelfEditGroup,
  type SelfRequest,
} from './self-request'

const ME = ['user-profile', 'me']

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
  const [stored] = useState(user)
  const [initial] = useState(() => ({
    // Stryker disable next-line ObjectLiteral,BooleanLiteral: equivalent, `hrOnly` picks a role only for a user who has none yet
    ...buildUserDialogDefaults(user, { hrOnly: false }),
    // Nothing stored yet: the own form starts with the wallet for every role.
    paymentMethod: user.paymentMethod ?? ('USDT_ERC20' as const),
  }))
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
    const isMoney = request.path === '/users/me/requisites'
    const previous = request.path === '/users/me' ? previousValues(request.body, stored) : null
    return {
      target: user.id,
      // `me` is whoever the cookie names: another tab may have signed in someone else.
      mayGo: isMoney ? () => isStillSignedInAs(qc, user.id) : undefined,
      send: () => write(request),
      undo: previous ? () => write({ path: '/users/me', body: previous }) : undefined,
      saved: savedMessage(request),
      // The name stands in the header menu too.
      refresh: [ME, ['auth', 'me']],
      money: request.path === '/users/me/requisites' ? moneyChanges(request.body, value, user) : [],
    }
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
      dirty={isFormChanged(value, initial)}
      issues={issues}
      prepare={prepare}
      onClose={onClose}
    >
      {group === 'contacts' ? (
        <>
          <NameField form={form} own />
          <ContactsSection form={form} />
          <p className="text-xs text-muted-foreground">
            <Trans>Email прив’язано до облікового запису Google і не можна змінити</Trans>
          </p>
        </>
      ) : group === 'work' ? (
        <TechStackSection form={form} />
      ) : (
        <PaymentRequisitesSection form={form} />
      )}
    </SectionEditPanel>
  )
}
