/**
 * `/documents`: the route, its search params and its role guard. The screen is
 * `documents/DocumentsPage.tsx` (design: `docs/design/screens/documents/documents.md`).
 */
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { useAuth } from '@/context/auth'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { DocumentsPage } from './documents/DocumentsPage'

// A bad value (a typed or cut link) is dropped: a throw here replaces the whole page with an error.
// A link from before the redesign may still carry `?view=`: it is dropped here too.
const searchSchema = z.object({
  openDocId: z.string().uuid().optional().catch(undefined),
  category: z
    .enum(['RESUME', 'SCAN', 'CONTRACT', 'RECEIPT', 'AVATAR', 'LOGO', 'INVOICE'])
    .optional()
    .catch(undefined),
  openTx: z.string().uuid().optional().catch(undefined),
})

export const Route = createFileRoute('/_authenticated/documents')({
  validateSearch: searchSchema,
  // The page keeps the cap of the other pages itself: a panel beside the list needs the room.
  staticData: { fullWidth: true },
  component: DocumentsRoute,
})

function DocumentsRoute() {
  // The API scopes the rows of every role: DROP and JUNIOR read only their own documents, MANAGER
  // the people and projects in reach.
  useRoleGuard(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'])
  const { user } = useAuth()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  if (!user) return null
  return (
    <DocumentsPage
      // Another account in the same tab starts over: no preview, question or picked file stays.
      key={user.id}
      viewer={user}
      search={search}
      onSearchChange={(patch) =>
        void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })
      }
    />
  )
}
