import type { ReactNode } from 'react'
import type { ReactFormExtendedApi } from '@tanstack/react-form'
import { Trans, useLingui } from '@lingui/react/macro'
import { z } from 'zod'
import { API_ERROR_MESSAGES, type Locale, type UserProfileDto } from '@crm/shared'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { SegmentedToggle } from '@/components/ui/segmented-toggle'
import { translateZodCode, translateZodIssue } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'
import {
  CREATE_ALLOWED_ROLES,
  MANAGER_CREATE_ROLES,
  ROLE_VARIANT,
  ROLES,
  type CreateAllowedRole,
  type Role,
} from '../constants'
import { Field, LockedField, Section } from '../section'
import { displayNameError, emailError } from './validation'

// TanStack Form render props require many generics — same suppression as
// ContactsSection (the form instance is owned by UserDialog).
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyForm = ReactFormExtendedApi<any, any, any, any, any, any, any, any, any, any, any, any>
/* eslint-enable @typescript-eslint/no-explicit-any */

// eslint-disable-next-line lingui/no-unlocalized-strings -- language names: a language never needs translating into itself
const LOCALE_NAMES: Record<Locale, string> = { uk: 'Українська', en: 'English' }

interface IdentitySectionProps {
  form: Pick<AnyForm, 'Field'>
  isCreate: boolean
  /** A MANAGER creating (manager-role plan PR 3): no personal email. */
  managerViewer?: boolean
  hideTitle?: boolean
  /** The user is created: what a later save does not carry can no longer change. */
  locked?: boolean
  /** The role in the edit form; the create form asks for it on its own step. */
  children?: ReactNode
}

