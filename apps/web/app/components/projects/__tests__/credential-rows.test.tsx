import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))

import { api } from '@/lib/axios'
import { ProfileCredentialsSection } from '@/components/user-profile/ProfileCredentialsSection'
import { ProjectCredentialsSection } from '../ProjectCredentialsSection'

const ID = '11111111-1111-4111-8111-111111111111'

const SECTIONS = [
  ['project', () => <ProjectCredentialsSection projectId="proj-1" canEdit />],
  ['profile', () => <ProfileCredentialsSection userId="user-1" />],
] as const

function renderRow(
  section: () => React.ReactNode,
  url: string | null,
  updatedAt = () => '2026-01-01T00:00:00.000Z',
  login: string | null = null,
) {
  vi.mocked(api.get).mockImplementation((path) =>
    Promise.resolve({
      data: path.endsWith('/reveal')
        ? { password: 'plain-text' }
        : [
            {
              id: ID,
              projectId: '22222222-2222-4222-8222-222222222222',
              label: 'GitHub',
              login,
              url,
              notes: null,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: updatedAt(),
            },
          ],
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={client}>{section()}</QueryClientProvider>
    </I18nTestProvider>,
  )
  return client
}

beforeEach(() => loadCatalog('uk'))

describe.each(SECTIONS)('credential row (%s)', (_name, section) => {
  it.each(['https://example.com/a', 'http://example.com/a'])('%s is a link', async (url) => {
    renderRow(section, url)
    expect(await screen.findByRole('link')).toHaveAttribute('href', url)
    expect(screen.getByTestId('credential-link-icon')).toBeInTheDocument()
    expect(screen.queryByTitle(url)).not.toBeInTheDocument()
  })

  it('an address that is a link stands in the row once', async () => {
    renderRow(section, 'https://example.com/a')
    await screen.findByRole('link')
    expect(screen.getAllByText(/example\.com\/a/)).toHaveLength(1)
  })

  it('a long login is shown in full', async () => {
    const login = 'a.very.long.login.of.the.account@example.com'
    renderRow(section, null, undefined, login)
    const text = await screen.findByText(login)
    expect(text).toHaveClass('wrap-anywhere')
    expect(text).not.toHaveClass('truncate')
    expect(text).not.toHaveAttribute('title')
  })

  it('no sign stands between the login and the address', async () => {
    renderRow(section, 'ftp://example.com', undefined, 'login')
    await screen.findByText('login')
    expect(screen.queryByText('·')).not.toBeInTheDocument()
  })

  it('a row without an address holds no empty element for it', async () => {
    renderRow(section, null)
    const row = await screen.findByTestId(/credentials-item-/)
    const empty = (text: string, element: Element | null) =>
      text === '' && element?.tagName === 'SPAN'
    expect(within(row).queryAllByText(empty)).toHaveLength(0)
  })

  it('the revealed password is hidden when its timer ends', async () => {
    renderRow(section, null)
    await userEvent.click(await screen.findByRole('button', { name: /^Показати пароль/ }))
    await screen.findByText('plain-text')
    fireEvent.animationEnd(screen.getByTestId(/credentials-timer-bar-/))
    expect(screen.queryByText('plain-text')).not.toBeInTheDocument()
  })

  it('the revealed password is on the screen and not in the mutation cache', async () => {
    const client = renderRow(section, null)
    await userEvent.click(await screen.findByRole('button', { name: /^Показати пароль/ }))
    expect(await screen.findByText('plain-text')).toBeInTheDocument()
    await waitFor(() => expect(client.getMutationCache().getAll()).toEqual([]))
    expect(screen.getByText('plain-text')).toBeInTheDocument()
  })

  it('the revealed password is hidden when the account changes', async () => {
    let updatedAt = '2026-01-01T00:00:00.000Z'
    const client = renderRow(section, null, () => updatedAt)
    await userEvent.click(await screen.findByRole('button', { name: /^Показати пароль/ }))
    await screen.findByText('plain-text')

    await act(() => client.invalidateQueries())
    expect(screen.getByText('plain-text')).toBeInTheDocument()

    updatedAt = '2026-01-02T00:00:00.000Z'
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(screen.queryByText('plain-text')).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: /^Показати пароль/ }))
    expect(await screen.findByText('plain-text')).toBeInTheDocument()
  })

  it.each(['mailto:a@example.com', 'ftp://example.com', 'example.com'])(
    '%s is plain text: no link, no icon of an outside link',
    async (url) => {
      renderRow(section, url)
      const text = await screen.findByText(url)
      expect(text).toHaveClass('wrap-anywhere')
      expect(text).not.toHaveClass('truncate')
      expect(text).not.toHaveAttribute('title')
      expect(screen.queryByRole('link')).not.toBeInTheDocument()
      expect(screen.queryByTestId('credential-link-icon')).not.toBeInTheDocument()
    },
  )
})
