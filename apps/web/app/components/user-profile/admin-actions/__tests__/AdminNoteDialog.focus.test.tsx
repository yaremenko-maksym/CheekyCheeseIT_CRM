import { useState } from 'react'
import { beforeEach, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { AdminNoteDialog } from '../AdminNoteDialog'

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
