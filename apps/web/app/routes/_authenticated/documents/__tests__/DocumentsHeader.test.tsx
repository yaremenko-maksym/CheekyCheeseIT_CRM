/**
 * Owner 2026-12-05 (MANAGER documents follow-up of #1593): a MANAGER uploads on `/documents` for
 * his own people only. The owner picker is the API's `?writable=true` list (users exclusively his),
 * never a client filter over his read scope, and never defaults to himself (the API refuses his own
 * RESUME / SCAN).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser, UserProfileDto } from '@crm/shared'
import { I18nTestProvider } from '@/test/i18n'
import { DocumentsHeader } from '../components/DocumentsHeader'

const get = vi.fn()
vi.mock('@/lib/axios', () => ({ api: { get: (...args: unknown[]) => get(...args) } }))

type DialogProps = {
  owners?: { id: string; label: string }[]
  defaultOwnerId?: string
  allowedCategories: string[]
}
const dialogProps = vi.fn<(props: DialogProps) => void>()
vi.mock('@/components/documents/upload-document-dialog', () => ({
  UploadDocumentDialog: (props: DialogProps) => {
    dialogProps(props)
    return null
  },
}))

function viewer(role: SessionUser['role']): SessionUser {
  return {
    id: `viewer-${role.toLowerCase()}`,
    email: `${role.toLowerCase()}@test.spec`,
    displayName: role,
    avatarUrl: null,
    role,
    seniorSharePercent: 0,
    legalFullName: null,
    locale: 'uk',
  }
}

const person = (id: string) => ({ id, displayName: id, email: `${id}@test.spec` }) as UserProfileDto

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

function renderHeader(node: ReactNode, client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <I18nTestProvider>{node}</I18nTestProvider>
    </QueryClientProvider>,
  )
}

const lastDialogProps = () => dialogProps.mock.calls.at(-1)?.[0]

beforeEach(() => {
  get.mockReset()
  dialogProps.mockClear()
})

describe('DocumentsHeader — MANAGER upload owners', () => {
  it('lists the API writable people and defaults to the first, never to himself', async () => {
    get.mockResolvedValue({ data: [person('mine-1'), person('mine-2')] })
    renderHeader(
      <DocumentsHeader
        viewer={viewer('MANAGER')}
        categoryFilter="ALL"
        users={[person('mine-1'), person('read-only-3')]}
      />,
    )

    expect(await screen.findByTestId('documents-upload-button')).toBeInTheDocument()
    expect(get).toHaveBeenCalledWith('/users', { params: { writable: 'true' } })
    const props = lastDialogProps()
    expect(props?.owners).toEqual([
      { id: 'mine-1', label: 'mine-1 (mine-1@test.spec)' },
      { id: 'mine-2', label: 'mine-2 (mine-2@test.spec)' },
    ])
    expect(props?.defaultOwnerId).toBe('mine-1')
    expect(props?.allowedCategories).toEqual(['RESUME', 'SCAN'])
  })

  it('caches the picker under its own key for 5 minutes: a reopened page does not refetch it', async () => {
    const data = [person('mine-1')]
    get.mockResolvedValue({ data })
    const client = newClient()
    const header = <DocumentsHeader viewer={viewer('MANAGER')} categoryFilter="ALL" users={[]} />
    const first = renderHeader(header, client)
    await screen.findByTestId('documents-upload-button')
    expect(client.getQueryData(['users', { writable: true }])).toEqual(data)

    // older than any shorter staleTime (0.3 ms, 83 ms) yet far inside 5 minutes
    await new Promise((resolve) => setTimeout(resolve, 150))
    first.unmount()
    renderHeader(header, client)
    await screen.findByTestId('documents-upload-button')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('no person exclusively his: no upload button', async () => {
    get.mockResolvedValue({ data: [] })
    renderHeader(<DocumentsHeader viewer={viewer('MANAGER')} categoryFilter="ALL" users={[]} />)

    await waitFor(() => expect(get).toHaveBeenCalled())
    expect(screen.queryByTestId('documents-upload-button')).not.toBeInTheDocument()
  })
})

describe('DocumentsHeader — ADMIN upload owners (regression)', () => {
  it('lists the directory it was given and defaults to himself; no writable fetch', () => {
    const admin = viewer('ADMIN')
    renderHeader(<DocumentsHeader viewer={admin} categoryFilter="ALL" users={[person('u-1')]} />)

    expect(screen.getByTestId('documents-upload-button')).toBeInTheDocument()
    expect(get).not.toHaveBeenCalledWith('/users', expect.anything())
    const props = lastDialogProps()
    expect(props?.owners?.map((o) => o.id)).toEqual(['u-1'])
    expect(props?.defaultOwnerId).toBe(admin.id)
  })
})
