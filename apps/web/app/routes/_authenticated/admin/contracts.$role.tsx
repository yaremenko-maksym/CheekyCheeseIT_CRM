import { useEffect } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { contractTemplateEditorRoleSchema } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { ContractEditor } from './components/contracts/ContractEditor'

export const Route = createFileRoute('/_authenticated/admin/contracts/$role')({
  component: ContractEditorPage,
})

function ContractEditorPage() {
  const { role } = Route.useParams()
  const navigate = useNavigate()
  const { user } = useAuth()
  const parsed = contractTemplateEditorRoleSchema.safeParse(role.toUpperCase())

  useEffect(() => {
    if (!parsed.success) void navigate({ to: '/admin/contracts', replace: true })
  }, [parsed.success, navigate])

  // Another role or another account starts from its own published text, never from this draft.
  return parsed.success ? (
    <ContractEditor key={`${user?.id} ${parsed.data}`} role={parsed.data} />
  ) : null
}