/** Who it is: name, email, personal email (create) and interface language (create). */
export function IdentitySection({
  form,
  isCreate,
  managerViewer = false,
  hideTitle,
  locked = false,
  children,
}: IdentitySectionProps) {
  const { t } = useLingui()
  return (
    <Section title={t`Основне`} hideTitle={hideTitle}>
      <form.Field
        name="displayName"
        validators={{
          onBlur: ({ value, fieldApi }) => {
            if (!fieldApi.state.meta.isDirty) return undefined
            return displayNameError(value)
          },
        }}
      >
        {(field) => {
          // Stryker disable next-line ConditionalExpression,LogicalOperator: unobservable — the only validators are onBlur, so `errors[0]` can exist only after a blur (isTouched) and the validator itself bails on !isDirty; the gate cannot change what is rendered
          const showError = field.state.meta.isTouched && field.state.meta.isDirty
          const err = showError ? field.state.meta.errors[0] : undefined
          return (
            <Field label={t`Ім’я та прізвище`} name="displayName" error={err} required>
              {(control) => (
                <Input
                  {...control}
                  placeholder={t`Іваненко Іван Іванович`}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                  autoCapitalize="words"
                  autoComplete="off"
                  className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                  data-testid="user-dialog-name"
                />
              )}
            </Field>
          )
        }}
      </form.Field>

      {locked ? (
        <form.Field name="email">
          {(field) => (
            <LockedField label="Email" value={field.state.value} testId="user-dialog-email" />
          )}
        </form.Field>
      ) : (
        <form.Field
          name="email"
          validators={{
            onBlur: ({ value, fieldApi }) => {
              // ut-8: skip validation if the field was never touched. The
              // dialog opens with an empty email in Create; clicking
              // anywhere outside the empty input shouldn't ignite the
              // "Invalid email" hint.
              if (!fieldApi.state.meta.isDirty) return undefined
              return emailError(value)
            },
          }}
        >
          {(field) => {
            // ut-8: hide error until the field has been edited at least
            // once. `isDirty` flips after the first change — pure focus
            // + blur (no value change) keeps the error suppressed.
            // Stryker disable next-line ConditionalExpression,LogicalOperator: unobservable — the only validators are onBlur, so `errors[0]` can exist only after a blur (isTouched) and the validator itself bails on !isDirty; the gate cannot change what is rendered
            const showError = field.state.meta.isTouched && field.state.meta.isDirty
            const err = showError ? field.state.meta.errors[0] : undefined
            return (
              <Field label="Email" name="email" error={err} required>
                {(control) => (
                  <Input
                    {...control}
                    type="email"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="name@cheekycheese.dev"
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value)}
                    onBlur={field.handleBlur}
                    className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                    autoComplete="off"
                    data-testid="user-dialog-email"
                  />
                )}
              </Field>
            )
          }}
        </form.Field>
      )}

      {/* §4.4 — personal address, ADMIN-entered at creation only.
          Not a login method until an invite is accepted (separate
          task) — the label says so, so the admin doesn't read this
          as "second working login" by mistake. */}
      {locked ? (
        <form.Field name="personalEmail">
          {(field) => (
            <LockedField
              label={t`Особистий email (необов’язково)`}
              value={field.state.value}
              testId="user-dialog-personal-email"
            />
          )}
        </form.Field>
      ) : null}
      {isCreate && !managerViewer && !locked && (
        <form.Field
          name="personalEmail"
          validators={{
            // No `!isDirty` early-return here (unlike the `email` /
            // `displayName` fields above, which need one — see their
            // ut-8 comments): THIS field's defaultValue is always ''
            // (create-only, decision 7 — never pre-filled from an
            // edit-mode value the way `email` can be), so "untouched"
            // and "trimmed value is empty" are the exact same state.
            // The `!trimmed` check two lines down already covers it —
            // a separate dirty-gate here would be unreachable-distinct
            // complexity, not a second real guard (mutation-gate
            // closure, PR #623: three survived mutants at a guard that
            // provably cannot change behavior for THIS field).
            onBlur: ({ value, fieldApi }) => {
              // `.trim()` here (and on `getFieldValue('email')`
              // below) is defensive-only, same reasoning as the
              // submit payload builder above: both source inputs
              // are `type="email"`, whose HTML value-sanitization
              // algorithm already strips leading/trailing
              // whitespace before any typed value reaches this
              // code — verified empirically in jsdom, and it is
              // spec behavior (WHATWG HTML §4.10.5.1.4), not a
              // jsdom-only quirk.
              // Stryker disable next-line MethodExpression: unreachable via any typed input on a type="email" field — see the paragraph above
              const trimmed = value.trim()
              if (!trimmed) return undefined
              const r = z.string().email('zod.EMAIL_INVALID').safeParse(trimmed)
              // zod's SafeParseError.error.issues is never empty on a
              // failed parse (verified: packages/shared, `zod`'s own
              // contract) — `issues[0]` cannot be undefined here.
              if (!r.success) return translateZodIssue(r.error.issues[0])
              if (
                trimmed.toLowerCase() ===
                // Stryker disable next-line MethodExpression: `email` is also type="email" — same unreachable-via-typing reasoning as this validator's own `trimmed` above
                fieldApi.form.getFieldValue('email').trim().toLowerCase()
              ) {
                return translateZodCode('PERSONAL_EMAIL_MUST_DIFFER')
              }
              return undefined
            },
          }}
        >
          {(field) => {
            // Same reasoning as the validator's dropped isDirty-gate
            // above: `errors` only ever populates via the onBlur
            // validator, which cannot run before a blur — so
            // `isTouched` is already true in every state where
            // `errors[0]` is non-empty. Gating render on
            // isTouched/isDirty on top of that can't hide anything
            // the validator itself doesn't already gate.
            const err = field.state.meta.errors[0]
            return (
              <Field
                label={t`Особистий email (необов’язково)`}
                name="personalEmail"
                error={err}
                // COPY-M-6: said before the press, because the invite goes out with the create.
                hint={t`На цю адресу одразу піде запрошення. Увійти з цією адресою співробітник зможе лише після її підтвердження.`}
              >
                {(control) => (
                  <Input
                    {...control}
                    type="email"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="name@example.com"
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value)}
                    onBlur={field.handleBlur}
                    className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                    autoComplete="off"
                    data-testid="user-dialog-personal-email"
                  />
                )}
              </Field>
            )
          }}
        </form.Field>
      )}

      {children}

      {/* Language names stay in their own language, as in every switcher of this app. */}
      {isCreate && (
        <form.Field name="locale">
          {(field) =>
            locked ? (
              <LockedField
                label={t`Мова інтерфейсу`}
                value={LOCALE_NAMES[field.state.value as Locale]}
                testId="user-locale-select"
              />
            ) : (
              <Field
                label={t`Мова інтерфейсу`}
                hint={t`Користувач може змінити мову інтерфейсу у своєму профілі.`}
              >
                <SegmentedToggle<Locale>
                  value={field.state.value}
                  onChange={field.handleChange}
                  options={[
                    { value: 'uk', label: LOCALE_NAMES.uk },
                    { value: 'en', label: LOCALE_NAMES.en },
                  ]}
                  ariaLabel={t`Мова інтерфейсу`}
                  testId="user-locale-select"
                />
              </Field>
            )
          }
        </form.Field>
      )}
    </Section>
  )
}

