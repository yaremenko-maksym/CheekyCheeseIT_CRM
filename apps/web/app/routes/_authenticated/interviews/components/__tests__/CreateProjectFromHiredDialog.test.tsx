/**
 * PR #1526 (ACCOUNTANT removal) — `CreateProjectFromHiredDialog` team pickers.
 * The accountant picker is gone; the dialog staffs a project with HR and
 * JUNIOR only. A picker disappears once nobody is left to add, and every
 * picked HR and junior is attached to the new project after it is created.
 *
 * Mocked at the boundaries only (axios); react-query is real.
 */
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const USERS = [
  {
    id: 'hr-1',
    role: 'HR',
    displayName: 'Olena HR',
    email: 'h@x.io',
    avatarUrl: null,
    avatarDocumentId: null,
  },
  {
    id: 'jun-1',
    role: 'JUNIOR',
    displayName: 'Ivan Junior',
    email: 'j@x.io',
    avatarUrl: null,
    avatarDocumentId: null,
  },
  {
    id: 'adm-1',
    role: 'ADMIN',
    displayName: 'Admin',
    email: 'a@x.io',
    avatarUrl: null,
    avatarDocumentId: null,
  },
]

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(() => Promise.resolve({ data: USERS })),
    post: vi.fn((url: string) =>
      Promise.resolve({ data: url === '/projects' ? { id: 'project-1' } : {} }),
    ),
  },
}))

import { api } from '@/lib/axios'
import { CreateProjectFromHiredDialog } from '../CreateProjectFromHiredDialog'

function renderDialog() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <CreateProjectFromHiredDialog
        open
        onClose={() => {}}
        seniorId="sen-1"
        seniorName="Senior One"
        companyName="Acme"
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

function pickerOf(name: string): HTMLElement {
  const select = screen
    .getAllByRole('combobox')
    .find((c) => within(c).queryByRole('option', { name }) !== null)
  if (!select) throw new Error(`no picker offers ${name}`)
  return select
}

describe('CreateProjectFromHiredDialog — team pickers', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockClear()
  })

  it('offers HR and JUNIOR only, and drops a picker once nobody is left to add', async () => {
    renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })
    expect(screen.queryByRole('option', { name: 'Admin' })).not.toBeInTheDocument()
    const addSlots = () => screen.getAllByRole('option', { name: '— додати —' })
    expect(addSlots()).toHaveLength(2)

    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })

    await waitFor(() => expect(addSlots()).toHaveLength(1))
    expect(screen.getByText('Olena HR')).toBeInTheDocument()
  })

  it('attaches every picked HR and junior to the created project', async () => {
    renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(pickerOf('Olena HR'), { target: { value: 'hr-1' } })
    fireEvent.change(pickerOf('Ivan Junior'), { target: { value: 'jun-1' } })

    fireEvent.click(screen.getByRole('button', { name: 'Створити проєкт' }))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/projects/project-1/members', { userId: 'jun-1' }),
    )
    expect(api.post).toHaveBeenCalledWith('/projects/project-1/members', { userId: 'hr-1' })
  })

  it('creates the project with the typed rate, as a number', async () => {
    renderDialog()
    await screen.findByRole('option', { name: 'Olena HR' })
    fireEvent.change(screen.getByPlaceholderText('5000'), { target: { value: '4200' } })

    fireEvent.click(screen.getByRole('button', { name: 'Створити проєкт' }))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/projects', expect.objectContaining({ rate: 4200 })),
    )
  })
})
