import { Fragment, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  MoreHorizontal,
  Pencil,
  StickyNote,
  Archive,
  ArchiveRestore,
  MailPlus,
  Mail,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { ActionKey, UserProfileDto } from '@crm/shared'
import { useResendPersonalEmailInvite, useUnarchiveUser } from '@/hooks/use-user-profile'
import { ArchiveUserConfirmDialog } from '@/components/users/ArchiveUserConfirmDialog'
import { UserDialog } from '@/components/users/UserDialog'
import { useAuth } from '@/context/auth'
import { AdminNoteDialog } from './AdminNoteDialog'
import { ChangePersonalEmailDialog } from './ChangePersonalEmailDialog'

/** Edit-related ActionKeys that collectively gate the «Редактировать» button. */
const EDIT_ACTION_KEYS: ActionKey[] = [
  'edit-profile',
  'change-role',
  'change-salary',
  'change-requisites',
]

/** Actions that get a separator rendered above them. */
const SEPARATOR_BEFORE: Array<'set-note' | 'archive'> = ['set-note', 'archive']

type OpenDialog = 'edit' | 'set-note' | 'archive' | 'change-personal-email' | null

export function AdminActionsMenu({
  userId,
  user,
  actions,
}: {
  userId: string
  user: UserProfileDto
  actions: ActionKey[]
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState<OpenDialog>(null)
  const close = () => setOpen(null)
  const { user: viewer } = useAuth()
  const isArchived = !!user.archivedAt
  const asksArchive = useRef(false)
  // The page has learned that it is done: there is nothing left to ask.
  if (open === 'archive' && isArchived) setOpen(null)
  const unarchiveMutation = useUnarchiveUser(userId, user.role)
  const resendInviteMutation = useResendPersonalEmailInvite(userId)

  // An archived user is brought back before anything of his is changed: «Відновити» stands alone.
  // Show «Редактировать» if the user has any of the edit-related action keys.
  const canEdit = !isArchived && EDIT_ACTION_KEYS.some((k) => actions.includes(k))
  const canSetNote = !isArchived && actions.includes('set-note')
  const canArchive = !isArchived && actions.includes('archive')
  // task-user-emails-invite (spec §5): the action key alone only says the
  // VIEWER is allowed to resend — the button itself is further gated on
  // there actually being something to resend. `personalContactVisible`
  // (UX-M-1) must be checked FIRST: without it, `personalEmailCanLogin ===
  // false` cannot be told apart from "this viewer cannot see the field at
  // all" (which is also `null`, not `false` — see that field's own doc —
  // so `=== false` alone already excludes the masked case, this check is
  // belt-and-suspenders against a future loosening of that contract).
  const canResendInvite =
    !isArchived &&
    actions.includes('resend-personal-invite') &&
    user.personalContactVisible === true &&
    !!user.personalEmail &&
    user.personalEmailCanLogin === false
  // security-review PR #623 round 4, owner decision: unlike resend-invite
  // above, NOT further gated on personalEmailCanLogin — must stay usable
  // both before AND after an invite is accepted (fast fix for a typo,
  // whenever it is discovered). Still requires `personalContactVisible`
  // (the same PII-visibility gate every other personalEmail-touching
  // action in this menu already respects).
  //
  // COPY-M-12 (copy-review PR #623 round 5): also deliberately NOT gated on
  // `user.personalEmail` being set — this is the ONLY entry point that can
  // ADD a first personal address, not merely change or remove an existing
  // one (`UsersService.changePersonalEmail`'s own doc: "Replaces whatever
  // PERSONAL row the user currently has (if any)"). Restricting visibility
  // to "has one already" would remove that capability. The label below
  // reflects which of the two the admin is actually about to do instead.
  const canChangePersonalEmail =
    !isArchived && actions.includes('change-personal-email') && user.personalContactVisible === true

  type MenuItem = {
    key: 'edit' | 'set-note' | 'archive' | 'resend-invite' | 'change-personal-email'
    icon: React.ReactNode
    label: string
  }
  const menuItems: MenuItem[] = []
  if (canEdit) {
    menuItems.push({
      key: 'edit',
      icon: <Pencil className="mr-2 h-4 w-4" />,
      label: t`Редагувати`,
    })
  }
  if (canResendInvite) {
    menuItems.push({
      key: 'resend-invite',
      icon: <MailPlus className="mr-2 h-4 w-4" />,
      // COPY-L-1 (copy-review PR #623 round 4): was the longest item in
      // this menu by a wide margin (237px vs 103/97px for the neighbours) —
      // the item only ever shows when an invite has already been sent
      // (canResendInvite below), so "повторно/снова" carries little.
      label: t`Надіслати запрошення знову`,
    })
  }
  if (canChangePersonalEmail) {
    menuItems.push({
      key: 'change-personal-email',
      icon: <Mail className="mr-2 h-4 w-4" />,
      // COPY-M-12 (copy-review PR #623 round 5): this item shows even when
      // `user.personalEmail` is null (see `canChangePersonalEmail`'s own
      // comment for why the check is deliberately NOT further gated on
      // that) — "Изменить" is a false claim when there is nothing yet to
      // change. `ChangePersonalEmailDialog` itself branches its own title/
      // description on the SAME `user.personalEmail` check as this label.
      label: user.personalEmail ? t`Змінити особистий email` : t`Додати особистий email`,
    })
  }
  if (canSetNote) {
    menuItems.push({
      key: 'set-note',
      icon: <StickyNote className="mr-2 h-4 w-4" />,
      label: t`Нотатка адміністратора`,
    })
  }
  if (canArchive) {
    menuItems.push({
      key: 'archive',
      icon: <Archive className="mr-2 h-4 w-4" />,
      label: t`Архівувати`,
    })
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-11 shrink-0 self-start"
            aria-label={t`Інші дії`}
            data-testid="admin-actions-trigger"
          >
            <MoreHorizontal className="size-5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-56"
          onCloseAutoFocus={() => {
            if (!asksArchive.current) return
            asksArchive.current = false
            // Only now: the question gives the focus back to the button of the menu.
            setOpen('archive')
          }}
        >
          {menuItems.map((item) => (
            // Use `Fragment` (not `<span>`) so Radix sees DropdownMenuItem as a
            // direct child — required for arrow-key keyboard cycling.
            <Fragment key={item.key}>
              {SEPARATOR_BEFORE.includes(item.key as 'set-note' | 'archive') && (
                <DropdownMenuSeparator />
              )}
              <DropdownMenuItem
                data-testid={
                  item.key === 'resend-invite'
                    ? 'admin-actions-resend-invite'
                    : item.key === 'change-personal-email'
                      ? 'admin-actions-change-personal-email'
                      : undefined
                }
                disabled={item.key === 'resend-invite' && resendInviteMutation.isPending}
                onClick={() => {
                  if (item.key === 'resend-invite') resendInviteMutation.mutate()
                  else if (item.key === 'archive') asksArchive.current = true
                  else setOpen(item.key)
                }}
                className={item.key === 'archive' ? 'text-destructive focus:text-destructive' : ''}
              >
                {item.icon}
                {item.label}
              </DropdownMenuItem>
            </Fragment>
          ))}
          {isArchived && (
            <DropdownMenuItem
              data-testid="admin-actions-unarchive"
              onClick={() => unarchiveMutation.mutate()}
              disabled={unarchiveMutation.isPending}
              className="text-primary focus:text-primary"
            >
              <ArchiveRestore className="mr-2 h-4 w-4" />
              <Trans>Відновити з архіву</Trans>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {open === 'edit' && <UserDialog mode="edit" user={user} onClose={close} />}
      {open === 'set-note' && (
        <AdminNoteDialog userId={userId} currentNote={user.adminNote} onClose={close} />
      )}
      <ArchiveUserConfirmDialog
        user={open === 'archive' ? user : null}
        canRestore={() => viewer?.role === 'ADMIN'}
        onClose={close}
        onReopen={() => setOpen('archive')}
      />
      {open === 'change-personal-email' && (
        <ChangePersonalEmailDialog
          userId={userId}
          currentEmail={user.personalEmail ?? null}
          workEmail={user.email}
          onClose={close}
        />
      )}
    </>
  )
}