interface RoleFieldProps {
  form: Pick<AnyForm, 'Field'>
  isCreate: boolean
  /** The stored user on edit. */
  editingUser?: Pick<UserProfileDto, 'id' | 'role'> | null
  hrOnly?: boolean
  /** A MANAGER creating: §5 roles only. */
  managerViewer?: boolean
  /** RBAC flag (ut-11) computed by the parent. */
  isSelfAdminEdit?: boolean
  /** The user is created with this role. */
  locked?: boolean
}

export function RoleField({
  form,
  isCreate,
  editingUser,
  hrOnly = false,
  managerViewer = false,
  isSelfAdminEdit = false,
  locked = false,
}: RoleFieldProps) {
  const { t, i18n } = useLingui()
  return (
    <form.Field name="role">
      {(field) => {
        if (locked) {
          return (
            <LockedField
              label={t`Роль`}
              value={i18n._(ROLE_LABEL_MESSAGES[field.state.value as Role])}
              testId="user-dialog-role-trigger"
            />
          )
        }
        // ut-12: in Create, ADMIN is intentionally omitted.
        // ut-11: in Edit, self-ADMIN cannot change away from ADMIN.
        // manager-role PR 2: a role change to or from MANAGER is refused server-side (no defined
        // transition), so Edit never offers MANAGER and a MANAGER's own role is locked.
        // Stryker disable next-line OptionalChaining: equivalent, an edit always has its user; the type does not say so
        const managerLocked = !isCreate && editingUser?.role === 'MANAGER'
        const optionList: readonly Role[] = isCreate
          ? managerViewer
            ? MANAGER_CREATE_ROLES
            : (CREATE_ALLOWED_ROLES as readonly CreateAllowedRole[])
          : managerLocked
            ? ['MANAGER']
            : ROLES.filter((r) => r !== 'MANAGER')
        const roleHint = isSelfAdminEdit
          ? t`Свою роль змінити не можна`
          : managerLocked
            ? i18n._(API_ERROR_MESSAGES.MANAGER_ROLE_CHANGE_FORBIDDEN)
            : undefined
        return (
          <Field label={t`Роль`} name="role" required hint={roleHint}>
            {(control) =>
              hrOnly ? (
                <div className="flex items-center gap-2 rounded-md border border-input bg-muted/40 px-3 py-2">
                  <Badge variant="senior" className="text-[11px]">
                    {i18n._(ROLE_LABEL_MESSAGES.SENIOR)}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    <Trans>(HR може створювати лише сеньйорів)</Trans>
                  </span>
                </div>
              ) : (
                <Select
                  value={field.state.value}
                  onValueChange={(v) => field.handleChange(v as Role)}
                  disabled={isSelfAdminEdit || managerLocked}
                >
                  <SelectTrigger {...control} data-testid="user-dialog-role-trigger">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {optionList.map((r) => (
                      <SelectItem key={r} value={r}>
                        <div className="flex items-center gap-2">
                          <Badge variant={ROLE_VARIANT[r]} className="text-[11px]">
                            {i18n._(ROLE_LABEL_MESSAGES[r])}
                          </Badge>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )
            }
          </Field>
        )
      }}
    </form.Field>
  )
}
