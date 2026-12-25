import { useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { api } from '@/lib/axios'
import { AdminNoteDialog } from '../AdminNoteDialog'

vi.mock('@/lib/axios', () => ({ api: { patch: vi.fn() } }))

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
}))

beforeEach(() => loadCatalog('uk'))

// The profile page renders the dialog only while it is open, next to its own "Add" button.
function NoteCard() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>add</button>
      {open && <AdminNoteDialog userId="u-1" currentNote={null} onClose={() => setOpen(false)} />}
    </>
  )
}

it('gives the focus back to the button that opened it on Esc', async () => {
  render(
    <I18nTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <NoteCard />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  const add = screen.getByRole('button', { name: 'add' })
  await userEvent.click(add)
  await screen.findByRole('dialog')
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(add).toHaveFocus())
})

it('closes after the save while the profile refetch is still pending', async () => {
  vi.mocked(api.patch).mockResolvedValue({ data: {} })
  const queryClient = new QueryClient()
  const refresh = vi
    .spyOn(queryClient, 'invalidateQueries')
    .mockReturnValue(new Promise(() => undefined))
  render(
    <I18nTestProvider>
      <QueryClientProvider client={queryClient}>
        <NoteCard />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'add' }))
  // An untouched note sends nothing.
  await userEvent.type(await screen.findByRole('textbox'), 'Н')
  await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(refresh).toHaveBeenCalledExactlyOnceWith({ queryKey: ['user-profile', 'u-1'] })
})
