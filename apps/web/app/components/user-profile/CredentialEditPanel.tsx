import { useState } from 'react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { updateCredentialSchema, type ProjectCredential } from '@crm/shared'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { FormIssues } from '@/components/users/form-issues'
import { Field } from '@/components/users/section'
import { credentialListSchema } from '@/hooks/use-credentials'
import { api } from '@/lib/axios'
import { translateZodIssue } from '@/lib/axios-utils'
import { SectionEditPanel } from './SectionEditPanel'

/** Edits one project login of a JUNIOR. Mounted while it is open. */
export function CredentialEditPanel({
  userId,
  credential,
  onClose,
}: {
  userId: string
  credential: ProjectCredential
  onClose: () => void
}) {
  const { t } = useLingui()
  const [initial] = useState(() => ({
    label: credential.label,
    login: credential.login ?? '',
    url: credential.url ?? '',
    notes: credential.notes ?? '',
    // Never known here: empty keeps the stored one.
    password: '',
  }))
  const [value, setValue] = useState(initial)
  const set = (field: keyof typeof initial) => (e: { target: { value: string } }) =>
    setValue({ ...value, [field]: e.target.value })

  const fields = Object.keys(initial) as (keyof typeof initial)[]
  const changed = fields.filter((field) => value[field] !== initial[field])
  /** The changed fields as the API takes them; the name and the password are never `null`. */
  const bodyOf = (from: typeof initial) =>
    Object.fromEntries(
      changed.map((field) => [
        field,
        field === 'label' || field === 'password' ? from[field] : from[field].trim() || null,
      ]),
    )
  const parsed = updateCredentialSchema.safeParse(bodyOf(value))
  const issues: FormIssues = {}
  for (const issue of parsed.error?.issues ?? []) {
    issues[String(issue.path[0])] ??= translateZodIssue(issue)
  }
  const write = (body: unknown) => api.patch(`/users/${userId}/credentials/${credential.id}`, body)
  const newPassword = value.password !== ''
  /** Does this login still hold what this form sent? */
  const isStored = async () => {
    const { data } = await api.get<unknown>(`/users/${userId}/credentials`)
    const now = credentialListSchema.parse(data).find(({ id }) => id === credential.id)
    return (
      now !== undefined &&
      Object.entries(parsed.data ?? {}).every(
        ([field, sent]) => now[field as keyof ProjectCredential] === sent,
      )
    )
  }

  return (
    <SectionEditPanel
      title={t`Пароль проєкту`}
      name={t`Редагувати пароль проєкту «${credential.label}»`}
      dirty={changed.length > 0}
      issues={issues}
      prepare={() =>
        changed.length === 0
          ? null
          : {
              target: `credential ${credential.id}`,
              send: () => write(parsed.data),
              // The old password is not here, and the API does not keep it.
              undo: newPassword
                ? undefined
                : { still: isStored, send: () => write(bodyOf(initial)) },
              saved: newPassword ? msg`Пароль збережено` : msg`Дані для входу збережено`,
              refresh: [['user-credentials', userId]],
            }
      }
      onClose={onClose}
    >
      <div className="space-y-3">
        <Field label={t`Назва`} name="label" required>
          {(control) => (
            <Input
              {...control}
              value={value.label}
              onChange={set('label')}
              data-testid="profile-credential-label"
            />
          )}
        </Field>
        <Field label={t`Логін`} name="login">
          {(control) => (
            <Input
              {...control}
              value={value.login}
              onChange={set('login')}
              data-testid="profile-credential-login"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
            />
          )}
        </Field>
        <Field
          label={t`Новий пароль`}
          name="password"
          hint={t`Залиште порожнім, щоб не змінювати пароль`}
        >
          {(control) => (
            <Input
              {...control}
              type="password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={value.password}
              onChange={set('password')}
              data-testid="profile-credential-password"
              autoComplete="new-password"
            />
          )}
        </Field>
        <Field label="URL" name="url">
          {(control) => (
            <Input
              {...control}
              type="url"
              value={value.url}
              onChange={set('url')}
              data-testid="profile-credential-url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          )}
        </Field>
        <Field label={t`Примітки`} name="notes">
          {(control) => (
            <Textarea
              {...control}
              rows={3}
              value={value.notes}
              onChange={set('notes')}
              data-testid="profile-credential-notes"
            />
          )}
        </Field>
      </div>
    </SectionEditPanel>
  )
}
