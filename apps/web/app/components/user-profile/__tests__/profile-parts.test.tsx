/** Small parts of a profile: which sections it offers, how an address breaks, who changes the avatar. */
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TabKey } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ProfileIdentity } from '../ProfileIdentity'
import { SectionRowsSkeleton } from '../ProfileStates'
import { EmailText, TelegramText } from '../RecordSection'
import { visibleSections } from '../profile-sections'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))

const TABS: TabKey[] = [
  'overview',
  'finance',
  'requisites',
  'contract',
  'resume',
  'audit',
  'notifications',
]

beforeEach(() => loadCatalog('uk'))

describe('visibleSections', () => {
  it.each([
    [true, 'SENIOR', ['overview', 'requisites', 'contract', 'resume', 'notifications']],
    [true, 'MANAGER', ['overview', 'requisites', 'resume', 'notifications']],
    [false, 'SENIOR', ['overview', 'finance', 'requisites', 'contract', 'resume']],
    [false, 'MANAGER', ['overview', 'finance', 'requisites', 'resume']],
  ] as const)('own: %s, a %s', (self, role, offered) => {
    expect(visibleSections(TABS, self, role)).toEqual(offered)
  })
})

it.each([
  ['oleh.t@example.com', 'oleh.<wbr>t<wbr>@example.<wbr>com'],
  ['@example.com', '@example.<wbr>com'],
  ['oleh', 'oleh'],
  ['', ''],
])('«%s» breaks only before its «@» and after a dot', (email, html) => {
  expect(render(<EmailText>{email}</EmailText>).container.innerHTML).toBe(html)
})

it.each([
  ['@oleh_tkach_dev', '@oleh_<wbr>tkach_<wbr>dev'],
  ['@oleh', '@oleh'],
])('%s breaks only after «_»', (name, html) => {
  expect(render(<TelegramText>{name}</TelegramText>).container.innerHTML).toBe(html)
})

it.each([
  ['uk', 'Завантаження'],
  ['en', 'Loading'],
] as const)('the placeholder of a section is named in %s', async (locale, name) => {
  await loadCatalog(locale)
  render(<SectionRowsSkeleton />, { wrapper: I18nTestProvider })
  expect(screen.getByRole('status', { name })).toBeInTheDocument()
})

it('names the role; the avatar is a button for its owner only', async () => {
  const onAvatarClick = vi.fn()
  const user = {
    displayName: 'Олег Ткач',
    role: 'JUNIOR',
    avatarUrl: null,
    avatarDocumentId: null,
  } as const
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
  const view = render(<ProfileIdentity user={user} onAvatarClick={onAvatarClick} />, { wrapper })
  expect(screen.getByText('Джуніор')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Змінити аватар' }))
  expect(onAvatarClick).toHaveBeenCalledTimes(1)
  view.rerender(<ProfileIdentity user={user} />)
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})
