import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Camera } from 'lucide-react'
import type { UserProfileDto } from '@crm/shared'
import { useRoleLabel } from '@/components/ui/role-select'
import { Skeleton } from '@/components/ui/skeleton'
import { UserAvatar } from '@/components/users/UserAvatar'

// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const AVATAR = 'size-14 shrink-0 rounded-full text-xl lg:size-16 lg:text-2xl'

/** Whose record this is: the same block, in the same place, for every viewer and every section. */
export function ProfileIdentity({
  user,
  onAvatarClick,
  actions,
}: {
  user: Pick<UserProfileDto, 'displayName' | 'role' | 'avatarUrl' | 'avatarDocumentId'>
  /** Only the owner changes the avatar. */
  onAvatarClick?: (() => void) | undefined
  actions?: ReactNode
}) {
  const { t } = useLingui()
  const role = useRoleLabel(user.role)
  const avatar = (
    <UserAvatar
      avatarDocumentId={user.avatarDocumentId}
      avatarUrl={user.avatarUrl}
      displayName={user.displayName}
      // The name stands beside it.
      aria-hidden
      className={AVATAR}
    />
  )
  return (
    <div className="flex items-center gap-4">
      {onAvatarClick ? (
        <button
          type="button"
          onClick={onAvatarClick}
          aria-label={t`Змінити аватар`}
          className="relative shrink-0 cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          {avatar}
          <span className="absolute -right-0.5 -bottom-0.5 flex size-6 items-center justify-center rounded-full border-2 border-background bg-secondary text-foreground">
            <Camera className="size-3" aria-hidden />
          </span>
        </button>
      ) : (
        avatar
      )}
      <div className="min-w-0 flex-1">
        <h1 className="text-xl leading-7 font-semibold [overflow-wrap:anywhere]">
          {user.displayName}
        </h1>
        <p className="text-[13px] leading-5 text-muted-foreground">{role}</p>
      </div>
      {actions}
    </div>
  )
}

// Stryker disable next-line BlockStatement: a hidden placeholder, only its shape
export function ProfileIdentitySkeleton() {
  return (
    <div className="flex items-center gap-4">
      <Skeleton className={AVATAR} />
      <div>
        <div className="flex h-7 items-center">
          <Skeleton className="h-5 w-44" />
        </div>
        <div className="flex h-5 items-center">
          <Skeleton className="h-3 w-[72px]" />
        </div>
      </div>
    </div>
  )
}
