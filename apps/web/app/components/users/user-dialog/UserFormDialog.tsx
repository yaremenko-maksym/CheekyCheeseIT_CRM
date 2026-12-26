import type { ReactNode } from 'react'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { ActionButton, savesOnKeys, type UserFormPanelProps } from './UserFormPanel'

/**
 * The same form as `UserFormPanel`, where the frames draw a short one over its record: a centred
 * dialog from 640 px, a bottom sheet on the phone.
 */
export function UserFormDialog({
  open,
  onRequestClose,
  title,
  description,
  testId,
  closeLabel,
  status,
  primary,
  children,
}: Pick<
  UserFormPanelProps,
  'open' | 'onRequestClose' | 'closeLabel' | 'status' | 'primary' | 'children'
> & { title: string; description?: ReactNode; testId: string }) {
  const onKeyDown = savesOnKeys(primary)
  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={(next) => !next && onRequestClose()}
      side="center"
      title={title}
      description={description}
      footer={
        // Two equal halves, the primary on the right; on the phone under each other, it on top.
        <div onKeyDown={onKeyDown} className="flex w-full flex-col-reverse gap-2 sm:flex-row">
          <ActionButton
            action={{ label: closeLabel, onClick: onRequestClose, testId: 'user-dialog-cancel' }}
            variant="secondary"
            className="px-3 sm:flex-1"
          />
          <ActionButton action={primary} className="sm:flex-1" />
        </div>
      }
    >
      <div data-testid={testId} onKeyDown={onKeyDown}>
        <div role="status" className="sr-only">
          {status}
        </div>
        {children}
      </div>
    </ResponsiveSheet>
  )
}
