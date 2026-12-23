import { beforeEach, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const idle = { isPending: false, mutateAsync: vi.fn() }
vi.mock('@/hooks/use-credentials', () => ({
  useCredentials: () => ({ data: [], isLoading: false, isError: false }),
  useRevealCredential: () => idle,
  useDeleteCredential: () => idle,
  useCreateCredential: () => idle,
  useUpdateCredential: () => idle,
}))

import { ProjectCredentialsSection } from '../ProjectCredentialsSection'

beforeEach(() => loadCatalog('uk'))

it('"Add" starts in the first field and gets the focus back on Esc', async () => {
  render(<ProjectCredentialsSection projectId="proj-1" canEdit />, { wrapper: I18nTestProvider })
  const add = screen.getByTestId('credentials-add-btn')
  await userEvent.click(add)
  await screen.findByRole('dialog')
  await waitFor(() => expect(screen.getAllByRole('textbox')[0]).toHaveFocus())
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(add).toHaveFocus()
})
