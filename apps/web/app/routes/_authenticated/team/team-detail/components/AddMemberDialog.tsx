import { useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { SectionEditPanel } from '@/components/user-profile/SectionEditPanel'
import { SectionFailed } from '@/components/user-profile/ProfileStates'
import { UserAvatar } from '@/components/users/UserAvatar'
import { useFieldIssue } from '@/components/users/form-issues'
import { Input } from '@/components/ui/input'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import type { Role } from '@crm/shared'
import { api } from '@/lib/axios'
import { cn } from '@/lib/utils'
import { AVATAR_TINT } from '../../../users/components/UsersTouchRow'
import type { CandidateUser } from '../roster'
import { TeamRowsSkeleton } from './TeamLoadingSkeleton'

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
  candidates,
  query,
  onClose,
}: {
  teamId: string
  /** `undefined`: the users or the projects did not come yet. */
  candidates: readonly CandidateUser[] | undefined
  /** What to ask again when they did not come. */
  query: { isError: boolean; refetch: () => Promise<unknown> }
  onClose: () => void
}) {
  const { t, i18n } = useLingui()
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<readonly string[]>([])
  /** Added by this form: the list may say so later than the next press. */
  const added = useRef(new Set<string>())
  // Somebody else may have added them since they were picked.
  const chosen = picked.filter((id) =>
    candidates?.some((user) => user.id === id && !user.disabledReason),
  )

  const wanted = text.trim().toLowerCase()
  const shown = candidates?.filter(
    ({ displayName, email }) =>
      displayName.toLowerCase().includes(wanted) || email.toLowerCase().includes(wanted),
  )
  const toggle = (id: string) =>
    setPicked((now) => (now.includes(id) ? now.filter((one) => one !== id) : [...now, id]))

  return (
    <SectionEditPanel
      title={t`Додати учасника`}
      name={t`Додати учасника`}
      dialog={{
        description: <Trans>Оберіть, кого додати до команди.</Trans>,
        testId: 'team-add-member-dialog',
        save: chosen.length > 0 ? t`Додати: ${chosen.length}` : t`Додати`,
      }}
      dirty={chosen.length > 0}
      issues={{ members: chosen.length > 0 ? undefined : t`Оберіть хоча б одну людину` }}
      prepare={() => ({
        target: `team-members ${teamId}`,
        send: async () => {
          for (const userId of chosen) {
            if (added.current.has(userId)) continue
            await api.post(`/teams/${teamId}/members`, { userId })
            added.current.add(userId)
          }
        },
        saved: msg`Учасників додано`,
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
              <TeamRowsSkeleton rows={3} />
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
                    className={cn(
                      'flex min-h-[62px] items-center gap-3 px-4 py-2 has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset',
                      // Stryker disable next-line StringLiteral: look only, the checkbox itself is disabled
                      user.disabledReason ? 'opacity-60' : 'cursor-pointer hover:bg-accent/50',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="size-5 shrink-0 accent-primary outline-none"
                      checked={chosen.includes(user.id)}
                      disabled={!!user.disabledReason}
                      onChange={() => toggle(user.id)}
                    />
                    <UserAvatar
                      avatarDocumentId={user.avatarDocumentId}
                      avatarUrl={user.avatarUrl}
                      displayName={user.displayName}
                      // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                      className={cn('size-9 shrink-0', AVATAR_TINT)}
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="block text-[15px] leading-6 font-medium">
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
