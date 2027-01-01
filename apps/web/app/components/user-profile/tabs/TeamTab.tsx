import { useMemo } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { ChevronRight } from 'lucide-react'
import { compareNames } from '@crm/shared'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { UserAvatar } from '@/components/users/UserAvatar'
import { api } from '@/lib/axios'
import { useLocale } from '@/lib/i18n'
import { RecordList, ROW_LINK } from '../RecordSection'
import { SectionEmpty, SectionRowsSkeleton } from '../ProfileStates'

interface TeamMember {
  id: string
  displayName: string
  role: 'ADMIN' | 'SENIOR' | 'JUNIOR' | 'HR'
  avatarUrl: string | null
  avatarDocumentId: string | null
}

const ROLE_ORDER: Record<TeamMember['role'], number> = {
  SENIOR: 0,
  HR: 1,
  JUNIOR: 3,
  ADMIN: 4,
}

export function TeamTab({ userId }: { userId: string }) {
  const { i18n } = useLingui()
  const locale = useLocale()
  const query = useQuery({
    queryKey: ['user-team', userId],
    // A failure reads like an empty roster on purpose: the sentence below is true of it too.
    queryFn: () =>
      api
        .get<TeamMember[]>(`/users/${userId}/team`)
        .then((r) => r.data)
        .catch(() => []),
    staleTime: 30_000,
  })
  const cmp = useMemo(() => compareNames(locale), [locale])

  if (query.isLoading) return <SectionRowsSkeleton />
  const members = (query.data ?? [])
    .slice()
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || cmp(a.displayName, b.displayName))
  if (members.length === 0) {
    // Either there is no team or this viewer may not see it, and the page cannot tell which (owner
    // decision 2026-08-17). The sentence is true of both.
    return (
      <SectionEmpty>
        <Trans>Немає даних про склад команди</Trans>
      </SectionEmpty>
    )
  }
  return (
    <RecordList>
      {members.map((m) => (
        <li key={m.id}>
          <Link to="/profile/$userId" params={{ userId: m.id }} className={ROW_LINK}>
            <UserAvatar
              avatarDocumentId={m.avatarDocumentId}
              avatarUrl={m.avatarUrl}
              displayName={m.displayName}
              // The name stands beside it.
              aria-hidden
              className="size-10 shrink-0 rounded-full"
            />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="block text-base leading-[22px]">{m.displayName}</span>
              <span className="block text-[13px] leading-5 text-muted-foreground">
                {i18n._(ROLE_LABEL_MESSAGES[m.role])}
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          </Link>
        </li>
      ))}
    </RecordList>
  )
}
