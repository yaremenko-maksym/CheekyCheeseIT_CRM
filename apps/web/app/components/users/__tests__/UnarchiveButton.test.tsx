import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { post: vi.fn().mockResolvedValue({ data: {} }) } }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../UserRow', () => ({
  UserRow: ({ onUnarchive }: { onUnarchive: () => void }) => (
    <button onClick={onUnarchive}>restore</button>
  ),
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { UnarchiveButton } from '../UnarchiveButton'

it.each([
  ['SENIOR', 'Сеньйора та команду відновлено'],
  ['DROP', 'Дропа та команду відновлено'],
  ['HR', 'Користувача відновлено'],
] as const)('restores the user of the row and names what came back: %s', async (role, expected) => {
  await loadCatalog('uk')
  render(
    <I18nTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <UnarchiveButton
          user={{ id: 'u-1', role } as UserProfileDto}
          isSelf={false}
          onEdit={vi.fn()}
          onArchive={vi.fn()}
        />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  await userEvent.click(screen.getByText('restore'))
  await waitFor(() => expect(toast.success).toHaveBeenLastCalledWith(expected))
  expect(api.post).toHaveBeenLastCalledWith('/users/u-1/unarchive')
})
