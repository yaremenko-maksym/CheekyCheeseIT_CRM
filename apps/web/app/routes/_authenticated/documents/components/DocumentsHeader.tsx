import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import type { DocumentCategory, ProjectDto, SessionUser, UserProfileDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { Button } from '@/components/ui/button'
import { UploadDocumentDialog } from '@/components/documents/upload-document-dialog'
import { UPLOADABLE_PER_ROLE, canSeeOwnerFilter } from '../constants'
import type { CategoryFilter } from '../types'

interface HeaderProps {
  viewer: SessionUser
  categoryFilter: CategoryFilter
  users: UserProfileDto[] | undefined
}

export function DocumentsHeader({ viewer, categoryFilter, users }: HeaderProps) {
  const showOwnerFilter = canSeeOwnerFilter(viewer.role)
  // Hide the upload button when viewing read-only category filters
  // (RECEIPT / INVOICE) — both are produced by Finance, not by uploads.
  const isReceiptsFilter = categoryFilter === 'RECEIPT'
  const isInvoicesFilter = categoryFilter === 'INVOICE'

  const [uploadOpen, setUploadOpen] = useState(false)

  // Projects — only needed for CONTRACT uploads.
  const { data: projects } = useQuery<ProjectDto[]>({
    queryKey: ['projects', { archived: 'active' }],
    queryFn: async () => {
      const res = await api.get<ProjectDto[]>('/projects')
      return res.data
    },
    enabled: uploadOpen,
    staleTime: 5 * 60 * 1000,
  })

  // Owner 2026-12-05: a MANAGER uploads only for the people exclusively his. The API narrows the
  // list (`?writable=true`); his read scope (`users`) is wider and is never filtered here.
  const isManager = viewer.role === 'MANAGER'
  const { data: writableOwners } = useQuery<UserProfileDto[]>({
    queryKey: ['users', { writable: true }],
    queryFn: async () => {
      const res = await api.get<UserProfileDto[]>('/users', { params: { writable: 'true' } })
      return res.data
    },
    enabled: isManager,
    staleTime: 5 * 60 * 1000,
  })
  const ownerChoices = isManager ? writableOwners : showOwnerFilter ? users : undefined

  const uploadableCats = UPLOADABLE_PER_ROLE[viewer.role] ?? []
  // The upload button is hidden when:
  //   - the role can't upload anything from this page, OR
  //   - the dropdown is narrowed to Receipts only (uploads via Finance), OR
  //   - the dropdown is narrowed to an internal category (AVATAR/LOGO —
  //     managed in Profile/Project, not bulk-uploaded here).
  const canShowUploadButton =
    uploadableCats.length > 0 &&
    (!isManager || (writableOwners?.length ?? 0) > 0) &&
    !isReceiptsFilter &&
    !isInvoicesFilter &&
    categoryFilter !== 'AVATAR' &&
    categoryFilter !== 'LOGO'

  // For the dialog we pick a sensible default category from the active
  // filter — fall back to the first uploadable category if the user is on
  // 'ALL' or a filter they can't upload to (e.g. ADMIN on RECEIPT).
  const defaultUploadCategory: DocumentCategory =
    categoryFilter !== 'ALL' && uploadableCats.includes(categoryFilter)
      ? categoryFilter
      : (uploadableCats[0] ?? 'RESUME')

  return (
    <>
      {/* Page header — mirrors /users: motion entrance, title on the left,
          primary action on the right. */}
      <div className="flex flex-wrap items-center justify-between gap-4 animate-in fade-in-0 slide-in-from-top-[10px] duration-[280ms] ease-out">
        <div />

        {canShowUploadButton ? (
          <Button onClick={() => setUploadOpen(true)} data-testid="documents-upload-button">
            <Plus className="mr-2 h-4 w-4" />
            {/* "Завантажити файл" (not bare "Завантажити") — the latter's
                msgid is already claimed catalog-wide by "Download"
                (ResumePreviewDialog.tsx); reusing the existing, unambiguous
                "Upload a file" entry (ResumeIntake.tsx) instead of adding a
                same-text-different-meaning collision (caught visually via
                screenshot review, not by any automated gate). */}
            <Trans>Завантажити файл</Trans>
          </Button>
        ) : null}
      </div>

      {canShowUploadButton ? (
        <UploadDocumentDialog
          open={uploadOpen}
          onOpenChange={setUploadOpen}
          defaultCategory={defaultUploadCategory}
          allowedCategories={uploadableCats}
          projects={(projects ?? []).map((p) => ({
            id: p.id,
            label: `${p.companyName}${p.domain ? ' — ' + p.domain : ''}`,
          }))}
          owners={ownerChoices?.map((u) => ({
            id: u.id,
            label: `${u.displayName} (${u.email})`,
          }))}
          // The API refuses a MANAGER's own RESUME / SCAN: his default is his first person.
          // Stryker disable next-line OptionalChaining: equivalent — for a MANAGER this dialog renders only once writableOwners has a first entry
          defaultOwnerId={isManager ? writableOwners?.[0]?.id : viewer.id}
        />
      ) : null}
    </>
  )
}
