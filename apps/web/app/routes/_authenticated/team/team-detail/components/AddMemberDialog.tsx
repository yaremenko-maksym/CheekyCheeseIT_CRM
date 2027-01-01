import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { SectionEditPanel } from '@/components/user-profile/SectionEditPanel'
import { SectionFailed } from '@/components/user-profile/ProfileStates'
import { UserAvatar } from '@/components/users/UserAvatar'
import { useFieldIssue } from '@/components/users/form-issues'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { NotSentError } from '@/components/users/user-dialog/useUserDialogMutations'
import { isStillSignedInAs } from '@/context/auth'
import type { Role } from '@crm/shared'
import { api } from '@/lib/axios'
import { cn } from '@/lib/utils'
import { AVATAR_TINT } from '../../../users/components/UsersTouchRow'
import type { CandidateUser } from '../roster'

/** The room for the message is always there, so it moves nothing. */
function NobodyPicked() {
  const issue = useFieldIssue('members')
  return (
    <p id="add-member-issue" className="min-h-5 text-xs text-destructive">
      {issue}
    </p>
  )
}

/**
 * People to add to the team, several at a time. The API takes one per request, so they go one after
 * another; whoever is in already is not sent again after a failure. Mounted while it is open.
 */
export function AddMemberDialog({
  teamId,
  viewerId,
  candidates,
  query,
  onClose,
}: {
  teamId: string
  /** Who opened the form: the requests go out for nobody else. */
  viewerId: string
  /** `undefined`: the users or the projects did not come yet. */
  candidates: readonly CandidateUser[] | undefined
  /** What to ask again when they did not come. */
  query: { isError: boolean; refetch: () => Promise<unknown> }
  onClose: () => void
}) {
  const { t, i18n } = useLingui()
  const title = t`Додати учасника`
  const [text, setText] = useState('')
  // Stryker disable next-line ArrayDeclaration: equivalent, whoever is not on the list is not chosen
  const [picked, setPicked] = useState<readonly string[]>([])
  /** Added by this form: the list may say so later than the next press. */
  const added = useRef(new Set<string>())
  const [someAdded, setSomeAdded] = useState(false)
  const queryClient = useQueryClient()
  // Somebody else may have added them since they were picked.
  const chosen = picked.filter((id) =>
    // Stryker disable next-line OptionalChaining: equivalent, somebody is picked only from a list that is there
    candidates?.some((user) => user.id === id && !user.disabledReason),
  )

  const left = () => chosen.filter((id) => !added.current.has(id))

  const wanted = text.trim().toLowerCase()
  const shown = candidates?.filter(
    ({ displayName, email }) =>
      displayName.toLowerCase().includes(wanted) || email.toLowerCase().includes(wanted),
  )
  const toggle = (id: string) =>
    setPicked((now) => (now.includes(id) ? now.filter((one) => one !== id) : [...now, id]))

  return (
    <SectionEditPanel
      title={title}
      name={title}
      dialog={{
        description: <Trans>Оберіть, кого додати до команди.</Trans>,
        testId: 'team-add-member-dialog',
        save: chosen.length > 0 ? t`Додати: ${chosen.length}` : t`Додати`,
        failed: someAdded ? <Trans>Додано не всіх</Trans> : undefined,
      }}
      dirty={chosen.length > 0}
      issues={{ members: chosen.length > 0 ? undefined : t`Оберіть хоча б одну людину` }}
      prepare={() => ({
        target: `team-members ${teamId}`,
        send: async () => {
          for (const userId of left()) {
            // Another tab may have signed somebody else in since the last request.
            // Stryker disable next-line ArrowFunction: equivalent, `undefined` refuses like `false`
            if (!(await isStillSignedInAs(queryClient, viewerId).catch(() => false)))
              throw new NotSentError(false)
            await api.post(`/teams/${teamId}/members`, { userId })
            added.current.add(userId)
            setSomeAdded(true)
          }
        },
        saved: left().length === 1 ? msg`Учасника додано` : msg`Учасників додано`,
        refresh: [['team', teamId], ['teams']],
      })}
      onClose={onClose}
    >
      <div className="space-y-3">
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            className="h-11 pl-9 lg:pointer-fine:h-9"
            aria-label={t`Пошук людей`}
            placeholder={t`Ім’я або email`}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        {/* One height for every answer, so the dialog does not jump under the pointer. */}
        <div className="h-[min(320px,45dvh)] overflow-y-auto">
          {!shown ? (
            query.isError ? (
              <SectionFailed query={query} />
            ) : (
              <ul aria-hidden className="divide-y divide-border rounded-xl border border-border">
                {
                  // Stryker disable next-line StringLiteral: a hidden placeholder, only the widths of its lines
                  ['w-2/5', 'w-1/2', 'w-1/3'].map((width) => (
                    <li
                      key={width}
                      data-testid="add-member-skeleton"
                      className="flex h-[62px] items-center gap-3 px-4"
                    >
                      <Skeleton className="size-5 rounded" />
                      <Skeleton className="size-9 rounded-full" />
                      <Skeleton
                        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                        className={cn('h-4', width)}
                      />
                    </li>
                  ))
                }
              </ul>
            )
          ) : shown.length === 0 ? (
            <p role="status" className="py-3 text-[15px] leading-5 text-muted-foreground">
              {wanted ? <Trans>Нічого не знайдено</Trans> : <Trans>Немає кого додати</Trans>}
            </p>
          ) : (
            <ul
              aria-describedby="add-member-issue"
              className="divide-y divide-border rounded-xl border border-border"
            >
              {shown.map((user) => (
                <li key={user.id}>
                  <label
                    data-testid={`add-member-${user.id}`}
                    // The reason has to be read, so only the name and the avatar are dimmed.
                    className={cn(
                      // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                      'flex min-h-[62px] items-center gap-3 px-4 py-2 has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset',
                      // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator,BooleanLiteral: look only, the checkbox itself is disabled
                      !user.disabledReason && 'cursor-pointer hover:bg-accent/50',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="size-5 shrink-0 accent-primary outline-none disabled:opacity-60"
                      checked={chosen.includes(user.id)}
                      disabled={!!user.disabledReason}
                      onChange={() => toggle(user.id)}
                    />
                    <UserAvatar
                      avatarDocumentId={user.avatarDocumentId}
                      avatarUrl={user.avatarUrl}
                      displayName={user.displayName}
                      // The name stands beside it.
                      aria-hidden
                      className={cn(
                        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                        'size-9 shrink-0',
                        AVATAR_TINT,
                        // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: look only, the checkbox itself is disabled
                        user.disabledReason && 'opacity-60',
                      )}
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span
                        className={cn(
                          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                          'block text-[15px] leading-6 font-medium',
                          // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: look only, the checkbox itself is disabled
                          user.disabledReason && 'opacity-60',
                        )}
                      >
                        {user.displayName}
                      </span>
                      <span className="block text-[13px] leading-[18px] text-muted-foreground">
                        {i18n._(ROLE_LABEL_MESSAGES[user.role as Role])}
                      </span>
                      {user.disabledReason ? (
                        <span className="block text-[13px] leading-[18px] text-muted-foreground">
                          {i18n._(user.disabledReason)}
                        </span>
                      ) : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
        <NobodyPicked />
      </div>
    </SectionEditPanel>
  )
}
